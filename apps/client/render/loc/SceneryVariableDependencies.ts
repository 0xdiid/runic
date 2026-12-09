/** Dependencies of the base scenery IDs, including currently hidden variants. */
export class SceneryVariableDependencies {
    private readonly byIds = new WeakMap<Int32Array, Set<number>>();

    affects(
        levels: readonly Int32Array[] | undefined,
        changed: ReadonlySet<number>,
        load: (id: number) => { transforms?: number[]; transformVarbit: number; transformVarp: number },
        varbitBase: (id: number) => number | undefined,
    ): boolean {
        for (const ids of levels ?? []) {
            let dependencies = this.byIds.get(ids);
            if (!dependencies) {
                dependencies = new Set<number>();
                for (const id of new Set(ids)) {
                    const type = load(id);
                    if (!type.transforms) continue;
                    const base = type.transformVarbit !== -1
                        ? varbitBase(type.transformVarbit)
                        : type.transformVarp;
                    if (base !== undefined && base >= 0) dependencies.add(base);
                }
                this.byIds.set(ids, dependencies);
            }
            for (const id of changed) if (dependencies.has(id)) return true;
        }
        return false;
    }
}
