import type { Player, Script } from "@runic/kit";

export { wait, until, isScript } from "@runic/kit";

/**
 * Run a script on the player's task queue. Standard priority pauses while a modal is open,
 * weak scripts stop on player input, strong scripts stop weak ones (RSMod queue semantics).
 */
export function runScript(
  player: Player,
  script: Script,
  priority: "weak" | "standard" | "strong" = "standard",
): void {
  player.queue.run(script, priority);
}
