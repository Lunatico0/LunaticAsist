import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_IMPORTANT_GROUPS, DEFAULT_IMPORTANT_PEOPLE, parseTeamsToast, classifyImportance, isTruncated,
  normalizeGroups, normalizePeople, matchGroup, matchPerson, migrateImportance, quotaAllows, teamsRunningFrom,
} from "../lib/importance.mjs";

const opts = { groups: DEFAULT_IMPORTANT_GROUPS, people: DEFAULT_IMPORTANT_PEOPLE };
const nov = (over) => ({ id: "wpn-1", source: "teams", kind: "message", title: "", body: "", at: "2026-11-18T12:00:00.000Z", ...over });

test("de entrada: grupos Kiosko Testing y Kiosko (exactos) y la persona JD Kim", () => {
  assert.deepEqual(DEFAULT_IMPORTANT_GROUPS, [{ name: "Kiosko Testing", match: "exacta" }, { name: "Kiosko", match: "exacta" }]);
  assert.deepEqual(DEFAULT_IMPORTANT_PEOPLE, ["JD Kim"]);
});

test("parseTeamsToast: 1:1, grupo con 'Remitente: texto' y grupo con 'X in Y'", () => {
  assert.deepEqual(parseTeamsToast("Juan Perez", "Dale, mañana lo vemos"), { sender: "Juan Perez", chat: null, text: "Dale, mañana lo vemos", group: false });
  assert.deepEqual(parseTeamsToast("Kiosko Testing", "Betsabe Amaguai: probamos la 1.37.0"), { sender: "Betsabe Amaguai", chat: "Kiosko Testing", text: "probamos la 1.37.0", group: true });
  assert.deepEqual(parseTeamsToast("Sofia Ruiz in Kiosko", "¿Viste lo del exchange?"), { sender: "Sofia Ruiz", chat: "Kiosko", text: "¿Viste lo del exchange?", group: true });
  assert.deepEqual(parseTeamsToast("Sofia Ruiz en Kiosko", "hola"), { sender: "Sofia Ruiz", chat: "Kiosko", text: "hola", group: true });
});

test("matchGroup: exacta normalizada por defecto; 'contiene' solo si se pide", () => {
  const g = [{ name: "Kiosko", match: "exacta" }, { name: "QA", match: "contiene" }];
  assert.equal(matchGroup("kiosko", g), true);
  assert.equal(matchGroup("  Kiosko ", g), true);
  assert.equal(matchGroup("Kiosko Testing", g), false, "Kiosko exacto no se come a Kiosko Testing");
  assert.equal(matchGroup("Kiosko Marketing", g), false);
  assert.equal(matchGroup("QA Acme noviembre", g), true);
  assert.equal(matchGroup(null, g), false);
});

test("matchPerson: por nombre, sin mayúsculas ni tildes, palabras completas", () => {
  const p = ["JD Kim", "Sofia"];
  assert.equal(matchPerson("JD Kim", p), true);
  assert.equal(matchPerson("jd kim (Acme)", p), true);
  assert.equal(matchPerson("Sofía Ruiz", p), true, "sin tildes");
  assert.equal(matchPerson("Mckcarthy", ["JD"]), false, "JD no matchea adentro de otra palabra");
  assert.equal(matchPerson("JD Kim", ["JD"]), true);
  assert.equal(matchPerson("Juan Perez", p), false);
});

test("classifyImportance: directo, mención y calendario siguen siendo importantes", () => {
  assert.equal(classifyImportance(nov({ title: "Juan Perez", body: "Dale" }), opts).reason, "directo");
  assert.equal(classifyImportance(nov({ title: "Random Group", body: "Nelson Vargas: @Ana Torres mirá" }), opts).reason, "mención");
  assert.equal(classifyImportance(nov({ kind: "calendar", title: "Susana Lopez", body: "Te invitó a UX Meet" }), opts).reason, "calendario");
});

test("classifyImportance: una persona importante es importante en cualquier grupo", () => {
  const r = classifyImportance(nov({ title: "[Proyecto - Estudio]", body: "JD Kim: necesito el build" }), opts);
  assert.deepEqual([r.important, r.reason], [true, "persona"]);
});

test("classifyImportance: [Proyecto - Estudio] ya no es grupo importante salvo mención o persona", () => {
  assert.equal(classifyImportance(nov({ title: "[Proyecto - Estudio]", body: "Juan Perez: change report del deploy" }), opts).important, false);
  assert.equal(classifyImportance(nov({ title: "[Proyecto - Estudio]", body: "Juan Perez: @Ana Torres ¿lo ves?" }), opts).reason, "mención");
});

test("classifyImportance: grupos importantes exactos", () => {
  assert.equal(classifyImportance(nov({ title: "Kiosko Testing", body: "Betsabe Amaguai: listo" }), opts).reason, "grupo");
  assert.equal(classifyImportance(nov({ title: "Sofia Ruiz in Kiosko", body: "dale" }), opts).reason, "grupo");
  assert.equal(classifyImportance(nov({ title: "Kiosko Marketing", body: "Susana Lopez: hola" }), opts).important, false);
});

test("classifyImportance: otro grupo sin mención ni persona no es importante; lo que no es Teams tampoco", () => {
  const r = classifyImportance(nov({ title: "After Office Acme", body: "Susana Lopez: ¿quién viene?" }), opts);
  assert.deepEqual([r.important, r.reason, r.chat, r.sender], [false, null, "After Office Acme", "Susana Lopez"]);
  assert.equal(classifyImportance(nov({ source: "otra", title: "Mamá", body: "hola" }), opts).important, false);
});

test("classifyImportance acepta todavía una lista de grupos como texto (forma vieja)", () => {
  assert.equal(classifyImportance(nov({ title: "Kiosko Testing", body: "Betsabe Amaguai: listo" }), ["Kiosko Testing"]).reason, "grupo");
});

test("isTruncated detecta textos recortados, vacíos o genéricos", () => {
  for (const t of ["Te paso lo que hablamos ayer sobre el exchange y...", "Mirá esto…", "", "   ", "Sent a message", "Sofia Ruiz sent a message", "Envió un mensaje", "Sent an image", "Sent a file", "Te envió un archivo adjunto", "(image)", "Imagen"]) {
    assert.equal(isTruncated(t), true, JSON.stringify(t));
  }
  for (const t of ["Dale, lo hacemos mañana", "¿Lo ves vos?", "Listo. El deploy quedó."]) assert.equal(isTruncated(t), false, t);
});

test("normalizeGroups: textos u objetos, sin vacíos ni duplicados, exacta por defecto", () => {
  assert.deepEqual(normalizeGroups([" Kiosko ", "kiosko", "", { name: "QA", match: "contiene" }, null, { name: "QA " }]), [{ name: "Kiosko", match: "exacta" }, { name: "QA", match: "contiene" }]);
  assert.equal(normalizeGroups("no"), null);
  assert.equal(normalizeGroups([{ name: "x", match: "parecido" }]), null);
  assert.equal(normalizeGroups(Array.from({ length: 51 }, (_, i) => `g${i}`)), null, "tope de 50");
});

test("normalizePeople limpia y saca duplicados", () => {
  assert.deepEqual(normalizePeople([" JD Kim ", "jd kim", "", "Sofia"]), ["JD Kim", "Sofia"]);
  assert.equal(normalizePeople("JD"), null);
});

test("migrateImportance: JD pasa de grupos a personas, [Proyecto - Estudio] sale y los grupos quedan exactos", () => {
  const m = migrateImportance({ importantGroups: ["Kiosko Testing", "[Proyecto - Estudio]", "Kiosko", "JD"] });
  assert.deepEqual(m.importantGroups, [{ name: "Kiosko Testing", match: "exacta" }, { name: "Kiosko", match: "exacta" }]);
  assert.deepEqual(m.importantPeople, ["JD Kim", "JD"]);
  assert.equal(m.importanceVersion, 4);
  // Ya migrado: no toca nada.
  assert.deepEqual(migrateImportance(m), m);
  // Sin nada guardado: los valores de entrada.
  assert.deepEqual(migrateImportance({}).importantPeople, ["JD Kim"]);
});

test("quotaAllows respeta el tope diario en hora Argentina", () => {
  assert.equal(quotaAllows({}, new Date("2026-11-18T12:00:00Z"), 20), true);
  assert.equal(quotaAllows({ date: "2026-11-18", count: 20 }, new Date("2026-11-18T12:00:00Z"), 20), false);
  assert.equal(quotaAllows({ date: "2026-11-17", count: 20 }, new Date("2026-11-18T12:00:00Z"), 20), true);
  assert.equal(quotaAllows({ date: "2026-11-18", count: 0 }, new Date("2026-11-18T12:00:00Z"), 0), false, "tope 0 apaga los pedidos");
});

test("teamsRunningFrom lee la salida de tasklist", () => {
  assert.equal(teamsRunningFrom('"ms-teams.exe","19264","Console","1","21,864 K"\r\n'), true);
  assert.equal(teamsRunningFrom("INFO: No tasks are running which match the specified criteria.\r\n"), false);
  assert.equal(teamsRunningFrom(""), false);
});

test("classifyImportance usa remitente y chat ya leídos del banner de Teams", () => {
  const dm = { id: "uia-1", source: "teams", kind: "message", via: "banner", title: "Juan Perez", body: "Dale", sender: "Juan Perez", chat: null };
  assert.equal(classifyImportance(dm, opts).reason, "directo");
  const grp = { ...dm, title: "Betsabe Amaguai", sender: "Betsabe Amaguai", chat: "Kiosko Testing", body: "listo" };
  assert.equal(classifyImportance(grp, opts).reason, "grupo");
  const jd = { ...dm, title: "JD Kim", sender: "JD Kim", chat: "[Proyecto - Estudio]", body: "build?" };
  assert.equal(classifyImportance(jd, opts).reason, "persona");
});

test("classifyImportance: la notificación de prueba nunca es importante", () => {
  const t = { id: "uia-2", source: "teams", kind: "test", via: "banner", title: "Ana.Torres@acme....", body: "Esta es una notificación de prueba", sender: "Ana.Torres@acme....", chat: null };
  assert.deepEqual([classifyImportance(t, opts).important, classifyImportance(t, opts).reason], [false, "prueba"]);
});
