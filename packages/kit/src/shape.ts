// A Shape lists every member of a view or service namespace with how it reaches the host.
// It is the host-call manifest (what the Rust dispatch table must implement) and the runtime
// binder's input; `satisfies Shape<T>` keeps it in step with the interface.

/** Method kinds: a host call, a hot host call, or a script hand-off to the engine queue. */
export type CallLeaf = "call" | "hot" | "script";
/** Property kinds: kit-local, getter, getter+setter, and their hot variants. */
export type PropLeaf = "local" | "get" | "set" | "hot-get" | "hot-set";
export type Leaf = CallLeaf | PropLeaf;

// Functions get call kinds; anything else is a property or a nested group.
type ShapeOf<V> = V extends (...args: never[]) => unknown
  ? CallLeaf
  : NonNullable<V> extends object
    ? | PropLeaf
      | { readonly [K in keyof NonNullable<V>]-?: ShapeOf<NonNullable<V>[K]> }
    : PropLeaf;

export type Shape<T> = { readonly [K in keyof T]-?: ShapeOf<T[K]> };

export interface ShapeNode {
  readonly [key: string]: Leaf | ShapeNode;
}

export const isHot = (leaf: Leaf): boolean =>
  leaf === "hot" || leaf === "hot-get" || leaf === "hot-set";

/** Every host method name a shape declares, with its kind: the Rust dispatch checklist. */
export function hostMethods(
  prefix: string,
  shape: ShapeNode,
): { method: string; kind: Leaf }[] {
  const out: { method: string; kind: Leaf }[] = [];
  for (const [key, leaf] of Object.entries(shape)) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (typeof leaf === "object") out.push(...hostMethods(name, leaf));
    else if (leaf === "local") continue;
    else {
      out.push({ method: name, kind: leaf });
      if (leaf === "set" || leaf === "hot-set")
        out.push({ method: `${name}=`, kind: leaf });
    }
  }
  return out;
}
