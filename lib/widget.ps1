# Widget de escritorio del asistente: ícono flotante siempre al frente, con burbuja
# de avisos y chat. WPF desde PowerShell (sin npm). Habla con el server por HTTP y SSE.
# No roba el foco: ShowActivated=false + WS_EX_NOACTIVATE; solo se activa cuando hacés
# click en el campo de texto para escribirle al asistente.
# -Title: nombre de la app (app.name del perfil), lo pasa el server.
param([string]$Base = "http://127.0.0.1:4521", [string]$Log = "", [string]$Title = "Lunatic")
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Xaml, System.Web.Extensions
$wpf = [System.Windows.Window].Assembly.Location
$core = [System.Windows.UIElement].Assembly.Location
$winBaseAsm = [System.Windows.DependencyObject].Assembly.Location
$xaml = [System.Xaml.XamlReader].Assembly.Location
$web = [System.Web.Script.Serialization.JavaScriptSerializer].Assembly.Location
# La cuenta de dónde va la burbuja vive en widget-place.cs (port de lib/widget.mjs, con test de paridad).
$place = [IO.File]::ReadAllText((Join-Path $PSScriptRoot "widget-place.cs"), [Text.Encoding]::UTF8)
Add-Type -ReferencedAssemblies $wpf, $core, $winBaseAsm, $xaml, $web, System, System.Core -TypeDefinition ((@'
using System;
using System.IO;
using System.Net;
using System.Text;
using System.Linq;
using System.Threading;
using System.Diagnostics;
using System.Globalization;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Automation;
using System.Text.RegularExpressions;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using System.Windows.Threading;
using System.Web.Script.Serialization;

public class AsistenteWidget {
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr h, int i, int v);
  const int GWL_EXSTYLE = -20, WS_EX_NOACTIVATE = 0x08000000, WS_EX_TOOLWINDOW = 0x80;
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int cbSize; public RECT rcMonitor, rcWork; public int dwFlags; }
  delegate bool MonEnum(IntPtr mon, IntPtr dc, ref RECT r, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonEnum cb, IntPtr data);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr mon, ref MONITORINFO mi);
  // 5.3 atajo global: Ctrl+Alt+L abre la burbuja con el campo listo, desde cualquier app. Si otra app
  // ya lo tiene, queda en el log y el widget sigue igual (sin atajo). Se libera al cerrar.
  [DllImport("user32.dll", SetLastError = true)] static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk);
  [DllImport("user32.dll", SetLastError = true)] static extern bool UnregisterHotKey(IntPtr h, int id);
  const int HOTKEY_ID = 0x4C31, WM_HOTKEY = 0x0312;
  const uint MOD_ALT = 0x1, MOD_CONTROL = 0x2, MOD_NOREPEAT = 0x4000, VK_L = 0x4C;
  const string HOTKEY_NAME = "Ctrl+Alt+L";
  bool hotkeyOn = false;

  // Áreas de trabajo de cada monitor (sin la barra de tareas), en DIPs; la del principal primero.
  // La escala sale de comparar el área del principal en píxeles con la de WPF (SystemParameters).
  double[][] WorkAreas() {
    var raw = new List<RECT>(); int primary = 0;
    MonEnum cb = delegate(IntPtr m, IntPtr dc, ref RECT r, IntPtr d) {
      var mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
      if (GetMonitorInfo(m, ref mi)) { if ((mi.dwFlags & 1) != 0) primary = raw.Count; raw.Add(mi.rcWork); }
      return true;
    };
    try { EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, cb, IntPtr.Zero); } catch { }
    var wa = SystemParameters.WorkArea;
    var list = new List<double[]>();
    if (raw.Count == 0) { list.Add(new double[] { wa.Left, wa.Top, wa.Right, wa.Bottom }); return list.ToArray(); }
    double scale = (raw[primary].R - raw[primary].L) / wa.Width; if (scale <= 0 || double.IsNaN(scale)) scale = 1;
    for (int i = 0; i < raw.Count; i++) {
      var a = new double[] { raw[i].L / scale, raw[i].T / scale, raw[i].R / scale, raw[i].B / scale };
      if (i == primary) list.Insert(0, a); else list.Add(a);
    }
    return list.ToArray();
  }
  // El área del monitor donde está el ícono (o la más cercana).
  double[] WorkAreaOfIcon() {
    var was = WorkAreas(); double cx = win.Left + 30, cy = win.Top + 30; double[] best = was[0]; double bestD = double.MaxValue;
    foreach (var w in was) {
      if (cx >= w[0] && cx <= w[2] && cy >= w[1] && cy <= w[3]) return w;
      double dx = Math.Max(Math.Max(w[0] - cx, 0), cx - w[2]), dy = Math.Max(Math.Max(w[1] - cy, 0), cy - w[3]);
      if (dx * dx + dy * dy < bestD) { bestD = dx * dx + dy * dy; best = w; }
    }
    return best;
  }

  static Brush B(string hex) { return (Brush)new BrushConverter().ConvertFromString(hex); }
  readonly Brush INK = B("#E8F1EF"), MUTED = B("#9DB0AD"), BRAND = B("#14B8A6"), ON_BRAND = B("#03201C"), EDGE = B("#5F7D79");

  string baseUrl, iconPath, soundsDir, appTitle;
  Window win, bubbleWin; Border bubble; Grid icon; TextBlock titleTb, bodyTb, summaryTb; TextBox input; Run ghostTyped, ghostRest; Ellipse badge; Button sendBtn; StackPanel copyRow;
  // Burbuja por tipo: la vista (color, layout y botones) la arma lib/widget.mjs (bubbleView, queueNotice); acá solo se dibuja.
  Ellipse dot; TextBlock headingTb, noteTb, statusTb; Border quoteBox; Grid inGrid; StackPanel foot; WrapPanel actions; Button openBtn; bool busy = false, noticeLayout = false;
  // gen: número del aviso en pantalla. Cada Act lo captura y su respuesta se descarta si ya cambió
  // (llegó otro aviso o se volvió al layout de respuesta). doneTimer: el cierre de 2 s después de una
  // acción; es uno solo y se cancela con cada aviso nuevo, así no esconde al que vino después.
  int gen = 0; DispatcherTimer doneTimer;
  double anchorX, anchorY; IntPtr hwnd, bhwnd;
  List<string> sugs = new List<string>(); bool sugOff = false;
  bool streaming = false, pendingSeen = false; string openHash = "#/chat";
  // "¿Cómo salió?" (lib/debrief.mjs): un aviso "reply" con view.send manda lo que escribís a esa ruta del
  // server (no al chat), con view.sendId; la respuesta es otra burbuja con el resultado.
  string sendPath = null, sendId = null;
  DispatcherTimer closeTimer;
  // Sonido: el server manda el nivel en cada aviso ("fuerte", "suave" o nada) y acá solo se reproduce
  // sounds/<nivel>.wav. Si el aviso no se abre (badge visible) vuelve a sonar cada repeat.everyMs, hasta
  // repeat.max veces, preguntándole al server el nivel de ese momento (respeta "Silenciar 1 h" y Ajustes).
  // Esta parte no tiene test en Node: depende del badge y de un DispatcherTimer de WPF; la decisión
  // (nivel y repetición) está en lib/sound.mjs y sí tiene test.
  DispatcherTimer repeatTimer; string repeatKind; int repeatsDone, repeatMax;
  System.Media.SoundPlayer player;
  JavaScriptSerializer json = new JavaScriptSerializer();

  string logPath;
  public AsistenteWidget(string baseUrl, string iconPath, string soundsDir, string logPath, string title) { this.baseUrl = baseUrl.TrimEnd('/'); this.iconPath = iconPath; this.soundsDir = soundsDir; this.logPath = logPath; this.appTitle = string.IsNullOrEmpty(title) ? "Lunatic" : title; }
  void Log(string m) { if (string.IsNullOrEmpty(logPath)) return; try { File.AppendAllText(logPath, DateTime.UtcNow.ToString("o") + " " + m + Environment.NewLine); } catch { } }

  // ---------- HTTP ----------
  string Get(string path) {
    var req = (HttpWebRequest)WebRequest.Create(baseUrl + path); req.Timeout = 5000;
    using (var r = req.GetResponse()) using (var s = new StreamReader(r.GetResponseStream(), Encoding.UTF8)) return s.ReadToEnd();
  }
  void CloseForToday() {
    var ok = MessageBox.Show("Corta los trabajos automáticos y apaga el server hasta mañana. No cierra otras sesiones de Claude ni otras apps.", "¿Cerrar el asistente por hoy?", MessageBoxButton.YesNo, MessageBoxImage.Question, MessageBoxResult.No);
    if (ok != MessageBoxResult.Yes) return;
    ThreadPool.QueueUserWorkItem(_ => { try { Post("/api/closing", new { answer = "close" }).Close(); } catch { } });
  }

  // ---------- Sonido ----------
  void Play(string level) {
    if (level != "fuerte" && level != "suave") return; // solo los .wav propios, nunca una ruta que venga en el aviso
    try {
      var path = System.IO.Path.Combine(soundsDir, level + ".wav");
      if (!File.Exists(path)) { Log("sonido: falta " + path); return; }
      player = new System.Media.SoundPlayer(path);
      player.Play(); // asincrónico: no traba la UI
    } catch (Exception ex) { Log("sonido: " + ex.Message); }
  }
  void StartRepeat(string kind, string level, Dictionary<string, object> repeat) {
    repeatTimer.Stop();
    if (string.IsNullOrEmpty(level) || repeat == null) return;
    try {
      repeatKind = kind ?? ""; repeatsDone = 0; repeatMax = Convert.ToInt32(repeat["max"]);
      repeatTimer.Interval = TimeSpan.FromMilliseconds(Convert.ToDouble(repeat["everyMs"]));
      if (repeatMax > 0) repeatTimer.Start();
    } catch { }
  }
  void OnRepeat() {
    // Se abrió o se cerró a mano: el badge ya no está y no se repite más.
    if (badge.Visibility != Visibility.Visible || repeatsDone >= repeatMax) { repeatTimer.Stop(); return; }
    repeatsDone++;
    if (repeatsDone >= repeatMax) repeatTimer.Stop();
    var kind = repeatKind;
    ThreadPool.QueueUserWorkItem(_ => {
      try {
        var r = (Dictionary<string, object>)json.DeserializeObject(Get("/api/widget/sound?kind=" + Uri.EscapeDataString(kind)));
        var level = S(r, "sound");
        win.Dispatcher.BeginInvoke(new Action(() => { if (badge.Visibility == Visibility.Visible) Play(level); }));
      } catch { }
    });
  }
  void MuteHour() {
    repeatTimer.Stop();
    ThreadPool.QueueUserWorkItem(_ => { try { Post("/api/widget/mute", new { minutes = 60 }).Close(); } catch { } });
  }

  HttpWebResponse Post(string path, object body) {
    var req = (HttpWebRequest)WebRequest.Create(baseUrl + path);
    req.Method = "POST"; req.ContentType = "application/json"; req.Timeout = 10 * 60 * 1000; req.ReadWriteTimeout = 10 * 60 * 1000;
    var bytes = Encoding.UTF8.GetBytes(json.Serialize(body));
    using (var s = req.GetRequestStream()) s.Write(bytes, 0, bytes.Length);
    return (HttpWebResponse)req.GetResponse();
  }
  static string S(Dictionary<string, object> d, string k) { object v; return d != null && d.TryGetValue(k, out v) && v != null ? v.ToString() : null; }

  // ---------- UI ----------
  public void Run() {
    var app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
    // Dos ventanas: el ícono (tamaño fijo, solo se mueve cuando lo arrastrás) y la burbuja, que se
    // ubica al lado del ícono con WidgetPlace.Bubble sin mover nunca al ícono.
    win = new Window {
      Title = appTitle, WindowStyle = WindowStyle.None, AllowsTransparency = true, Background = Brushes.Transparent,
      Topmost = true, ShowInTaskbar = false, ShowActivated = false, ResizeMode = ResizeMode.NoResize, SizeToContent = SizeToContent.Manual,
      Width = WidgetPlace.ICON, Height = WidgetPlace.ICON
    };
    bubbleWin = new Window {
      Title = appTitle + ": aviso", WindowStyle = WindowStyle.None, AllowsTransparency = true, Background = Brushes.Transparent,
      Topmost = true, ShowInTaskbar = false, ShowActivated = false, ResizeMode = ResizeMode.NoResize, SizeToContent = SizeToContent.WidthAndHeight,
      FontFamily = new FontFamily("Segoe UI Variable Text, Segoe UI"), FontSize = 14
    };

    // Burbuja
    var inner = new StackPanel();
    var head = new DockPanel { LastChildFill = true, Margin = new Thickness(0, 0, 0, 6) };
    var close = new Button { Content = "✕", Width = 26, Height = 26, Background = Brushes.Transparent, Foreground = MUTED, BorderThickness = new Thickness(0), Cursor = Cursors.Hand, ToolTip = "Cerrar" };
    close.Click += (s, e) => HideBubble(false);
    DockPanel.SetDock(close, Dock.Right); head.Children.Add(close);
    var headRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
    dot = new Ellipse { Width = 8, Height = 8, Fill = B("#2DD4BF"), Margin = new Thickness(0, 1, 6, 0), VerticalAlignment = VerticalAlignment.Center };
    headRow.Children.Add(dot);
    titleTb = new TextBlock { Foreground = B("#2DD4BF"), FontWeight = FontWeights.SemiBold, FontSize = 13, TextTrimming = TextTrimming.CharacterEllipsis, VerticalAlignment = VerticalAlignment.Center, MaxWidth = 270 };
    headRow.Children.Add(titleTb);
    head.Children.Add(headRow);
    inner.Children.Add(head);
    // Layout "notice": título fuerte arriba del texto (quién, qué preparación, qué pide la sesión).
    headingTb = new TextBlock { Foreground = INK, FontWeight = FontWeights.SemiBold, FontSize = 14, TextWrapping = TextWrapping.Wrap, LineHeight = 20, Margin = new Thickness(0, 0, 0, 6), Visibility = Visibility.Collapsed };
    inner.Children.Add(headingTb);
    // RESUMEN de la respuesta: arriba, para entender de un vistazo; el resto sigue abajo con scroll.
    summaryTb = new TextBlock { Foreground = INK, FontWeight = FontWeights.SemiBold, FontSize = 15, TextWrapping = TextWrapping.Wrap, LineHeight = 22, Margin = new Thickness(0, 0, 0, 8), Visibility = Visibility.Collapsed };
    inner.Children.Add(summaryTb);
    bodyTb = new TextBlock { Foreground = INK, TextWrapping = TextWrapping.Wrap, LineHeight = 20 };
    // quoteBox: la barra a la izquierda solo aparece cuando el texto es una cita (Teams).
    quoteBox = new Border { Child = new ScrollViewer { Content = bodyTb, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, MaxHeight = 260 } };
    inner.Children.Add(quoteBox);
    // Nota del tipo (la fría: lo que cuesta procesarla ahora), en el color de advertencia.
    noteTb = new TextBlock { Foreground = B("#FBBF24"), FontSize = 14, TextWrapping = TextWrapping.Wrap, LineHeight = 20, Margin = new Thickness(0, 8, 0, 0), Visibility = Visibility.Collapsed };
    inner.Children.Add(noteTb);

    // Campo con respuesta sugerida como texto fantasma
    inGrid = new Grid { Margin = new Thickness(0, 10, 0, 0) };
    inGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    inGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
    var field = new Grid();
    var ghost = new TextBlock { Padding = new Thickness(12, 8, 10, 8), Foreground = MUTED, TextWrapping = TextWrapping.Wrap, IsHitTestVisible = false };
    ghostTyped = new Run { Foreground = Brushes.Transparent }; ghostRest = new Run();
    ghost.Inlines.Add(ghostTyped); ghost.Inlines.Add(ghostRest);
    input = new TextBox { Background = Brushes.Transparent, Foreground = INK, CaretBrush = INK, BorderBrush = EDGE, BorderThickness = new Thickness(1), Padding = new Thickness(8, 7, 8, 7), TextWrapping = TextWrapping.Wrap, AcceptsReturn = false, MaxHeight = 90, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
    AutomationProperties.SetName(input, "Responderle al asistente");
    var fieldBg = new Border { Background = B("#BF101C21"), CornerRadius = new CornerRadius(10) };
    field.Children.Add(fieldBg); field.Children.Add(ghost); field.Children.Add(input);
    Grid.SetColumn(field, 0); inGrid.Children.Add(field);
    sendBtn = new Button { Content = "Enviar", Margin = new Thickness(8, 0, 0, 0), Padding = new Thickness(12, 6, 12, 6), Background = BRAND, Foreground = ON_BRAND, BorderThickness = new Thickness(0), FontWeight = FontWeights.SemiBold, Cursor = Cursors.Hand, VerticalAlignment = VerticalAlignment.Bottom };
    AutomationProperties.SetName(sendBtn, "Enviar");
    sendBtn.Click += (s, e) => Send();
    Grid.SetColumn(sendBtn, 1); inGrid.Children.Add(sendBtn);
    inner.Children.Add(inGrid);

    foot = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 8, 0, 0) };
    var open = openBtn = new Button { Content = "Abrir " + appTitle, Padding = new Thickness(10, 4, 10, 4), Background = Brushes.Transparent, Foreground = B("#2DD4BF"), BorderBrush = EDGE, BorderThickness = new Thickness(1), Cursor = Cursors.Hand };
    open.Click += (s, e) => { try { Process.Start(baseUrl + "/" + openHash); } catch { } HideBubble(false); };
    foot.Children.Add(open);
    copyRow = new StackPanel { Orientation = Orientation.Horizontal };
    foot.Children.Add(copyRow);
    foot.Children.Add(new TextBlock { Text = "  Tab completa la sugerencia, Esc la descarta", Foreground = MUTED, FontSize = 12, VerticalAlignment = VerticalAlignment.Center });
    inner.Children.Add(foot);

    // Layout "notice": los botones del tipo (opciones de la sesión y fijos) y el resultado de la acción.
    actions = new WrapPanel { Margin = new Thickness(0, 10, 0, 0), Visibility = Visibility.Collapsed };
    inner.Children.Add(actions);
    statusTb = new TextBlock { Foreground = INK, FontSize = 14, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 8, 0, 0), Visibility = Visibility.Collapsed };
    inner.Children.Add(statusTb);

    bubble = new Border { Child = inner, Background = B("#FC111C21"), BorderBrush = B("#59FFFFFF"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(18), Padding = new Thickness(14, 10, 10, 12), Width = 340 };
    bubbleWin.Content = bubble;

    // Ícono con punto de avisos sin ver
    icon = new Grid { Width = 60, Height = 60, Cursor = Cursors.Hand, ToolTip = appTitle };
    icon.Children.Add(new Image { Source = new BitmapImage(new Uri(iconPath)), Width = 60, Height = 60 });
    badge = new Ellipse { Width = 14, Height = 14, Fill = B("#FBBF24"), Stroke = B("#0A1216"), StrokeThickness = 2, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, 2, 2, 0), Visibility = Visibility.Collapsed };
    icon.Children.Add(badge);
    icon.MouseLeftButtonDown += OnIconDown;
    // Clic derecho: silenciar el sonido una hora, o cerrar por hoy antes de la hora (lo mismo que "Cerrar todo" del aviso de cierre).
    var menu = new ContextMenu();
    var muteItem = new MenuItem { Header = "Silenciar 1 h" };
    muteItem.Click += (s, e) => MuteHour();
    menu.Items.Add(muteItem);
    var closeItem = new MenuItem { Header = "Cerrar por hoy" };
    closeItem.Click += (s, e) => CloseForToday();
    menu.Items.Add(closeItem);
    icon.ContextMenu = menu;
    win.Content = icon;

    // Posición: esquina del ícono (abajo a la derecha) que se recuerda.
    // Si la guardada quedó fuera de todo monitor (cambio de resolución, monitor desconectado), vuelve al default.
    double sx = double.NaN, sy = double.NaN;
    try {
      var st = (Dictionary<string, object>)json.DeserializeObject(Get("/api/widget/state"));
      var pos = st.ContainsKey("position") ? st["position"] as Dictionary<string, object> : null;
      if (pos != null) { sx = Convert.ToDouble(pos["x"]); sy = Convert.ToDouble(pos["y"]); }
    } catch { }
    try { var us = S((Dictionary<string, object>)json.DeserializeObject(Get("/api/widget/state")), "usageSummary"); if (us != null) icon.ToolTip = appTitle + "\n" + us; } catch { }
    var anchor = WidgetPlace.Restore(sx, sy, WorkAreas());
    anchorX = anchor[0]; anchorY = anchor[1];
    win.Left = anchorX - WidgetPlace.ICON; win.Top = anchorY - WidgetPlace.ICON;
    Log("ícono en " + anchorX + "," + anchorY + (double.IsNaN(sx) ? " (default)" : " (guardada " + sx + "," + sy + ")"));
    win.SourceInitialized += (s, e) => {
      hwnd = new WindowInteropHelper(win).Handle;
      SetWindowLong(hwnd, GWL_EXSTYLE, GetWindowLong(hwnd, GWL_EXSTYLE) | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW);
      RegisterQuickKey();
    };
    bubbleWin.SourceInitialized += (s, e) => {
      bhwnd = new WindowInteropHelper(bubbleWin).Handle;
      SetWindowLong(bhwnd, GWL_EXSTYLE, GetWindowLong(bhwnd, GWL_EXSTYLE) | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW);
    };
    bubbleWin.SizeChanged += (s, e) => PlaceBubble();
    win.LocationChanged += (s, e) => { if (bubbleWin.IsVisible) PlaceBubble(); };
    win.Closed += (s, e) => { UnregisterQuickKey(); try { bubbleWin.Close(); } catch { } };
    input.PreviewMouseDown += (s, e) => AllowFocus();
    input.PreviewKeyDown += OnKey;
    input.TextChanged += (s, e) => { pendingSeen = false; PaintGhost(); };
    bubble.MouseEnter += (s, e) => { pendingSeen = false; RestartTimer(); };

    repeatTimer = new DispatcherTimer { Interval = TimeSpan.FromMinutes(5) };
    repeatTimer.Tick += (s, e) => OnRepeat();

    closeTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(20) };
    closeTimer.Tick += (s, e) => {
      if (busy || streaming || input.IsKeyboardFocused || input.Text.Length > 0) return; // escribiendo o con una acción en curso: no se cierra
      HideBubble(true);
    };
    doneTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(2) };
    doneTimer.Tick += (s, e) => { doneTimer.Stop(); HideBubble(false); };

    var sse = new Thread(ListenEvents) { IsBackground = true };
    sse.Start();
    app.Run(win);
  }

  // La burbuja se acomoda al ícono; el ícono no se toca. Siempre dentro del área del monitor del ícono.
  void PlaceBubble() {
    var w = WorkAreaOfIcon();
    bubble.MaxHeight = Math.Max(160, (w[3] - w[1]) - 40);
    var p = WidgetPlace.Bubble(win.Left, win.Top, WidgetPlace.ICON, WidgetPlace.ICON, bubbleWin.ActualWidth, bubbleWin.ActualHeight, w[0], w[1], w[2], w[3]);
    bubbleWin.Left = p[0]; bubbleWin.Top = p[1];
  }

  void AllowFocus() {
    if (bhwnd == IntPtr.Zero) return;
    SetWindowLong(bhwnd, GWL_EXSTYLE, GetWindowLong(bhwnd, GWL_EXSTYLE) & ~WS_EX_NOACTIVATE);
    bubbleWin.Activate(); input.Focus();
  }
  void NoActivate() { if (bhwnd != IntPtr.Zero) SetWindowLong(bhwnd, GWL_EXSTYLE, GetWindowLong(bhwnd, GWL_EXSTYLE) | WS_EX_NOACTIVATE); }

  // ---------- Atajo global (5.3) ----------
  void RegisterQuickKey() {
    try {
      if (hwnd == IntPtr.Zero) return;
      if (!RegisterHotKey(hwnd, HOTKEY_ID, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, VK_L)) {
        Log("atajo " + HOTKEY_NAME + " no se pudo registrar (error " + Marshal.GetLastWin32Error() + "): sigo sin atajo");
        return;
      }
      hotkeyOn = true;
      HwndSource.FromHwnd(hwnd).AddHook(QuickKeyHook);
      Log("atajo " + HOTKEY_NAME + " registrado");
    } catch (Exception ex) { Log("atajo " + HOTKEY_NAME + " falló: " + ex.Message); }
  }
  void UnregisterQuickKey() {
    if (!hotkeyOn) return;
    hotkeyOn = false;
    try { UnregisterHotKey(hwnd, HOTKEY_ID); } catch { }
  }
  IntPtr QuickKeyHook(IntPtr h, int msg, IntPtr wParam, IntPtr lParam, ref bool handled) {
    if (msg == WM_HOTKEY && wParam.ToInt32() == HOTKEY_ID) { handled = true; QuickCapture(); }
    return IntPtr.Zero;
  }
  // Abre la burbuja lista para escribir: layout de respuesta (salvo una acción en curso), sin badge y
  // con el foco en el campo. El aviso que estaba sin ver queda como título, igual que al abrir el ícono.
  void QuickCapture() {
    try {
      if (!busy) ToReply();
      ShowBubble(); badge.Visibility = Visibility.Collapsed; pendingSeen = false; repeatTimer.Stop();
      AllowFocus(); input.CaretIndex = input.Text.Length;
    } catch (Exception ex) { Log("atajo " + HOTKEY_NAME + ": " + ex.Message); }
  }

  void OnIconDown(object s, MouseButtonEventArgs e) {
    double l = win.Left, t = win.Top;
    try { win.DragMove(); } catch { }
    if (Math.Abs(win.Left - l) > 3 || Math.Abs(win.Top - t) > 3) {
      anchorX = win.Left + WidgetPlace.ICON; anchorY = win.Top + WidgetPlace.ICON;
      ThreadPool.QueueUserWorkItem(_ => { try { Post("/api/widget/position", new { x = anchorX, y = anchorY }).Close(); } catch { } });
      return;
    }
    if (bubbleWin.IsVisible) HideBubble(false);
    else {
      // Con badge (aviso sin ver) o con una acción en curso se reabre el aviso tal cual, con sus botones.
      // Si no, abrir el ícono es para escribirle al asistente: vuelve al layout de respuesta.
      if (badge.Visibility != Visibility.Visible && !busy) ToReply();
      ShowBubble(); badge.Visibility = Visibility.Collapsed; pendingSeen = false; repeatTimer.Stop();
    }
  }
  // Un aviso "notice" pasa al layout de respuesta: mismo título y texto, con la entrada y Abrir (lo que
  // muestra un aviso sin vista). ApplyView sube gen y corta doneTimer: lo viejo ya no toca la burbuja.
  void ToReply() {
    if (!noticeLayout) return;
    ApplyView(null, headingTb.Text);
  }

  void ShowBubble() {
    if (!bubbleWin.IsVisible) bubbleWin.Show();
    bubbleWin.UpdateLayout(); PlaceBubble();
    win.Topmost = false; win.Topmost = true; // por si otra ventana "siempre al frente" pasó adelante
    bubbleWin.Topmost = false; bubbleWin.Topmost = true;
    RestartTimer();
  }
  void HideBubble(bool auto) {
    closeTimer.Stop(); doneTimer.Stop();
    bubbleWin.Hide();
    if (auto && pendingSeen) badge.Visibility = Visibility.Visible;
    NoActivate();
  }
  void RestartTimer() { closeTimer.Stop(); closeTimer.Start(); }

  // ---------- Avisos del server (SSE) ----------
  void ListenEvents() {
    var lastOk = DateTime.UtcNow;
    while (true) {
      try {
        var req = (HttpWebRequest)WebRequest.Create(baseUrl + "/api/events");
        req.Timeout = Timeout.Infinite; req.ReadWriteTimeout = Timeout.Infinite;
        using (var r = req.GetResponse()) using (var sr = new StreamReader(r.GetResponseStream(), Encoding.UTF8)) {
          Log("sse conectado");
          lastOk = DateTime.UtcNow;
          // Si el server lanzó otro widget (por ejemplo después de reiniciarse), este se va.
          try {
            var st = (Dictionary<string, object>)json.DeserializeObject(Get("/api/widget/state"));
            var pr = st["process"] as Dictionary<string, object>;
            var other = pr != null && pr["pid"] != null && Convert.ToInt32(pr["pid"]) != Process.GetCurrentProcess().Id;
            if (other) { Log("hay otro widget: me cierro"); win.Dispatcher.BeginInvoke(new Action(() => win.Close())); return; }
          } catch { }
          string line;
          while ((line = sr.ReadLine()) != null) {
            if (!line.StartsWith("data:")) continue;
            Dictionary<string, object> ev;
            try { ev = (Dictionary<string, object>)json.DeserializeObject(line.Substring(5).Trim()); } catch { continue; }
            var type = S(ev, "type");
            if (type == "widget") { Log("aviso: " + S(ev, "title")); var copy = ev; win.Dispatcher.BeginInvoke(new Action(() => ShowNotice(copy))); }
            else if (type == "usage") { var sum = S(ev, "summary"); if (sum != null) win.Dispatcher.BeginInvoke(new Action(() => { icon.ToolTip = appTitle + "\n" + sum; })); }
            else if (type == "shutdown") { win.Dispatcher.BeginInvoke(new Action(() => win.Close())); return; }
          }
        }
      } catch (Exception ex) { Log("sse error: " + ex.GetType().Name + ": " + ex.Message); }
      // Sin server por más de 2 minutos: el widget se va (si el server vuelve, lo relanza).
      if ((DateTime.UtcNow - lastOk).TotalMinutes > 2) { Log("sin server: me cierro"); win.Dispatcher.BeginInvoke(new Action(() => win.Close())); return; }
      Thread.Sleep(3000); // el server se reinició: reconecta
    }
  }

  static readonly Regex FENCE = new Regex("```[^\\n]*\\n([\\s\\S]*?)```");
  void SetBody(string text) {
    var blocks = new List<string>();
    foreach (Match m in FENCE.Matches(text ?? "")) blocks.Add(m.Groups[1].Value.TrimEnd('\n'));
    bodyTb.Text = FENCE.Replace(text ?? "", m => m.Groups[1].Value.TrimEnd('\n')).Trim();
    copyRow.Children.Clear();
    for (int i = 0; i < blocks.Count; i++) {
      var copyText = blocks[i];
      var b = new Button { Content = blocks.Count == 1 ? "Copiar" : "Copiar " + (i + 1), Margin = new Thickness(6, 0, 0, 0), Padding = new Thickness(10, 4, 10, 4), Background = Brushes.Transparent, Foreground = INK, BorderBrush = EDGE, BorderThickness = new Thickness(1), Cursor = Cursors.Hand };
      AutomationProperties.SetName(b, "Copiar el bloque " + (i + 1));
      b.Click += (s2, e2) => {
        try { Clipboard.SetText(copyText); } catch { }
        var old = b.Content; b.Content = "Copiado";
        var t = new DispatcherTimer { Interval = TimeSpan.FromSeconds(2) };
        t.Tick += (s3, e3) => { b.Content = old; t.Stop(); };
        t.Start();
      };
      copyRow.Children.Add(b);
    }
  }

  void SetSummary(string s) {
    summaryTb.Text = (s ?? "").Trim();
    summaryTb.Visibility = summaryTb.Text.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
  }

  void ShowNotice(Dictionary<string, object> n) {
    SetSummary(null);
    SetBody(S(n, "text") ?? "");
    openHash = S(n, "open") ?? "#/hoy";
    var list = n.ContainsKey("suggestions") ? n["suggestions"] as object[] : null;
    SetSuggestions(list == null ? new List<string>() : list.Select(x => x.ToString()).ToList());
    // Sin vista (un server viejo o un aviso que no la trae): lo de siempre, con el color de marca.
    ApplyView(n.ContainsKey("view") ? n["view"] as Dictionary<string, object> : null, S(n, "title") ?? appTitle);
    pendingSeen = true;
    ShowBubble();
    var level = S(n, "sound");
    Play(level);
    StartRepeat(S(n, "kind"), level, n.ContainsKey("repeat") ? n["repeat"] as Dictionary<string, object> : null);
  }

  // ---------- Vista por tipo (color, layout y botones de lib/widget.mjs) ----------
  static readonly Regex HEX = new Regex("^#[0-9A-Fa-f]{6}$");
  static bool Flag(Dictionary<string, object> d, string k) { object v; return d != null && d.TryGetValue(k, out v) && v is bool && (bool)v; }

  void ApplyView(Dictionary<string, object> view, string title) {
    gen++; doneTimer.Stop();
    busy = false; statusTb.Visibility = Visibility.Collapsed; actions.Children.Clear();
    var color = S(view, "color");
    var tone = B(color != null && HEX.IsMatch(color) ? color : "#2DD4BF");
    dot.Fill = tone; titleTb.Foreground = tone; badge.Fill = tone;
    var notice = noticeLayout = S(view, "layout") == "notice";
    sendPath = notice ? null : S(view, "send"); sendId = notice ? null : S(view, "sendId");
    titleTb.Text = notice ? (S(view, "label") ?? title) : title;
    headingTb.Text = notice ? title : ""; headingTb.Visibility = notice ? Visibility.Visible : Visibility.Collapsed;
    var quote = notice && Flag(view, "quote");
    quoteBox.BorderBrush = tone; quoteBox.BorderThickness = new Thickness(quote ? 3 : 0, 0, 0, 0); quoteBox.Padding = new Thickness(quote ? 10 : 0, 0, 0, 0);
    var note = notice ? S(view, "note") : null;
    noteTb.Text = note ?? ""; noteTb.Visibility = string.IsNullOrEmpty(note) ? Visibility.Collapsed : Visibility.Visible;
    // "reply": input para responderle al asistente y Abrir. "notice": solo los botones del tipo.
    inGrid.Visibility = notice ? Visibility.Collapsed : Visibility.Visible;
    foot.Visibility = notice ? Visibility.Collapsed : Visibility.Visible;
    actions.Visibility = notice ? Visibility.Visible : Visibility.Collapsed;
    if (!notice) return;
    SetSuggestions(new List<string>());
    var buttons = view.ContainsKey("buttons") ? view["buttons"] as object[] : null;
    if (buttons == null) return;
    foreach (var o in buttons) {
      var b = o as Dictionary<string, object>;
      if (b == null || string.IsNullOrEmpty(S(b, "label"))) continue;
      var primary = Flag(b, "primary");
      var btn = new Button {
        Content = S(b, "label"), Margin = new Thickness(0, 0, 8, 8), Padding = new Thickness(12, 6, 12, 6), Cursor = Cursors.Hand,
        Background = primary ? BRAND : Brushes.Transparent, Foreground = primary ? ON_BRAND : INK, BorderBrush = primary ? BRAND : EDGE,
        BorderThickness = new Thickness(1), FontWeight = primary ? FontWeights.SemiBold : FontWeights.Normal
      };
      AutomationProperties.SetName(btn, S(b, "label"));
      btn.Click += (s, e) => Act(b);
      actions.Children.Add(btn);
    }
  }

  // POST que devuelve el JSON de la respuesta, también en un 4xx (trae su "error").
  Dictionary<string, object> PostJson(string path, object body, out bool ok) {
    ok = false;
    try {
      using (var r = Post(path, body)) using (var sr = new StreamReader(r.GetResponseStream(), Encoding.UTF8)) { ok = true; return Parse(sr.ReadToEnd()); }
    } catch (WebException ex) {
      var resp = ex.Response as HttpWebResponse;
      if (resp == null) return new Dictionary<string, object> { { "error", "No me pude conectar con el server." } };
      using (resp) using (var sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8)) return Parse(sr.ReadToEnd());
    } catch (Exception ex) { return new Dictionary<string, object> { { "error", ex.Message } }; }
  }
  Dictionary<string, object> Parse(string s) { try { return json.DeserializeObject(s) as Dictionary<string, object> ?? new Dictionary<string, object>(); } catch { return new Dictionary<string, object>(); } }
  // Solo https y msteams (lo mismo que valida el server al guardar la opción).
  static bool SafeUrl(string u) { Uri uri; return u != null && Uri.TryCreate(u, UriKind.Absolute, out uri) && (uri.Scheme == "https" || uri.Scheme == "msteams"); }
  void OpenUrl(string u) { if (!SafeUrl(u)) { Log("url rechazada: " + u); return; } try { Process.Start(u); } catch (Exception ex) { Log("abrir url: " + ex.Message); } }

  // Resultado de una acción: lo muestra y cierra la burbuja; con error, la deja abierta para reintentar.
  void Done(string text, bool failed) {
    busy = false;
    statusTb.Text = text ?? ""; statusTb.Foreground = failed ? B("#FB7185") : INK;
    statusTb.Visibility = string.IsNullOrEmpty(text) ? Visibility.Collapsed : Visibility.Visible;
    foreach (var c in actions.Children.OfType<Button>()) c.IsEnabled = failed;
    if (failed) { RestartTimer(); return; }
    doneTimer.Stop(); doneTimer.Start();
  }

  // Lo que hace cada botón. Nada vuelve a la sesión: resolve y process son de la cola "Te necesitan".
  void Act(Dictionary<string, object> b) {
    if (busy) return;
    var act = S(b, "act"); var id = S(b, "id"); var done = S(b, "done");
    pendingSeen = false; badge.Visibility = Visibility.Collapsed; repeatTimer.Stop();
    if (act == "dismiss") { HideBubble(false); return; }
    // Borrador de seguimiento: copia y, si hay link de Teams, lo abre. Local: no va al server y los
    // botones quedan para copiar otro borrador o Deshacer todo. Nunca escribe en Teams.
    if (act == "copy") {
      var ct = S(b, "copy"); var cu = S(b, "url");
      if (ct != null) { try { Clipboard.SetText(ct); } catch (Exception ex) { Log("copiar: " + ex.Message); } }
      if (cu != null) OpenUrl(cu);
      statusTb.Text = done ?? "Copiado"; statusTb.Foreground = INK; statusTb.Visibility = Visibility.Visible;
      RestartTimer(); return;
    }
    if (act == "open") {
      var hash = S(b, "hash");
      if (hash != null && hash.StartsWith("#/")) { try { Process.Start(baseUrl + "/" + hash); } catch { } }
      HideBubble(false); return;
    }
    busy = true; foreach (var c in actions.Children.OfType<Button>()) c.IsEnabled = false;
    if (act == "process") { statusTb.Text = "Procesando…"; statusTb.Foreground = INK; statusTb.Visibility = Visibility.Visible; }
    object option = b.ContainsKey("option") ? b["option"] : null;
    var copy = S(b, "copy"); var url = S(b, "url");
    int minutes = 0; try { minutes = Convert.ToInt32(b.ContainsKey("minutes") ? b["minutes"] : 0); } catch { }
    var myGen = gen;
    ThreadPool.QueueUserWorkItem(_ => {
      bool ok = false; Dictionary<string, object> r = null; string msg = done;
      try {
        if (act == "mute") r = PostJson("/api/widget/mute", new { minutes = minutes }, out ok);
        else if (act == "snooze") {
          r = PostJson("/api/widget/snooze", new { id = id, minutes = minutes }, out ok);
          DateTime until;
          if (ok && msg != null && DateTime.TryParse(S(r, "until"), CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out until)) msg = msg.Replace("{hora}", until.ToLocalTime().ToString("HH:mm"));
          else if (ok) msg = "Listo, te aviso más tarde";
        } else if (act == "resolve" && id != null) {
          r = PostJson("/api/queue/" + Uri.EscapeDataString(id) + "/resolve", new Dictionary<string, object> { { "option", option } }, out ok);
          var eff = r != null && r.ContainsKey("effect") ? r["effect"] as Dictionary<string, object> : null;
          if (ok && S(eff, "summary") != null) msg = S(eff, "summary");
        } else if (act == "process" && id != null) {
          r = PostJson("/api/queue/" + Uri.EscapeDataString(id) + "/process", new Dictionary<string, object>(), out ok);
          if (ok && Flag(r, "empty")) msg = "Ya no había respuestas pendientes";
        } else if (act == "undoall" && id != null) {
          // Deshacer todo del "¿Cómo salió?": revierte todas las acciones del reparto de un clic.
          r = PostJson("/api/debriefs/" + Uri.EscapeDataString(id) + "/undo", new Dictionary<string, object>(), out ok);
          if (ok && S(r, "summary") != null) msg = S(r, "summary");
        } else r = new Dictionary<string, object> { { "error", "Ese botón no hace nada en esta versión del widget." } };
      } catch (Exception ex) { r = new Dictionary<string, object> { { "error", ex.Message } }; }
      // Ítem de la cola que ya estaba cerrado (409 con closed): cuenta como hecho, con el texto del server
      // en tono normal. No copia ni abre nada: esa opción no se aplicó ahora.
      bool closed = !ok && (act == "resolve" || act == "process") && Flag(r, "closed");
      if (closed) { ok = true; msg = S(r, "error") ?? "Esto ya estaba resuelto."; copy = null; url = null; }
      var err = ok ? null : (S(r, "error") ?? "No se pudo.");
      win.Dispatcher.BeginInvoke(new Action(() => {
        // La burbuja ya muestra otra cosa: no se le tocan botones, estado ni timers (ni el repeat del aviso nuevo).
        var stale = myGen != gen;
        if (err != null) { Log("acción " + act + ": " + err); if (!stale) Done(err, true); return; }
        if (act == "mute" && !stale) repeatTimer.Stop();
        // Efecto en el widget de la opción elegida: copiar y abrir (teams-reply hace los dos). Nunca escribe en Teams.
        // Va aunque llegue tarde: el server ya resolvió el ítem y es lo que pediste con el botón.
        if (copy != null) { try { Clipboard.SetText(copy); } catch (Exception ex) { Log("copiar: " + ex.Message); } }
        if (url != null) OpenUrl(url);
        if (stale) { Log("acción " + act + ": terminó con otro aviso en pantalla, no lo toco"); return; }
        Done(msg, false);
      }));
    });
  }

  // ---------- Sugerencias (misma lógica que public/suggest.js) ----------
  // Una sola sugerencia, solo como texto fantasma (sin botones).
  void SetSuggestions(List<string> list) {
    sugs = list.Count > 1 ? list.GetRange(0, 1) : list; sugOff = false;
    PaintGhost();
  }
  void PaintGhost() {
    var rest = (sugOff || streaming || sugs.Count == 0) ? "" : WidgetSuggest.GhostFor(input.Text, sugs[0]);
    ghostTyped.Text = rest.Length > 0 ? input.Text : ""; ghostRest.Text = rest;
  }
  void OnKey(object s, KeyEventArgs e) {
    pendingSeen = false; RestartTimer();
    if (e.Key == Key.Enter && (Keyboard.Modifiers & ModifierKeys.Shift) == 0) { e.Handled = true; Send(); return; }
    if (e.Key == Key.Escape) { if (!sugOff && sugs.Count > 0) { sugOff = true; PaintGhost(); } else HideBubble(false); e.Handled = true; return; }
    if (e.Key == Key.Tab && !sugOff && sugs.Count > 0) {
      var v = WidgetSuggest.TabComplete(input.Text, sugs[0]);
      if (v == null) return;
      e.Handled = true; input.Text = v; input.CaretIndex = v.Length; PaintGhost();
    }
  }

  // "¿Cómo salió?": lo que escribiste va a la ruta del aviso y vuelve la burbuja del resultado (con
  // Deshacer todo). Sale aunque haya llegado otro aviso mientras repartía: es lo que pediste y ahí está
  // el único Deshacer todo. Con error, el texto vuelve al input para reintentar.
  void SendTo(string path, string id, string text) {
    streaming = true; sendBtn.IsEnabled = false; input.Text = ""; SetSuggestions(new List<string>());
    bodyTb.Text = "Repartiendo en el plan, seguimientos y notas…"; copyRow.Children.Clear();
    RestartTimer();
    var myGen = gen;
    ThreadPool.QueueUserWorkItem(_ => {
      bool ok = false; Dictionary<string, object> r = null;
      try { r = PostJson(path, new Dictionary<string, object> { { "text", text }, { "eventId", id } }, out ok); }
      catch (Exception ex) { r = new Dictionary<string, object> { { "error", ex.Message } }; }
      object raw = null;
      var result = ok && r != null && r.TryGetValue("notice", out raw) ? raw as Dictionary<string, object> : null;
      var err = result != null ? null : (S(r, "error") ?? "No se pudo.");
      win.Dispatcher.BeginInvoke(new Action(() => {
        streaming = false; sendBtn.IsEnabled = true;
        if (err != null) {
          Log("reparto: " + err);
          if (myGen != gen) return;
          bodyTb.Text = err; input.Text = text; input.CaretIndex = text.Length; RestartTimer(); return;
        }
        ShowNotice(result);
      }));
    });
  }

  // ---------- Responderle al asistente desde la burbuja ----------
  void Send() {
    var text = input.Text.Trim();
    if (text.Length == 0 || streaming) return;
    if (sendPath != null && sendPath.StartsWith("/api/")) { SendTo(sendPath, sendId, text); return; }
    ToReply(); // si quedaba un aviso "notice", la respuesta va en el layout de respuesta
    streaming = true; sendBtn.IsEnabled = false; input.Text = ""; SetSuggestions(new List<string>());
    titleTb.Text = "Vos: " + (text.Length > 40 ? text.Substring(0, 40) + "…" : text);
    bodyTb.Text = "Pensando…"; openHash = "#/chat"; SetSummary(null);
    RestartTimer();
    // Como en Act: si llega otro aviso mientras responde, lo que sigue de esta respuesta no lo pisa.
    // Queda guardada en la conversación (#/chat de la app): el server la persiste igual.
    var myGen = gen;
    ThreadPool.QueueUserWorkItem(_ => {
      var acc = new StringBuilder(); string final = null; List<string> next = null; string err = null;
      // El server manda la línea RESUMEN como evento "summary" (nunca cruda); al llegar, se muestra solo eso.
      string summary = null, doneSummary = null;
      try {
        var st = (Dictionary<string, object>)json.DeserializeObject(Get("/api/widget/state"));
        var conv = S(st, "convId");
        using (var r = Post("/api/chat/" + conv + "/send", new { text = text, from = "widget" }))
        using (var sr = new StreamReader(r.GetResponseStream(), Encoding.UTF8)) {
          string line;
          while ((line = sr.ReadLine()) != null) {
            if (!line.StartsWith("data:")) continue;
            var ev = (Dictionary<string, object>)json.DeserializeObject(line.Substring(5).Trim());
            var type = S(ev, "type");
            if (type == "summary") {
              summary = S(ev, "text");
              var sum = summary;
              win.Dispatcher.BeginInvoke(new Action(() => { if (myGen != gen) return; SetSummary(sum); bodyTb.Text = ""; }));
            } else if (type == "delta") {
              acc.Append(S(ev, "text"));
              if (summary != null) continue;
              var shown = acc.ToString(); int cut = shown.IndexOf("``" + "`asistente-"); if (cut >= 0) shown = shown.Substring(0, cut);
              win.Dispatcher.BeginInvoke(new Action(() => { if (myGen != gen) return; bodyTb.Text = shown.Trim(); }));
            } else if (type == "tool") {
              var name = S(ev, "name");
              win.Dispatcher.BeginInvoke(new Action(() => { if (myGen != gen) return; if (acc.Length == 0 && summary == null) bodyTb.Text = "Usando " + name + "…"; }));
            } else if (type == "fallback") {
              acc.Clear(); summary = null;
              win.Dispatcher.BeginInvoke(new Action(() => { if (myGen != gen) return; SetSummary(null); bodyTb.Text = "Pensando…"; }));
            } else if (type == "done") {
              var msg = ev["message"] as Dictionary<string, object>;
              doneSummary = S(ev, "summary");
              final = S(msg, "content") ?? acc.ToString();
              if (S(msg, "status") != "ok") err = S(msg, "error");
              var arr = msg.ContainsKey("suggestions") ? msg["suggestions"] as object[] : null;
              next = arr == null ? new List<string>() : arr.Select(x => x.ToString()).ToList();
            } else if (type == "error") err = S(ev, "error");
          }
        }
      } catch (Exception ex) { err = ex.Message; }
      win.Dispatcher.BeginInvoke(new Action(() => {
        streaming = false; sendBtn.IsEnabled = true;
        // Descartada: solo se libera el envío y se repinta la sugerencia del aviso nuevo (streaming la ocultaba).
        if (myGen != gen) { Log("respuesta del chat descartada: hay otro aviso en pantalla (queda en #/chat)"); PaintGhost(); return; }
        titleTb.Text = "El asistente respondió";
        var failed = err != null && string.IsNullOrEmpty(final);
        SetSummary(failed ? null : doneSummary ?? summary);
        SetBody(failed ? "No pude responder: " + err : (final ?? "").Trim());
        SetSuggestions(next ?? new List<string>());
        RestartTimer();
      }));
    });
  }
}
'@) + [Environment]::NewLine + $place)
$icon = Join-Path (Split-Path $PSScriptRoot -Parent) "public\widget-icon.png"
$sounds = Join-Path (Split-Path $PSScriptRoot -Parent) "sounds"
$w = New-Object AsistenteWidget($Base, $icon, $sounds, $Log, $Title)
$w.Run()
