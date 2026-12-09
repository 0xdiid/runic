// Custom server messages as data, the mirror of custom intents: content declares a name and a
// field schema, build-pack checks the declarations and ships them as the pack's
// custom-messages.json, the engine checks every send against them (engine/kit-sim/src/messages.rs)
// and the client routes `custom { name, fields }` to the handler it registered for the name.
import type { Json } from "./wire";

/** A field type: a primitive, a list, a nested record, or (on a record field) optional. */
export type MessageFieldType =
  | "int"
  | "string"
  | "bool"
  | { readonly list: MessageFieldType }
  | { readonly record: MessageSchema }
  | { readonly optional: MessageFieldType };
export type MessageSchema = { readonly [field: string]: MessageFieldType };

export interface CustomMessage<S = MessageSchema> {
  name: string;
  fields: S;
}

type ValueOf<T> = T extends "int"
  ? number
  : T extends "string"
    ? string
    : T extends "bool"
      ? boolean
      : T extends { readonly list: infer I }
        ? readonly ValueOf<I>[]
        : T extends { readonly record: infer R }
          ? MessageFields<R>
          : T extends { readonly optional: infer O }
            ? ValueOf<O>
            : never;
/** The payload a schema describes; optional fields may be absent or undefined. */
export type MessageFields<S> = {
  readonly [K in keyof S as S[K] extends { readonly optional: unknown } ? never : K]: ValueOf<S[K]>;
} & {
  readonly [K in keyof S as S[K] extends { readonly optional: unknown } ? K : never]?: ValueOf<S[K]> | undefined;
};

export function defineMessage<const S extends MessageSchema>(name: string, fields: S): CustomMessage<S> {
  return { name, fields };
}

/** A send as the message a snapshot encoder returns (`client.registerSnapshotEncoder`). */
export function customMessage<S>(message: CustomMessage<S>, fields: NoInfer<MessageFields<S>>): Json {
  return { type: "custom", payload: { name: message.name, fields: fields as unknown as Json } };
}

const NAME = /^[a-z][a-z0-9_]*$/;
const FIELD = /^[a-zA-Z][a-zA-Z0-9_]*$/;

function typeErrors(type: unknown, where: string, field: boolean): string[] {
  if (type === "int" || type === "string" || type === "bool") return [];
  if (type && typeof type === "object" && !Array.isArray(type)) {
    const keys = Object.keys(type);
    const t = type as Record<string, unknown>;
    if (keys.length === 1 && keys[0] === "list") return typeErrors(t.list, `${where}[]`, false);
    if (keys.length === 1 && keys[0] === "record") return schemaErrors(t.record, where);
    if (keys.length === 1 && keys[0] === "optional")
      return field ? typeErrors(t.optional, where, false) : [`${where}: optional only on a record field`];
  }
  return [`${where}: unknown type ${JSON.stringify(type)}`];
}

function schemaErrors(schema: unknown, where: string): string[] {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return [`${where}: not a record schema`];
  return Object.entries(schema).flatMap(([field, type]) => [
    ...(FIELD.test(field) ? [] : [`${where}: field "${field}" is not an identifier`]),
    ...typeErrors(type, `${where}.${field}`, true),
  ]);
}

/** Build-pack's check: snake_case names, each declared once, every field a known type. */
export function messageSchemaErrors(messages: readonly CustomMessage[]): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const { name, fields } of messages) {
    if (!NAME.test(name)) errors.push(`message "${name}": not a snake_case name`);
    if (seen.has(name)) errors.push(`message "${name}": declared twice`);
    seen.add(name);
    errors.push(...schemaErrors(fields, `message "${name}"`));
  }
  return errors;
}
