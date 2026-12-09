// Scripts are generators that yield suspend conditions as data. The engine stores the
// condition and resumes the script through SandboxEntry.resume; nothing is polled in JS except
// `until` predicates, which cross as function handles.

import type { LockState, PromptKind } from "./constants";
import type { Json } from "./wire";

export type Suspend =
  | { readonly kind: "wait"; readonly ticks: number }
  | { readonly kind: "until"; readonly predicate: () => boolean }
  | { readonly kind: "prompt"; readonly prompt: PromptKind };

/** A coroutine on a player's queue. `yield wait(n)` suspends n ticks; a prompt's reply is the yield's value. */
export type Script = Generator<Suspend, void, Json>;

/** The queue entry running a script (QueueTask upstream). */
export interface ScriptTask {
  /** The last prompt reply delivered to this task, or null before one arrives. */
  readonly promptValue: Json;
  /** Stop the task now; its `onTerminate` runs. */
  terminate(): void;
  /** Runs when the task is cancelled or replaced (QueueTask.terminateAction). */
  onTerminate: (() => void) | null;
}
export type ScriptFn = (task: ScriptTask) => Script;

export interface ScriptOptions {
  lock?: LockState;
  /** Reset the camera on completion, failure or cancellation (default false). */
  resetCamera?: boolean;
  /** Cancel before logout eligibility is checked when the connection drops.
   * Without this opt-in, locked tasks retain the existing orphan behavior. */
  cancelOnDisconnect?: boolean;
  onCleanup?: () => void;
}

/** Suspend for `ticks` game ticks (OSRS `p_delay`). */
export function wait(ticks: number): Suspend {
  if (!(ticks >= 1)) throw new Error("wait() needs at least one tick");
  return { kind: "wait", ticks: Math.trunc(ticks) };
}

/** Suspend until the predicate holds. The engine polls it once per tick; keep it cheap. */
export function until(predicate: () => boolean): Suspend {
  return { kind: "until", predicate };
}

/** Show nothing, wait for the reply to the prompt the script just opened; the reply is the yield value. */
export function prompt(kind: PromptKind = "count"): Suspend {
  return { kind: "prompt", prompt: kind };
}

/** `const n = yield* askCount()` reads a count reply as a number. */
export function* askCount(): Generator<Suspend, number, Json> {
  const value = yield prompt("count");
  return typeof value === "number" ? value : Number(value);
}

/** `TaskConditions` kept for content written against the queue API. */
export const TaskConditions = {
  wait,
  waitUntil: until,
  waitReturnValue: (_task: ScriptTask, kind: PromptKind = "count"): Suspend =>
    prompt(kind),
} as const;

export function isScript(value: unknown): value is Script {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Script).next === "function" &&
    typeof (value as Script)[Symbol.iterator] === "function"
  );
}
