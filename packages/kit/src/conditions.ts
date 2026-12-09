/** Pure gameplay conditions shared by code-authored and data-authored content.
 * Facts adapt storage and identity; they do not decide comparison semantics.
 * Identifiers may be strings, numeric cache IDs, or game definition objects.
 */
export type Condition<Skill = string, Item = string, Quest = string, Stage = string, Variable = string> =
  | { skill: Skill; level: number; base?: boolean }
  | { has: Item; qty?: number; worn?: boolean }
  | { quest: Quest; started?: boolean; done?: boolean; at?: Stage; from?: Stage; before?: Stage }
  | { flag: Variable; is?: boolean }
  | { var: Variable; min?: number; max?: number; eq?: number }
  | { questPoints: number }
  | { all: readonly Condition<Skill, Item, Quest, Stage, Variable>[] }
  | { any: readonly Condition<Skill, Item, Quest, Stage, Variable>[] }
  | { not: Condition<Skill, Item, Quest, Stage, Variable> };

export interface QuestProgress<Stage> {
  started: boolean;
  done: boolean;
  /** Current stage relative to the requested stage; undefined means unknown stage. */
  compare(stage: Stage): number | undefined;
}

export interface ConditionFacts<Skill, Item, Quest, Stage, Variable> {
  level(skill: Skill, base: boolean): number;
  /** Inventory and equipped items are separate sources. */
  count(item: Item, worn: boolean): number;
  quest(quest: Quest): QuestProgress<Stage> | undefined;
  variable(variable: Variable): number;
  questPoints(): number;
}

/** An empty all passes; an empty any fails. Missing quests/stages fail closed. */
export function meetsCondition<S, I, Q, T, V>(
  facts: ConditionFacts<S, I, Q, T, V>,
  condition: Condition<S, I, Q, T, V>,
): boolean {
  if ('all' in condition) return condition.all.every(c => meetsCondition(facts, c));
  if ('any' in condition) return condition.any.some(c => meetsCondition(facts, c));
  if ('not' in condition) return !meetsCondition(facts, condition.not);
  if ('skill' in condition) return Number.isFinite(condition.level) && facts.level(condition.skill, condition.base ?? false) >= condition.level;
  if ('has' in condition) {
    const quantity = condition.qty ?? 1;
    return Number.isSafeInteger(quantity) && quantity > 0 && facts.count(condition.has, condition.worn ?? false) >= quantity;
  }
  if ('quest' in condition) {
    const progress = facts.quest(condition.quest);
    if (!progress) return false;
    if (condition.done !== undefined) return progress.done === condition.done;
    if (condition.at !== undefined) return progress.compare(condition.at) === 0;
    if (condition.from !== undefined) {
      const comparison = progress.compare(condition.from);
      return comparison !== undefined && comparison >= 0;
    }
    if (condition.before !== undefined) {
      const comparison = progress.compare(condition.before);
      return comparison !== undefined && comparison < 0;
    }
    return progress.started === (condition.started ?? true);
  }
  if ('flag' in condition) return (facts.variable(condition.flag) !== 0) === (condition.is ?? true);
  if ('var' in condition) {
    const value = facts.variable(condition.var);
    return (condition.min === undefined || value >= condition.min)
      && (condition.max === undefined || value <= condition.max)
      && (condition.eq === undefined || value === condition.eq);
  }
  return facts.questPoints() >= condition.questPoints;
}
