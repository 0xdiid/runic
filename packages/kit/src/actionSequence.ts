import type { ActionContext, ActionResult, Host, Json, LockState, Player } from './index';
import { boundedKey } from './jsonSnapshot';

export type SequenceEnd = 'complete' | 'failed' | 'cancelled' | 'abandoned' | 'replaced' | 'disposed';
export type SequenceNext<T> = {
  step: string; delay: number; data: T;
  /** Resolve an already-earned consequence now if queueing fails. Must be terminal. */
  onScheduleFailure?: string;
};
export type SequenceOutcome<T> = { result: ActionResult; next?: SequenceNext<T> };
export type ActionSequenceDefinition<T extends Json> = {
  kind: string;
  lock: LockState;
  cooldown?: number;
  steps: Record<string, (ctx: ActionContext, data: T) => SequenceOutcome<T>>;
  /** Cosmetic cleanup, called only after this sequence releases its own lock. */
  cleanup?(player: Player, host: Host, reason: SequenceEnd): void;
};
type Session<T> = {
  player: Player; host: Host; token: number; sequence: number; step: string; data: T;
  due: number; actionId?: string; executing: boolean; closing?: SequenceEnd; cleaned: boolean;
};

/** Mount-scoped, single-use phases with native lock and exact queued-action ownership.
 * A checkpoint/reload requires a separate durable workflow; this adapter never
 * reconstructs local phase data from an untrusted or stale queued payload. */
export function actionSequence<T extends Json>(def: ActionSequenceDefinition<T>) {
  if (!boundedKey(def.kind) || def.lock === 'none' || !Number.isSafeInteger(def.cooldown ?? 0) || (def.cooldown ?? 0) < 0)
    throw new Error('Invalid action sequence declaration');
  const sessions = new Map<number, Session<T>>();
  let disposed = false;
  const hasStep = (step: string) => Object.prototype.hasOwnProperty.call(def.steps, step) && typeof def.steps[step] === 'function';
  const report = (s: { host: Host }, error: unknown) => {
    try { s.host.log.error(`Sequence ${def.kind}: ${String(error)}`); } catch { /* Logging cannot prevent lock cleanup. */ }
  };
  const recover = (player: Player, host: Host) => {
    if (disposed || sessions.has(player.id)) return;
    try {
      const token = player.locks.owned(def.kind);
      if (token === undefined) return;
      // Name/token are native checkpoint state, never account-persisted data.
      // Cancel while ownership is still provable; a failed transport retries later.
      host.actions.cancelSequence(player, def.kind, token);
      if (player.locks.release(token)) def.cleanup?.(player, host, 'abandoned');
    } catch (error) { report({ host }, error); }
  };
  const close = (s: Session<T>, reason: SequenceEnd) => {
    s.closing ??= reason;
    let retry = false;
    if (s.actionId !== undefined) {
      try { s.host.actions.cancel(s.player, s.actionId); s.actionId = undefined; }
      catch (error) { retry = true; report(s, error); }
    }
    try {
      const released = s.player.locks.release(s.token);
      if (released && !s.cleaned) {
        s.cleaned = true;
        try { def.cleanup?.(s.player, s.host, s.closing); } catch (error) { report(s, error); }
      }
    } catch (error) { retry = true; report(s, error); }
    // Failed transport cleanup stays inert and retries on sweep, never replays a step.
    if (!retry && sessions.get(s.player.id) === s) sessions.delete(s.player.id);
  };
  const perform = (s: Session<T>, tick: number, terminal = false): ActionResult => {
    s.executing = true;
    let outcome: SequenceOutcome<T>;
    try {
      outcome = def.steps[s.step]({ player: s.player, services: s.host, tick, data: s.data }, s.data);
      if (!outcome || typeof outcome.result?.ok !== 'boolean') throw new Error('Invalid sequence outcome');
    } catch (error) {
      s.executing = false; report(s, error); close(s, 'failed'); return { ok: false };
    }
    s.executing = false;
    // Game callbacks may cancel/dispose the sequence or transfer its lock (e.g. death).
    if (s.closing || disposed || sessions.get(s.player.id) !== s) return outcome.result;
    if (!outcome.result.ok || !outcome.next) { close(s, outcome.result.ok ? 'complete' : 'failed'); return outcome.result; }
    if (terminal) {
      report(s, new Error('Sequence scheduling fallback must be terminal'));
      close(s, 'failed'); return outcome.result;
    }
    const next = outcome.next;
    try {
      if (!s.player.locks.owns(s.token)) { close(s, 'replaced'); return outcome.result; }
      if (!hasStep(next.step) || !Number.isSafeInteger(next.delay) || next.delay < 1 ||
          !Number.isSafeInteger(tick + next.delay) || !Number.isSafeInteger(s.sequence + 1)) throw new Error('Invalid sequence continuation');
      s.step = next.step; s.data = JSON.parse(JSON.stringify(next.data)); s.sequence++;
      const receipt = s.host.actions.schedule(s.player.id, { kind: def.kind,
        data: { token: s.token, sequence: s.sequence }, delayTicks: next.delay,
        cooldownTicks: def.cooldown ?? 0, groups: [def.kind] }, tick);
      if (!receipt?.ok) throw new Error(`Sequence schedule rejected: ${receipt?.reason ?? 'missing receipt'}`);
      // Keep any returned handle even if the rest of a malformed receipt is rejected.
      s.actionId = receipt.actionId;
      if (typeof s.actionId !== 'string' || !/^[1-9][0-9]*$/.test(s.actionId) ||
          !Number.isSafeInteger(receipt.executeTick) || receipt.executeTick < tick + next.delay)
        throw new Error('Invalid action receipt');
      s.due = receipt.executeTick;
    } catch (error) {
      report(s, error);
      if (next.onScheduleFailure && hasStep(next.onScheduleFailure) && s.player.locks.owns(s.token)) {
        try { s.data = JSON.parse(JSON.stringify(next.data)); }
        catch (snapshotError) { report(s, snapshotError); close(s, 'failed'); return outcome.result; }
        s.step = next.onScheduleFailure;
        const fallback = perform(s, tick, true);
        return { ...outcome.result, effects: [...(outcome.result.effects ?? []), ...(fallback.effects ?? [])] };
      }
      close(s, 'failed');
    }
    // A committed game outcome is retained even when no continuation can be queued.
    return outcome.result;
  };
  return {
    start(ctx: Pick<ActionContext, 'player' | 'services' | 'tick'>, step: string, data: T): ActionResult {
      const { player, services: host, tick } = ctx;
      if (disposed || sessions.has(player.id) || !hasStep(step) || !Number.isSafeInteger(tick)) return { ok: false };
      const snapshot = JSON.parse(JSON.stringify(data)) as T;
      recover(player, host);
      const token = player.locks.acquire(def.lock, def.kind);
      if (token === undefined) return { ok: false };
      const session: Session<T> = { player, host, token, sequence: 0, step, data: snapshot, due: tick, executing: false, cleaned: false };
      sessions.set(player.id, session);
      return perform(session, tick);
    },
    recover,
    run(ctx: ActionContext): ActionResult {
      recover(ctx.player, ctx.services);
      const s = sessions.get(ctx.player.id), data = ctx.data as { token?: number; sequence?: number } | null;
      if (disposed || !s || s.player !== ctx.player || s.executing || s.closing || !s.actionId ||
          !data || data.token !== s.token || data.sequence !== s.sequence ||
          !Number.isSafeInteger(ctx.tick) || ctx.tick < s.due) return { ok: false };
      if (!s.player.locks.owns(s.token)) { close(s, 'replaced'); return { ok: false }; }
      // Consume before game code, including exceptions and reentrant delivery.
      s.actionId = undefined;
      return perform(s, ctx.tick);
    },
    cancel(player: Player) { const s = sessions.get(player.id); if (s?.player === player) close(s, 'cancelled'); },
    /** Called after native logout removed this player's queue/lock, avoiding stale host calls. */
    forget(playerId: number) { sessions.delete(playerId); },
    sweep() {
      for (const s of [...sessions.values()]) {
        if (s.executing) continue;
        if (s.closing) { close(s, s.closing); continue; }
        try {
          if (!s.player.locks.owns(s.token)) close(s, 'replaced');
          else if (s.actionId && !s.host.actions.pending(s.player, s.actionId)) close(s, 'abandoned');
        } catch (error) { report(s, error); }
      }
    },
    dispose() { disposed = true; for (const s of [...sessions.values()]) close(s, 'disposed'); },
  };
}
