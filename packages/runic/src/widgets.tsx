import { isValidElement, type ReactElement, type ReactNode } from "react";
import type { WidgetSchemaGroup, WidgetSchemaKind, WidgetSchemaNode } from "@runic/kit";

// Custom groups authored as JSX: <Layer>, <Rect>, <Text>, <Graphic>, <ItemIcon>, <Model>, <Input> are data
// elements (never rendered), compiled into a WidgetSchemaGroup. Children nest under their layer.

type Props<K extends WidgetSchemaKind> = Omit<Extract<WidgetSchemaNode, { kind: K }>, "kind" | "parent"> & { children?: ReactNode };

const node = <K extends WidgetSchemaKind>(kind: K) => {
  const element = (_: Props<K>): null => null;
  element.kind = kind;
  return element;
};
export const Layer = node("layer");
export const Rect = node("rect");
export const Text = node("text");
export const Graphic = node("graphic");
export const ItemIcon = node("item");
export const Model = node("model");
export const Input = node("input");

/** Flatten a custom group's JSX into schema nodes, parents first. */
export function compileWidgetGroup(groupId: number, root: ReactElement): WidgetSchemaGroup {
  const nodes: WidgetSchemaNode[] = [];
  const ids = new Set<number>();
  const walk = (children: ReactNode, parent: number | undefined): void => {
    if (Array.isArray(children)) return children.forEach((c) => walk(c, parent));
    if (!isValidElement(children)) return;
    const { type, props } = children as ReactElement<Record<string, any>>;
    const kind = (type as { kind?: WidgetSchemaKind }).kind;
    if (typeof type === "function" && !kind) return walk((type as (p: unknown) => ReactNode)(props), parent);
    if (!kind) return walk(props.children, parent);
    const { children: nested, ...fields } = props;
    if (ids.has(fields.id)) throw new Error(`custom group ${groupId}: component ${fields.id} twice`);
    ids.add(fields.id);
    nodes.push({ kind, ...fields, ...(parent === undefined ? {} : { parent }) } as WidgetSchemaNode);
    walk(nested, fields.id);
  };
  walk(root, undefined);
  return { groupId, nodes };
}
