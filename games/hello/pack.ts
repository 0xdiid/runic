// The smallest second game: no OSRS vocabulary, no client imports, the default ruleset, a
// 400 ms tick and its own appearance block (data/rules.json). kit-server's hello test boots
// it; docs/HELLO-WORLD.md walks through it.
import { createKit, defineIntent, defineMessage, type Kit, registerGamemode, type WidgetSchemaGroup } from "@runic/kit";
import game from "./game.json";

export { createKit };

/** The client asks to wave `times` times; the pack counts every wave the player made. */
export const WAVE = defineIntent("wave", { times: "int" });
/** Authored spot animation 8000 (cache/spotanim.json), played on every wave. */
export const WAVE_SPOT = 8000;
/** The running total, back to the client. */
export const WAVED = defineMessage("waved", { total: "int" });
/** A signpost: a custom group with a text input; Enter tells the pack where the player wants to go. */
const SIGN = 900;
const SIGN_INPUT = 2;
/** A runner session (kit-session's example minigame): the client plays it from the seed. */
export const RUN_START = defineIntent("run_start", {});
export const RUN_SEED = defineMessage("run_seed", { seed: "int" });
/** The run's input log and the score the client saw; the server replays the log to pay. */
export const RUN_END = defineIntent("run_end", { log: "bytes", score: "int" });
/** Authored audio (cache/sounds, cache/music): the wave's chime and the square's tune. */
export const WAVE_SOUND = 20000;
export const HELLO_TRACK = 9000;

export function register(kit: Kit): void {
  const { host, registry } = kit;
  registerGamemode(kit, game, {
    hello: () => {
      host.events.on("player:login", ({ player }) => {
        player.state.set("logins", Number(player.state.get("logins") ?? 0) + 1);
        host.messages.game(player, "Welcome to Hello.");
        host.interfaces.openModal(player, SIGN);
        // The whole game is one square, so its tune plays from login.
        host.sound.song(player, HELLO_TRACK);
      });
      // A new content epoch remounts players already in the world without their login side effects.
      host.events.on("player:reattach", ({ player }) => {
        player.state.set("reattaches", Number(player.state.get("reattaches") ?? 0) + 1);
      });
      // Authored obj 1 (cache/obj.json) beside the spawn; item id 0 is not a valid stack.
      host.groundItems.registerStatic({ itemId: 1, quantity: 25, tile: { x: 3220, y: 3218, level: 0 }, respawnTicks: 50 });
      registry.onButton(SIGN, SIGN_INPUT, ({ player, text }) => {
        player.state.set("destination", text ?? "");
        host.interfaces.closeModal(player);
      });
      registry.registerCustomIntent(WAVE, ({ player, fields }) => {
        const total = Number(player.state.get("waves") ?? 0) + Math.max(0, fields.times);
        player.state.set("waves", total);
        host.messages.game(player, `You wave. That makes ${total}.`);
        host.sound.play(player, WAVE_SOUND);
        host.animation.playerSpot(player, WAVE_SPOT);
        host.client.send(player, WAVED, { total });
      });
      registry.registerCustomIntent(RUN_START, ({ player }) => {
        host.client.send(player, RUN_SEED, { seed: host.sessions.open(player, "runner") });
      });
      registry.registerCustomIntent(RUN_END, ({ player, fields }) => {
        const run = host.sessions.close(player, fields.log, fields.score);
        if ("refused" in run) {
          host.messages.game(player, `Run refused: ${run.refused}.`);
          return;
        }
        const coins = Number(player.state.get("coins") ?? 0) + Math.floor(run.score / 100);
        player.state.set("coins", coins);
        host.messages.game(player, `You ran ${run.frames} frames for ${run.score} points.`);
      });
    },
  });
}

export const customWidgets = (): WidgetSchemaGroup[] => [
  {
    groupId: SIGN,
    nodes: [
      { kind: "layer", id: 0, w: 200, h: 60 },
      { kind: "text", id: 1, parent: 0, w: 200, h: 20, font: 8101, color: 0xffffff, text: "Where to?" },
      { kind: "input", id: SIGN_INPUT, parent: 0, y: 24, w: 200, h: 20, font: 8101, color: 0xffff00, placeholder: "Type a place", maxLength: 30 },
    ],
  },
];
export const customIntents = () => [WAVE, RUN_START, RUN_END];
export const customMessages = () => [WAVED, RUN_SEED];
/** No gameframe: no toplevel roots and no chatbox input line (kit-server sends it on entry). */
export const clientLayout = () => ({ roots: [], chatInput: { group: -1, child: -1 } });
