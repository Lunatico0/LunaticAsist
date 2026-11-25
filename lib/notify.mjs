// Toast nativo de Windows con PowerShell 5.1 y las APIs de WinRT, sin módulos externos.
// Usa el AppUserModelID de PowerShell para que Windows acepte el aviso sin registrar una app.
import { execFile } from "node:child_process";

const xmlEscape = (s) => String(s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&apos;");

const POWERSHELL_APP_ID = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

export function toastScript(title, body, url = "") {
  const launch = url ? ` activationType="protocol" launch="${xmlEscape(url)}"` : "";
  const xml = `<toast scenario="reminder"${launch}><visual><binding template="ToastGeneric"><text>${xmlEscape(title)}</text><text>${xmlEscape(body)}</text></binding></visual>`
    + (url ? `<actions><action content="Abrir el asistente" activationType="protocol" arguments="${xmlEscape(url)}"/><action content="Cerrar" activationType="system" arguments="dismiss"/></actions>` : "")
    + `</toast>`;
  // Comillas simples de PowerShell: el XML ya no tiene ' (se escaparon a &apos;).
  return [
    "$ErrorActionPreference = 'Stop'",
    "[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]",
    "[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]",
    "$x = New-Object Windows.Data.Xml.Dom.XmlDocument",
    `$x.LoadXml('${xml}')`,
    "$t = [Windows.UI.Notifications.ToastNotification]::new($x)",
    `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${POWERSHELL_APP_ID}').Show($t)`,
  ].join("; ");
}

// Sin escritorio (servers de los tests) no hay toast: arrancan sin estado de cierre y avisaban en cada corrida.
export function showToast(title, body, url = "", { env = process.env, exec = execFile, platform = process.platform } = {}) {
  return new Promise((resolve) => {
    if (env.ASISTENTE_NO_DESKTOP === "1") return resolve({ ok: false, skipped: true, error: "sin escritorio" });
    if (platform !== "win32") return resolve({ ok: false, error: "solo Windows" });
    const encoded = Buffer.from(toastScript(title, body, url), "utf16le").toString("base64");
    exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      { windowsHide: true, timeout: 20000 },
      (err, _out, stderr) => resolve(err ? { ok: false, error: String(stderr || err.message).slice(0, 400) } : { ok: true }));
  });
}
