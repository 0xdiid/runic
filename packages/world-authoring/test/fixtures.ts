// The rooms and world the tests check against: prologue rooms and the §6.2 hamlet example, with a fixture game
// that adds a style pack to the framework's library.
import { fileURLToPath } from "node:url";

import { loadGameLibrary } from "../src/objects/game.ts";

await loadGameLibrary(fileURLToPath(new URL("./fixtures/game", import.meta.url)));

export const ROOMS = fileURLToPath(new URL("./fixtures/rooms", import.meta.url));
export const WORLD = fileURLToPath(new URL("./fixtures/world", import.meta.url));
