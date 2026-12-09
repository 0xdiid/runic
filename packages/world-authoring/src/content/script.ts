// Small pure helpers shared by the content rules (check.ts), the simulator (sim.ts) and the completion search
// (search.ts): a body as a script and a step's effects. No imports beyond the types, so the editor and the service
// can take the simulator without the rules.

import type { Body, Script, Step, Effect } from "./types.ts";

/** A body as a script: Step[] is the node "start"; a conversation reference is not a script (null). */
export function scriptOf(body: Body): Script | null {
    if (Array.isArray(body)) return { start: "start", nodes: { start: body } };
    if ("dialogue" in body) return null;
    return body;
}

/** Effects represented by either a raw batch or one declared recipe unit.
 * Shared by reference validation, usage analysis and completion search. */
export function stepEffects(step: Step): Effect[] {
    if ("do" in step) return step.do;
    if (!("produce" in step)) return [];
    const recipe = step.produce;
    return [
        ...(recipe.exchange.take ?? []).map(item => ({ take: item.item, qty: item.quantity })),
        ...(recipe.exchange.give ?? []).map(item => ({ give: item.item, qty: item.quantity })),
        ...(recipe.xp ?? []).map(xp => ({ xp: xp.skill, amount: xp.amount })),
        ...(recipe.effects ?? []),
    ];
}
