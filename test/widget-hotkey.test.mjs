import "./helpers/profile.mjs";
// 5.3 atajo global del widget: Ctrl+Alt+L (RegisterHotKey) abre la burbuja con el campo listo y se
// libera al cerrar (UnregisterHotKey). El widget no se lanza: se compila el bloque C# de widget.ps1
// aislado con Add-Type (mismas referencias) y se mira por reflexión que el atajo esté.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PS1 = path.join(ROOT, "lib", "widget.ps1");

test("widget.ps1: el atajo se registra al crear el ícono y se libera al cerrarlo", () => {
  const src = readFileSync(PS1, "utf8");
  assert.match(src, /win\.SourceInitialized \+= \(s, e\) => \{[^}]*RegisterQuickKey\(\);/);
  assert.match(src, /win\.Closed \+= \(s, e\) => \{ UnregisterQuickKey\(\);/);
  assert.match(src, /RegisterHotKey\(hwnd, HOTKEY_ID, MOD_CONTROL \| MOD_ALT \| MOD_NOREPEAT, VK_L\)/);
  assert.match(src, /no se pudo registrar[^;]*sigo sin atajo/, "si falla, queda en el log y el widget sigue");
});

test("widget.ps1: el bloque C# compila aislado y trae Ctrl+Alt+L", { skip: process.platform !== "win32", timeout: 120000 }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "asis-hotkey-"));
  const script = path.join(dir, "compile.ps1");
  writeFileSync(script, `
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Xaml, System.Web.Extensions
$wpf = [System.Windows.Window].Assembly.Location
$core = [System.Windows.UIElement].Assembly.Location
$winBaseAsm = [System.Windows.DependencyObject].Assembly.Location
$xaml = [System.Xaml.XamlReader].Assembly.Location
$web = [System.Web.Script.Serialization.JavaScriptSerializer].Assembly.Location
$ps1 = [IO.File]::ReadAllText('${PS1.replace(/'/g, "''")}', [Text.Encoding]::UTF8)
$m = [regex]::Match($ps1, "-TypeDefinition \\(\\(@'\\r?\\n([\\s\\S]*?)\\r?\\n'@\\)")
if (-not $m.Success) { throw "no encontré el bloque C#" }
$place = [IO.File]::ReadAllText('${path.join(ROOT, "lib", "widget-place.cs").replace(/'/g, "''")}', [Text.Encoding]::UTF8)
Add-Type -ReferencedAssemblies $wpf, $core, $winBaseAsm, $xaml, $web, System, System.Core -TypeDefinition ($m.Groups[1].Value + [Environment]::NewLine + $place)
$t = [AsistenteWidget]
$f = [Reflection.BindingFlags]'NonPublic,Static,Instance'
foreach ($n in 'RegisterQuickKey','UnregisterQuickKey','QuickKeyHook','QuickCapture') { if ($t.GetMethod($n, $f)) { "metodo $n" } }
foreach ($n in 'RegisterHotKey','UnregisterHotKey') { $x = $t.GetMethod($n, $f); if ($x -and ($x.Attributes -band [Reflection.MethodAttributes]::PinvokeImpl)) { "pinvoke $n" } }
foreach ($n in 'MOD_ALT','MOD_CONTROL','MOD_NOREPEAT','VK_L','WM_HOTKEY') { "$n=" + $t.GetField($n, $f).GetRawConstantValue() }
`, "utf8");
  const out = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], { encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  assert.deepEqual(out.stdout.trim().split(/\r?\n/), [
    "metodo RegisterQuickKey", "metodo UnregisterQuickKey", "metodo QuickKeyHook", "metodo QuickCapture",
    "pinvoke RegisterHotKey", "pinvoke UnregisterHotKey",
    "MOD_ALT=1", "MOD_CONTROL=2", "MOD_NOREPEAT=16384", "VK_L=76", "WM_HOTKEY=786",
  ]);
});
