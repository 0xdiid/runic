// The commit protocol kit helpers share: a participant is prepared read-only, commits with
// read-back verification, and is compensated in reverse order of what was attempted.
import { deepEqual } from "./runtime";

/** A prepared synchronous participant, e.g. a shared resource's respawn timer.
 * Commit must verify writes; rollback compensates even a partially failed commit.
 * Presentation belongs in afterCommit. Content generally uses higher-level declarations.
 */
export interface ProductionTransaction {
  /** Read-only preconditions after inventory writes, before auxiliary state/XP writes. */
  validate?(): void;
  commit(): void;
  rollback(): void;
  afterCommit?(): void;
}

/** Runs every step even when an earlier one throws, and returns what they threw. */
export function undoAll(steps: Iterable<() => void>): unknown[] {
  const failures: unknown[] = [];
  for (const step of steps) {
    try {
      step();
    } catch (error) {
      failures.push(error);
    }
  }
  return failures;
}

/** Compose prepared reward participants. Every attempted commit is compensated
 * in reverse order, even when an earlier compensation throws. Presentation runs
 * only after the enclosing production unit commits. */
export function composeProductionTransactions(
  ...participants: (ProductionTransaction | undefined)[]
): ProductionTransaction {
  const plans = participants.filter(
    (plan): plan is ProductionTransaction => !!plan,
  );
  const attempted: ProductionTransaction[] = [];
  const finish = (work: (() => void)[]) => {
    const failures = undoAll(work);
    if (failures.length)
      throw new Error(
        `Production participant failures: ${failures.map(String).join("; ")}`,
      );
  };
  return {
    validate() {
      for (const plan of plans) plan.validate?.();
    },
    commit() {
      for (const plan of plans) {
        attempted.push(plan);
        plan.commit();
      }
    },
    rollback() {
      const undo = attempted.splice(0).reverse();
      finish(undo.map((plan) => () => plan.rollback()));
    },
    afterCommit() {
      finish(plans.map((plan) => () => plan.afterCommit?.()));
    },
  };
}

/** A detached JSON copy that must equal its source; throws `message` otherwise. */
export function jsonCopy<T>(value: T, message: string): T {
  const result = JSON.parse(JSON.stringify(value)) as T;
  if (!deepEqual(value, result)) throw new Error(message);
  return result;
}

/** A host call can throw after it applied (a lost reply), so its caller reads the outcome back
 * instead of trusting the call. The call's result, or undefined when it threw. */
export function lostReply<T>(call: () => T): T | undefined {
  try {
    return call();
  } catch {
    return undefined;
  }
}
