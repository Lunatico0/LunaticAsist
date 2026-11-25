import "./helpers/profile.mjs";
// Tildes, eñes y emoji entre el server y los procesos de PowerShell (widget y vigía de
// Teams). Windows PowerShell 5.1 decodifica sin charset como ANSI: este test usa el mismo
// camino que el widget (HttpWebRequest + StreamReader con Encoding.UTF8 explícito).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SAMPLE = "Así ¿Qué ñandú 😀";
const win = process.platform === "win32";
const codepoints = (s) => [...s].map((c) => c.codePointAt(0)).join(",");

test("el server manda JSON y SSE con charset=utf-8, y el widget lo decodifica bien", { skip: !win, timeout: 60000 }, async () => {
  const port = 4599;
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: mkdtempSync(path.join(tmpdir(), "asis-enc-")), ASISTENTE_NO_DESKTOP: "1" },
    stdio: "ignore", windowsHide: true,
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await new Promise((r) => setTimeout(r, 150)); }
    assert.match((await fetch(`${base}/api/health`)).headers.get("content-type"), /charset=utf-8/);
    // PowerShell escucha el SSE como el widget y devuelve el título en code points (sin depender de la consola).
    const ps = `$ErrorActionPreference='Stop'
$req = [System.Net.WebRequest]::Create('${base}/api/events'); $req.Timeout = 20000
$res = $req.GetResponse(); "CT=" + $res.ContentType; [Console]::Out.Flush()
$sr = New-Object System.IO.StreamReader($res.GetResponseStream(), [System.Text.Encoding]::UTF8)
while ($true) { $l = $sr.ReadLine(); if ($l -eq $null) { break }
  if ($l.StartsWith('data:') -and $l.Contains('"kind":"test"')) {
    Add-Type -AssemblyName System.Web.Extensions
    $o = (New-Object System.Web.Script.Serialization.JavaScriptSerializer).DeserializeObject($l.Substring(5))
    $t = $o['title']; $cps = @(); for ($i = 0; $i -lt $t.Length; $i++) { if ([char]::IsSurrogatePair($t, $i)) { $cps += [char]::ConvertToUtf32($t, $i); $i++ } else { $cps += [int]$t[$i] } }
    "CP=" + ($cps -join ','); break } }`;
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    // Espera a que PowerShell esté conectado al SSE (arrancar PowerShell tarda más de 2,5 s con la PC cargada).
    for (let i = 0; i < 200 && !out.includes("CT="); i++) await new Promise((r) => setTimeout(r, 100));
    await fetch(`${base}/api/widget/test`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: SAMPLE, text: SAMPLE }) });
    await new Promise((resolve) => child.on("close", resolve));
    assert.match(out, /CT=text\/event-stream; charset=utf-8/);
    assert.equal(/CP=([\d,]+)/.exec(out)?.[1], codepoints(SAMPLE));
  } finally {
    server.kill();
  }
});

test("el vigía de Teams escribe UTF-8 por stdout y node lo lee bien", { skip: !win, timeout: 30000 }, () => {
  // Mismo seteo que lib/uia-teams.ps1: [Console]::OutputEncoding = UTF8 y una línea JSON.
  const ps = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $s = [char]0x41 + 's' + [char]0xED + ' ' + [char]0xBF + 'Qu' + [char]0xE9 + ' ' + [char]0xF1 + 'and' + [char]0xFA + ' ' + [char]::ConvertFromUtf32(0x1F600); [Console]::Out.WriteLine('{\"type\":\"show\",\"texts\":[\"' + $s + '\"]}')";
  const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", windowsHide: true });
  assert.deepEqual(JSON.parse(out.trim()).texts, [SAMPLE]);
});
