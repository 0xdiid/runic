// Custom interface groups as data: content authors them (Runic's <Layer>/<Rect>/... JSX),
// build-pack ships them as the pack's custom-widgets.json, and the client expands each node
// into a widget with IF3 defaults.

export interface WidgetBox {
  /** Component id within the group. */
  id: number;
  /** Parent component id; absent on the root. */
  parent?: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  /** IF3 position and size modes; 0 (absolute) when omitted. */
  xMode?: number;
  yMode?: number;
  wMode?: number;
  hMode?: number;
  hidden?: boolean;
  /** Right-click options, op 1 first; each one transmits. */
  ops?: readonly string[];
}

export type WidgetSchemaNode =
  | (WidgetBox & { kind: "layer"; scroll?: readonly [number, number]; noClickThrough?: boolean })
  | (WidgetBox & { kind: "rect"; color: number; filled?: boolean; opacity?: number; hoverColor?: number })
  | (WidgetBox & {
      kind: "text";
      text?: string;
      font: number;
      color: number;
      shadow?: boolean;
      /** Horizontal and vertical alignment: 0 start, 1 centre, 2 end. */
      align?: readonly [number, number];
      lineHeight?: number;
    })
  | (WidgetBox & { kind: "graphic"; sprite: number; tiled?: boolean })
  | (WidgetBox & { kind: "item"; item?: number; quantity?: number; quantityMode?: number; outline?: number; shadow?: number })
  | (WidgetBox & { kind: "model"; model: number; zoom?: number; rotation?: readonly [number, number, number] })
  /** A one-line text field: a click focuses it and Enter submits it as op 1 with the event's
   *  `text` (at most 80 characters, no control characters). */
  | (WidgetBox & { kind: "input"; font: number; color: number; text?: string; placeholder?: string; maxLength?: number; shadow?: boolean });

export type WidgetSchemaKind = WidgetSchemaNode["kind"];

export interface WidgetSchemaGroup {
  groupId: number;
  /** Parents before children. */
  nodes: WidgetSchemaNode[];
}
