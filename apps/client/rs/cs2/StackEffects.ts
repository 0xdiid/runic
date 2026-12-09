/**
 * CS2 stack effects measured from the VM's own handlers: each handler runs against a mock
 * context under several stack contents, operands and world states, and the int and string
 * stack reads and writes give (pops, pushes). A handler that disagrees with itself across
 * runs (variable argument lists, state-dependent pushes) or never runs cleanly is left out.
 * Ops the VM runs inline (locals, longs, switch, return, invoke) and ops whose effect follows
 * their operand (join_string, the array ops) are left to the assembler.
 * `kit-cache`'s assembler checks scripts against the table (`engine/kit-cache-build/src/cs2_stack.json`).
 */
import { Cs2Vm, DEFAULT_CLIENT_REVISION } from "./Cs2Vm";
import { createHandlerMap } from "./handlers";

/** [int pops, int pushes, string pops, string pushes] */
export type StackEffect = [number, number, number, number];

const BASE = 64;

/** Source patterns per `StackEffect` slot. */
const SOURCE_ACCESS = [
    /--ctx\.intStackSize|ctx\.intStackSize(--| -=)|popInt\(/,
    /pushInt\(|ctx\.intStackSize(\+\+| \+=)/,
    /--ctx\.stringStackSize|ctx\.stringStackSize(--| -=)|popString\(/,
    /pushString\(|ctx\.stringStackSize(\+\+| \+=)/,
];

/** Run inline by `Cs2Vm`, or shaped by the operand. */
const ASSEMBLER_OPS = new Set([21, 33, 34, 35, 36, 37, 40, 44, 45, 46, 60, 61, 62, 66, 67, 68, 69, 70, 71, 72, 73]);

/** A value that is every shape at once: callable, indexable, iterable, 0 and "". */
function chameleon(): any {
    const target = function () {};
    const proxy: any = new Proxy(target, {
        get(_, key) {
            if (key === Symbol.toPrimitive) return (hint: string) => (hint === "string" ? "" : 0);
            if (key === Symbol.iterator) return function* () {};
            if (key === "then") return undefined;
            if (key === "length" || key === "size") return 0;
            return proxy;
        },
        apply: () => proxy,
        construct: () => proxy,
        has: () => false,
    });
    return proxy;
}

function run(
    handler: (...a: any[]) => any,
    intFill: number,
    stringFill: string,
    intOp: number,
    world: "full" | "empty",
): StackEffect | undefined {
    // The VM's own context (its event setters, argument parsing) over watched stacks, with
    // every external either a chameleon or missing.
    const external: any = new Proxy(
        { clientRevision: DEFAULT_CLIENT_REVISION },
        { get: (t: any, key) => (key in t ? t[key] : world === "full" ? chameleon() : undefined) },
    );
    const vm: any = new Cs2Vm(external);
    const ints = new Int32Array(BASE * 4).fill(intFill);
    const strings: any[] = new Array(BASE * 4).fill(stringFill);
    const low = { int: BASE, string: BASE };
    const watch = (arr: any, kind: "int" | "string") =>
        new Proxy(arr, {
            get(t, key) {
                if (typeof key === "string" && /^\d+$/.test(key)) low[kind] = Math.min(low[kind], Number(key));
                const v = Reflect.get(t, key);
                return typeof v === "function" ? v.bind(t) : v;
            },
            set(t, key, v) {
                if (typeof key === "string" && /^\d+$/.test(key)) low[kind] = Math.min(low[kind], Number(key));
                return Reflect.set(t, key, v);
            },
        });
    const size = { int: BASE, string: BASE };
    vm.intStack = watch(ints, "int");
    vm.stringStack = watch(strings, "string");
    for (const kind of ["int", "string"] as const) {
        Object.defineProperty(vm, `${kind}StackSize`, {
            get: () => size[kind],
            set: (v: number) => {
                size[kind] = v;
                low[kind] = Math.min(low[kind], v);
            },
        });
    }
    const ctx = vm.createHandlerContext();
    const quiet = ["log", "warn", "error", "debug", "info"] as const;
    const saved = quiet.map((k) => console[k]);
    for (const k of quiet) console[k] = () => {};
    try {
        handler(ctx, intOp, stringFill);
    } catch {
        return undefined;
    } finally {
        quiet.forEach((k, i) => (console[k] = saved[i]));
    }
    if (size.int < 0 || size.string < 0) return undefined;
    const intPops = BASE - Math.min(low.int, size.int, BASE);
    const strPops = BASE - Math.min(low.string, size.string, BASE);
    return [intPops, size.int - (BASE - intPops), strPops, size.string - (BASE - strPops)];
}

/** Opcode to stack effect, for every handler whose runs agree. */
export function deriveStackEffects(): Map<number, StackEffect> {
    const out = new Map<number, StackEffect>();
    const handlers = [...createHandlerMap()].sort((a, b) => a[0] - b[0]);
    for (const [op, handler] of handlers) {
        if (ASSEMBLER_OPS.has(op)) continue;
        const runs: StackEffect[] = [];
        for (const world of ["full", "empty"] as const)
            for (const intFill of [0, 1, -1, 7, 115])
                for (const stringFill of ["", "i", "Y", "is"])
                    for (const intOp of [0, 1]) {
                        const r = run(handler as any, intFill, stringFill, intOp, world);
                        if (r) runs.push(r);
                    }
        if (!runs.length) continue;
        const key = (e: StackEffect) => e.join(",");
        if (!runs.every((e) => key(e) === key(runs[0]))) continue;
        // A stack access in the source that no run reached is a path the mock did not take
        // (a branch on loaded config, such as an enum's output type).
        const src = handler.toString();
        const unseen = SOURCE_ACCESS.some((re, k) => re.test(src) && runs[0][k] === 0);
        if (!unseen) out.set(op, runs[0]);
    }
    return out;
}

/** The table as `engine/kit-cache-build/src/cs2_stack.json` stores it. */
export function stackTableJson(): string {
    const rows = [...deriveStackEffects()].map(([op, e]) => `  "${op}": [${e.join(", ")}]`);
    return `{\n${rows.join(",\n")}\n}\n`;
}

