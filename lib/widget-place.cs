// Port en C# de placeBubble y restoreIcon (lib/widget.mjs). Todo en DIPs de WPF.
// test/widget-place.test.mjs compara los dos con los mismos casos: si cambiás uno, cambiá el otro.
public static class WidgetPlace {
  public const double ICON = 60, GAP = 10, ZONE = 400;
  public static string LastDir = "";

  static double Clamp(double v, double lo, double hi) { return System.Math.Min(System.Math.Max(v, lo), System.Math.Max(lo, hi)); }

  // Devuelve { x, y } de la burbuja; la dirección queda en LastDir.
  public static double[] Bubble(double ix, double iy, double iw, double ih, double bw, double bh, double l, double t, double r, double b) {
    double leftX = ix - GAP - bw, rightX = ix + iw + GAP, x; string h;
    if (leftX >= l) { x = leftX; h = "izquierda"; }
    else if (rightX + bw <= r) { x = rightX; h = "derecha"; }
    else { x = Clamp(leftX, l, r - bw); h = "izquierda"; }
    double y = iy + ih - bh; string v = "arriba";
    if (y < t) { y = iy; v = "abajo"; }
    LastDir = h + "-" + v;
    return new double[] { Clamp(x, l, r - bw), Clamp(y, t, b - bh) };
  }

  // Esquina de abajo a la derecha del ícono. was: { left, top, right, bottom } por monitor; el primero es el principal.
  public static double[] Restore(double sx, double sy, double[][] was) {
    var def = new double[] { was[0][2] - 24, was[0][3] - ZONE };
    if (double.IsNaN(sx) || double.IsNaN(sy) || double.IsInfinity(sx) || double.IsInfinity(sy)) return def;
    double rl = sx - ICON, rt = sy - ICON, rr = sx, rb = sy;
    foreach (var w in was) if (rl >= w[0] && rt >= w[1] && rr <= w[2] && rb <= w[3]) return new double[] { sx, sy };
    foreach (var w in was)
      if (rl < w[2] && rr > w[0] && rt < w[3] && rb > w[1]) return new double[] { Clamp(sx, w[0] + ICON, w[2]), Clamp(sy, w[1] + ICON, w[3]) };
    return def;
  }
}

// Port de ghostFor y tabComplete (public/suggest.js): una sola sugerencia, sin ciclo.
public static class WidgetSuggest {
  public static string GhostFor(string value, string sug) {
    value = value ?? "";
    if (string.IsNullOrEmpty(sug) || sug.Length <= value.Length) return "";
    return sug.StartsWith(value, System.StringComparison.OrdinalIgnoreCase) ? sug.Substring(value.Length) : "";
  }
  // El texto completo, o null si Tab no tiene que hacer nada.
  public static string TabComplete(string value, string sug) {
    value = value ?? "";
    if (string.IsNullOrEmpty(sug)) return null;
    if (value.Length == 0 || GhostFor(value, sug).Length > 0) return sug;
    return null;
  }
}
