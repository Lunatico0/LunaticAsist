// Los tests corren con un perfil inventado (test/fixtures/profile.test.json), nunca con el
// profile.json real. Va como PRIMER import de cada test: lib/profile.mjs lee el env al cargarse,
// y los servers que lanzan los tests lo heredan por process.env.
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TEST_PROFILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "profile.test.json");
process.env.ASISTENTE_PROFILE = TEST_PROFILE;
