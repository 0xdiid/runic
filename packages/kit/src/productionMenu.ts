/** Renderer-independent production choices. IDs refer to recipes, never button positions. */
export interface ProductionChoice {
  id: string;
  label: string;
  /** Zero makes a choice unavailable; omitted means one unit. */
  max?: number;
}
export interface ProductionMenuPolicy {
  /** Server-side batch cap, independent of any renderer's visible quantity range. */
  max?: number;
  /** Largest request accepted from the renderer before clamping to available units. */
  maxRequest?: number;
}
export interface ProductionSelection { id: string; quantity: number }
export interface ProductionMenu {
  readonly choices: readonly Readonly<Required<ProductionChoice>>[];
  readonly max: number;
  readonly status: 'open' | 'selected' | 'closed';
  /** Optionally narrow availability from live server state. Invalid picks do not consume the menu. */
  select(id: string, quantity: number, available?: number): ProductionSelection | undefined;
  /** True only for the first close of an unselected menu. */
  close(): boolean;
}

/** Freeze offered quantities and accept at most one valid selection. Requirements
 * and materials must still be checked by production when each unit executes. */
export function createProductionMenu(choices: readonly ProductionChoice[], policy: ProductionMenuPolicy = {}): ProductionMenu {
  const valid = (n: number) => Number.isSafeInteger(n) && n >= 0;
  const limit = policy.max ?? Number.MAX_SAFE_INTEGER;
  const maxRequest = policy.maxRequest ?? Number.MAX_SAFE_INTEGER;
  if (!valid(limit) || !valid(maxRequest) || maxRequest < 1) throw new Error('Invalid production menu limits');
  const ids = new Set<string>();
  const offered = choices.flatMap(choice => {
    if (typeof choice.id !== 'string' || !choice.id || ids.has(choice.id)
      || typeof choice.label !== 'string' || !choice.label || !valid(choice.max ?? 1)) throw new Error('Invalid production choice');
    ids.add(choice.id);
    const max = Math.min(choice.max ?? 1, limit);
    return max === 0 ? [] : [Object.freeze({ id: choice.id, label: choice.label, max })];
  });
  const byId = new Map(offered.map(choice => [choice.id, choice]));
  let status: ProductionMenu['status'] = 'open';
  return {
    choices: Object.freeze(offered),
    max: offered.reduce((max, choice) => Math.max(max, choice.max), 0),
    get status() { return status; },
    select(id, quantity, available) {
      if (status !== 'open' || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > maxRequest) return;
      const choice = byId.get(id);
      if (!choice || (available !== undefined && (!valid(available) || available < 1))) return;
      const count = Math.min(quantity, choice.max, available ?? choice.max);
      status = 'selected';
      return { id: choice.id, quantity: count };
    },
    close() {
      if (status !== 'open') return false;
      status = 'closed';
      return true;
    },
  };
}
