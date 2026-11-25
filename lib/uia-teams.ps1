# Vigía de banners de Teams por eventos (sin pollear).
# El Teams nuevo muestra sus notificaciones en ventanas propias (WebView2, clase
# TeamsWebView del proceso ms-teams.exe), no como toasts de Windows. Este proceso se
# engancha con SetWinEventHook a EVENT_OBJECT_SHOW y, cuando Teams muestra una ventana,
# lee su árbol de UI Automation y escribe una línea JSON por stdout.
# En reposo queda bloqueado en GetMessage: 0 % de CPU.
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, System.Diagnostics.Process -TypeDefinition @"
using System;
using System.Text;
using System.Threading;
using System.Diagnostics;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Windows.Automation;

public static class TeamsBanners {
  const uint EVENT_OBJECT_SHOW = 0x8002;
  const uint WINEVENT_OUTOFCONTEXT = 0;
  delegate void WinEventProc(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time);
  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc proc, uint pid, uint tid, uint flags);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG m, IntPtr h, uint a, uint b);
  [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG m);
  [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG m);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [StructLayout(LayoutKind.Sequential)] public struct MSG { public IntPtr hwnd; public uint msg; public IntPtr w; public IntPtr l; public uint time; public int x; public int y; }
  public struct RECT { public int L, T, R, B; }

  static WinEventProc keep; // que el GC no se lleve el delegate
  static readonly Dictionary<int, bool> teamsPid = new Dictionary<int, bool>();
  static readonly object outLock = new object();

  static string J(string s) {
    if (s == null) return "null";
    var b = new StringBuilder("\"");
    foreach (char c in s) {
      if (c == '"') b.Append("\\\""); else if (c == '\\') b.Append("\\\\");
      else if (c < 0x20) b.Append("\\u").Append(((int)c).ToString("x4"));
      else b.Append(c);
    }
    return b.Append('"').ToString();
  }
  static void Emit(string json) { lock (outLock) { Console.Out.WriteLine(json); Console.Out.Flush(); } }

  static bool IsTeams(int pid) {
    bool v;
    if (teamsPid.TryGetValue(pid, out v)) return v;
    try { v = Process.GetProcessById(pid).ProcessName.Equals("ms-teams", StringComparison.OrdinalIgnoreCase); } catch { v = false; }
    teamsPid[pid] = v;
    return v;
  }

  static void OnEvent(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time) {
    if (idObject != 0 || idChild != 0 || hwnd == IntPtr.Zero) return;
    if (GetAncestor(hwnd, 2) != hwnd) return; // solo ventanas de primer nivel
    int pid; GetWindowThreadProcessId(hwnd, out pid);
    if (!IsTeams(pid)) return;
    var cls = new StringBuilder(256); GetClassName(hwnd, cls, 256);
    var t0 = DateTime.UtcNow;
    var h = hwnd;
    // La lectura va fuera del hilo del hook (UIA desde el callback puede trabarse).
    ThreadPool.QueueUserWorkItem(_ => Read(h, cls.ToString(), t0));
  }

  static void Read(IntPtr hwnd, string cls, DateTime t0) {
    var texts = new List<string>();
    string title = "";
    RECT r; GetWindowRect(hwnd, out r);
    int w = r.R - r.L, hgt = r.B - r.T;
    try {
      var tb = new StringBuilder(512); GetWindowText(hwnd, tb, 512); title = tb.ToString();
      // Una ventana grande es la principal de Teams: no se lee entera.
      bool small = w > 0 && hgt > 0 && w <= 900 && hgt <= 600;
      if (small) {
        for (int attempt = 0; attempt < 3 && texts.Count == 0; attempt++) {
          Thread.Sleep(attempt == 0 ? 350 : 700); // el contenido web tarda un poco en pintarse
          var el = AutomationElement.FromHandle(hwnd);
          var all = el.FindAll(TreeScope.Descendants, Condition.TrueCondition);
          var seen = new HashSet<string>();
          foreach (AutomationElement e in all) {
            string n = null;
            try { n = e.Current.Name; } catch { }
            if (!string.IsNullOrWhiteSpace(n) && seen.Add(n.Trim())) texts.Add(n.Trim());
            if (texts.Count >= 60) break;
          }
        }
      }
    } catch (Exception ex) {
      Emit("{\"type\":\"error\",\"error\":" + J(ex.GetType().Name + ": " + ex.Message) + "}");
    }
    var sb = new StringBuilder("{\"type\":\"show\",\"at\":" + J(t0.ToString("o")) + ",\"ms\":" + (int)(DateTime.UtcNow - t0).TotalMilliseconds
      + ",\"hwnd\":" + hwnd.ToInt64() + ",\"class\":" + J(cls) + ",\"title\":" + J(title)
      + ",\"rect\":[" + r.L + "," + r.T + "," + w + "," + hgt + "],\"texts\":[");
    for (int i = 0; i < texts.Count; i++) { if (i > 0) sb.Append(','); sb.Append(J(texts[i])); }
    Emit(sb.Append("]}").ToString());
  }

  public static void Run() {
    keep = OnEvent;
    var hook = SetWinEventHook(EVENT_OBJECT_SHOW, EVENT_OBJECT_SHOW, IntPtr.Zero, keep, 0, 0, WINEVENT_OUTOFCONTEXT);
    if (hook == IntPtr.Zero) { Emit("{\"type\":\"error\",\"error\":\"SetWinEventHook falló\"}"); return; }
    Emit("{\"type\":\"ready\",\"pid\":" + Process.GetCurrentProcess().Id + "}");
    MSG m;
    while (GetMessage(out m, IntPtr.Zero, 0, 0) > 0) { TranslateMessage(ref m); DispatchMessage(ref m); }
  }
}
"@
[TeamsBanners]::Run()
