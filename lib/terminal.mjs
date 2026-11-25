// Comandos interactivos de Claude Code (/login, /permissions, /mcp...): en claude -p no sirven,
// así que el server abre una consola aparte con `claude "<comando>"` en la carpeta del asistente.
// Mismo camino que session.open (lib/opensession.mjs): Windows Terminal y, si no está, cmd start.
import { isTestServer, resolveClaudeBin } from "./claude.mjs";
import { wtSemi, innerArg, cmdSafe, resolveWtBin, launchSession } from "./opensession.mjs";

/** { file, args, verbatim } para abrir la consola, o null fuera de Windows o sin claude. */
export function buildTerminalCommand(cmd, cwd, platform = process.platform, { claudeBin = resolveClaudeBin(), wtBin = resolveWtBin(), comspec = process.env.ComSpec || "cmd.exe" } = {}) {
  if (platform !== "win32" || !claudeBin) return null;
  const command = String(cmd || "").trim();
  if (wtBin) {
    const args = ["-w", "0", "new-tab", "--title", wtSemi(`Claude ${command}`), "-d", wtSemi(cwd), wtSemi(claudeBin), wtSemi(innerArg(command))];
    return { file: wtBin, args, verbatim: false };
  }
  // verbatim: Node no recomilla; /s saca las comillas de afuera y cmd /k las del comando de adentro.
  const line = `start "" /D "${cwd}" cmd /k ""${claudeBin}" "${cmdSafe(command)}""`;
  return { file: comspec, args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
}

/**
 * Abre la consola y la suelta. En un server de test nunca abre una ventana: solo lo deja en el log.
 * Devuelve { ok, skipped?, error? }.
 */
export function launchTerminal(cmd, { cwd, platform = process.platform, spawn, claudeBin = resolveClaudeBin(), wtBin = resolveWtBin(), comspec, testServer = isTestServer(), log = () => {}, env } = {}) {
  if (testServer) {
    log(`terminal: server de test, no abro la consola para ${cmd}`);
    return { ok: true, skipped: true };
  }
  const launch = buildTerminalCommand(cmd, cwd, platform, { claudeBin, wtBin, comspec });
  if (!launch) return { ok: false, error: platform !== "win32" ? "Abrir una terminal solo funciona en Windows." : "No encontré claude.exe. Instalá Claude Code o seteá CLAUDE_BIN." };
  launchSession(launch, { spawn, log, env });
  return { ok: true };
}
