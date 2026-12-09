// The serializable boundary. Every host call takes and returns Json; views, callbacks and
// scripts cross as tagged handles that the kit runtime converts on both sides.

/** Bumped when a host method changes. kit-content checks the pack manifest's `hostApi` against it. */
export const HOST_API_VERSION = 4;

export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json | undefined };

/** A suspended generator owned by the sandbox: `{ $script: id }` on the wire. */
export interface ScriptHandle {
    readonly $script: number;
}

/**
 * What an engine provides: `host.call(method, ...jsonArgs)` through `kit-content`'s dispatch table.
 * A thrown error crosses back as `{ err }` and is rethrown in the sandbox.
 */
export interface HostTransport {
    call(method: string, args: readonly Json[]): Json;
    /** Preflight before marshalling handles or consulting shared-read caches. */
    authorize?(method: string): boolean;
    /** Execute a synchronous callback under the native fact-read capability. */
    readPolicy?(fn: () => Json): Json;
}

/**
 * What the sandbox exposes to the engine. The engine calls these; nothing else enters the sandbox.
 * Every argument and result is Json.
 */
export interface SandboxEntry {
    /** Run a registered handler; a returned generator comes back as a ScriptHandle. */
    invoke(binding: number, event: Json): Json;
    /** Resume a script; `input` is the value of the pending `yield`. Returns the next Suspend or `{ done }`. */
    resume(script: number, input: Json): Json;
    /** Forget a cancelled or finished script. */
    dropScript(script: number): void;
    /** Call a function handle, e.g. a dialog `onSelect`, a scheduler task or a provider method. */
    callback(fn: number, args: readonly Json[]): Json;
    /** Evaluate an `until` predicate. Hot: polled every tick while a script waits on it. */
    poll(fn: number): boolean;
    /** Release a function handle the host no longer holds. */
    dropFn(fn: number): void;
    /** The handle tables, for the engine's state root: the counters, the live fn count and the live script ids. */
    digest?(): Json;
    /** Continues the handle counters past `[nextFn, nextScript]` (a new content epoch). */
    continueCounters?(nextFn: number, nextScript: number): void;
}
