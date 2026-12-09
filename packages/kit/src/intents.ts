// Custom intents as data: content declares a name and a field schema, build-pack checks the
// declarations and ships them as the pack's custom-intents.json, and the engine refuses a
// `custom { name, fields }` intent that does not match one.

export type IntentFieldType = "int" | "string" | "bool" | "bytes";
export type IntentSchema = { readonly [field: string]: IntentFieldType };

export interface CustomIntent<S extends IntentSchema = IntentSchema> {
  name: string;
  fields: S;
}

// Bytes arrive at content as an array of numbers (the client sends a Uint8Array).
type FieldValue<T extends IntentFieldType> = T extends "int"
  ? number
  : T extends "string"
    ? string
    : T extends "bytes"
      ? readonly number[]
      : boolean;
export type IntentFields<S extends IntentSchema> = { readonly [K in keyof S]: FieldValue<S[K]> };

export function defineIntent<const S extends IntentSchema>(name: string, fields: S): CustomIntent<S> {
  return { name, fields };
}

const NAME = /^[a-z][a-z0-9_]*$/;
const TYPES: readonly string[] = ["int", "string", "bool", "bytes"] satisfies IntentFieldType[];

/** Build-pack's check: snake_case names, each declared once, every field a known type. */
export function intentSchemaErrors(intents: readonly CustomIntent[]): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const { name, fields } of intents) {
    if (!NAME.test(name)) errors.push(`intent "${name}": not a snake_case name`);
    if (seen.has(name)) errors.push(`intent "${name}": declared twice`);
    seen.add(name);
    for (const [field, type] of Object.entries(fields ?? {})) {
      if (!NAME.test(field)) errors.push(`intent "${name}": field "${field}" is not a snake_case name`);
      if (!TYPES.includes(type)) errors.push(`intent "${name}": field "${field}" has unknown type "${type}"`);
    }
  }
  return errors;
}
