/**
 * Per-actor emissive glow registry (docs/VFX-AUTHORING.md "Actor glow"). A game module says "this player glows in this
 * colour"; the player draw reads it per slot and feeds the shader's u_fxActor / u_fxActorB. Pure (no GL, no DOM, no
 * picogl): entries are mutated in place and the draw reads into a caller-owned Float32Array, so nothing allocates per
 * frame. Keyed by SERVER id (stable across ECS index reuse). The "npc" kind is reserved: npc draws do not read it yet.
 */
export type ActorKind = "player" | "npc";

const NPC_KEY_BASE = 2 ** 24;

type Entry = { rgb: number; amount: number; period: number; phase: number };

const entries = new Map<number, Entry>();
let muted = false;

function keyOf(kind: ActorKind, serverId: number): number {
    return kind === "npc" ? NPC_KEY_BASE + (serverId | 0) : serverId | 0;
}

/** A stable 0..1 phase per actor, so two glowing actors do not breathe in lockstep. */
export function actorGlowPhase(serverId: number): number {
    const p = ((serverId | 0) * 0.6180339887) % 1;
    return p < 0 ? p + 1 : p;
}

/**
 * Starts, updates or (rgb undefined, or amount <= 0) ends an actor's glow. `rgb` is 0xRRGGBB, `amount` 0..1 scales the
 * emissive lerp, `periodSeconds` is the breathing cycle (it should divide 3600, see FX_PERIODS in fx-material.glsl).
 */
export function setActorGlow(kind: ActorKind, serverId: number, rgb: number | undefined, amount = 1, periodSeconds = 3): void {
    const key = keyOf(kind, serverId);
    if (muted || rgb === undefined || !(amount > 0)) {
        entries.delete(key);
        return;
    }
    const a = Math.min(1, amount);
    const e = entries.get(key);
    if (e) {
        e.rgb = rgb;
        e.amount = a;
        e.period = periodSeconds;
    } else {
        entries.set(key, { rgb, amount: a, period: periodSeconds, phase: actorGlowPhase(serverId) });
    }
}

export function clearActorGlows(): void {
    entries.clear();
}

/** Harness hook: while muted every set is dropped (and current entries cleared), so a capture is glow-free. */
export function muteActorGlows(on: boolean): void {
    muted = on;
    if (on) entries.clear();
}

export function actorGlowCount(): number {
    return entries.size;
}

/**
 * Writes the actor's glow as two vec4s into out[0..7]: (r, g, b, amount) 0..1 and (period, phase, 0, 0). Writes zeros and
 * returns false when it has none. The caller checks actorGlowCount() first so an empty registry costs one comparison.
 */
export function readActorGlow(kind: ActorKind, serverId: number, out: Float32Array): boolean {
    const e = entries.get(keyOf(kind, serverId));
    if (!e) {
        out.fill(0);
        return false;
    }
    out[0] = ((e.rgb >> 16) & 255) / 255;
    out[1] = ((e.rgb >> 8) & 255) / 255;
    out[2] = (e.rgb & 255) / 255;
    out[3] = e.amount;
    out[4] = e.period;
    out[5] = e.phase;
    out[6] = 0;
    out[7] = 0;
    return true;
}
