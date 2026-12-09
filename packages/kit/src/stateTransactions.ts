import type { Player, PlayerStore } from './player';
import type { Json } from './wire';
import type { LocationCommit, LocationStateValue, StoredStateEdit } from './host';
import { deepEqual } from './runtime';
import { jsonCopy, undoAll } from './transaction';

const copy = (value: Json | undefined): Json | undefined =>
  value === undefined ? undefined : jsonCopy(value, 'State transaction requires JSON values');

export interface StateEdits {
  expected: Record<string, Json | undefined>;
  writes: Record<string, Json | undefined>;
}

/** Encode a captured draft for a native atomic stored-state commit.
 * Read-only dependencies are retained. Absence/deletion survive JSON encoding;
 * every write must have a captured precondition, rather than guessing its value. */
export function encodeStateEdits(edits: StateEdits): StoredStateEdit[] {
  for (const key of Object.keys(edits.writes)) {
    if (!Object.prototype.hasOwnProperty.call(edits.expected, key))
      throw new Error(`Missing state precondition: ${key}`);
  }
  const encode = (value: Json | undefined): LocationStateValue =>
    value === undefined ? {kind: "missing"} : {kind: "value", value: copy(value)!};
  return Object.entries(edits.expected).map(([key, expected]) => ({
    key, expected: encode(expected),
    ...(Object.prototype.hasOwnProperty.call(edits.writes, key) ? {next: encode(edits.writes[key])} : {}),
  }));
}

/** World/location adapter over the same explicit-absence encoding. */
export function locationStateEdits(edits: StateEdits): NonNullable<LocationCommit["state"]> {return encodeStateEdits(edits);}

/** Read-through JSON draft. Planning never writes the underlying store. Reads
 * are captured once and returned as detached values; finish snapshots the current
 * writes and all read dependencies for a later verified commit. */
export function draftState(source: Pick<PlayerStore, "get">) {
  const expected = new Map<string, Json | undefined>();
  const writes = new Map<string, Json | undefined>();
  const read = (key: string) => {
    if (!expected.has(key)) expected.set(key, copy(source.get(key)));
    return writes.has(key) ? writes.get(key) : expected.get(key);
  };
  const store: PlayerStore = {
    get: key => copy(read(key)),
    has: key => read(key) !== undefined,
    set(key, value) { read(key); writes.set(key, copy(value)); },
    delete(key) { const existed = read(key) !== undefined; writes.set(key, undefined); return existed; },
  };
  const snapshot = (values: Map<string, Json | undefined>) =>
    Object.fromEntries([...values].map(([key, value]) => [key, copy(value)]));
  return { store, finish: (): StateEdits => ({ expected: snapshot(expected), writes: snapshot(writes) }) };
}

/** Frozen JSON-store writes for composition with a synchronous transaction.
 * Call rollback if commit or another participant fails. Only attempted keys are
 * restored, so rejecting a stale plan does not overwrite newer state. An explicit
 * expected snapshot binds a previously computed draft to its source state.
 * An explicit undefined value deletes a key with the same verification and rollback.
 */
export function prepareState(store: Pick<PlayerStore, "get" | "set" | "delete">, writes: Readonly<Record<string, Json | undefined>>, expected?: Readonly<Record<string, Json | undefined>>) {
  const entries = Object.entries(writes).map(([key, value]) => ({
    key, before: copy(expected && Object.prototype.hasOwnProperty.call(expected, key) ? expected[key] : store.get(key)), after: copy(value),
  }));
  const conditions = Object.entries(expected ?? {}).map(([key, value]) => ({ key, value: copy(value) }));
  const attempted: typeof entries = [];
  function write(key: string, value: Json | undefined) {
    if (value === undefined) store.delete(key);
    else store.set(key, copy(value)!);
    if (!deepEqual(store.get(key), value)) throw new Error(`State write rejected: ${key}`);
  }
  return {
    commit() {
      if (conditions.some(condition => !deepEqual(store.get(condition.key), condition.value))
          || entries.some(entry => !deepEqual(store.get(entry.key), entry.before)))
        throw new Error('Stale stored state');
      for (const entry of entries) {
        attempted.push(entry);
        write(entry.key, entry.after);
      }
    },
    rollback() {
      const failures = undoAll([...attempted].reverse().map(entry => () => write(entry.key, entry.before)));
      if (failures.length) throw new Error(`State restoration failed: ${failures.map(String).join('; ')}`);
      attempted.length = 0;
    },
  };
}

/** Player adapter over the shared JSON-store transaction. */
export function preparePlayerState(player: Player, writes: Readonly<Record<string, Json>>) {
  return prepareState(player.state, writes);
}

/** Commit prepared stores as one synchronous unit. Try every compensation even
 * when a participant's rollback rejects, then surface that failure to the caller. */
export function commitStates(plans: readonly ReturnType<typeof prepareState>[]): boolean {
  const attempted: typeof plans[number][] = [];
  try {
    for (const plan of plans) { attempted.push(plan); plan.commit(); }
    return true;
  } catch {
    const failures = undoAll(attempted.reverse().map(plan => () => plan.rollback()));
    if (failures.length) throw new Error(`State rollback failed: ${failures.map(String).join('; ')}`);
    return false;
  }
}

/** Verified replacement of a JSON snapshot owned by a host adapter (e.g. a bank).
 * Preparation is read-only. Compose commit/rollback with the enclosing reward.
 */
export function prepareSnapshotChange<T>(read: () => T, write: (value: T) => void, next: T, expected: T = read()) {
  const frozen = (value: T): T => jsonCopy(value, 'Snapshot transaction requires JSON values');
  const before = frozen(expected), after = frozen(next); let attempted = false;
  return {
    commit() {
      if (!deepEqual(read(), before)) throw new Error('Stale snapshot transaction');
      attempted = true; write(frozen(after));
      if (!deepEqual(read(), after)) throw new Error('Snapshot write rejected');
    },
    rollback() {
      if (!attempted) return;
      write(frozen(before));
      if (!deepEqual(read(), before)) throw new Error('Snapshot restoration rejected');
      attempted = false;
    },
  };
}
