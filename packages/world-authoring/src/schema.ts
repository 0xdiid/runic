// A JSON Schema (draft 2020-12) interpreter for the subset the repo's schemas use (rooms/schema/room.schema.json,
// rooms/schema/content.schema.json), so the schema file is the validator (no second copy of the rules in
// TypeScript, no dependency). Keywords: type (string or list, "integer" included), const, enum, properties,
// required, additionalProperties (false), patternProperties, items, minItems, maxItems, minimum, maximum,
// minLength, maxLength, pattern, minProperties, maxProperties, anyOf, $defs and local $ref ("#/$defs/<name>").
// Anything else in a schema is an error here, so an unsupported keyword never passes silently.
//
// anyOf reports, when no branch matches, the issues of the one branch that takes the value's JSON type, else of
// the one branch whose required properties the value carries (the closed unions of world format 2 are told apart
// by a key: `{give}`, `{say}`, `{quest}`), else one "matches none of" issue naming the branches.

export type SchemaIssue = { path: string; message: string };

type Schema = Record<string, unknown>;

const SUPPORTED = new Set([
    "$schema", "$id", "$comment", "title", "description", "type", "const", "enum", "properties", "required", "additionalProperties", "patternProperties", "items", "minItems", "maxItems", "minimum", "maximum", "minLength", "maxLength", "pattern",
    "minProperties", "maxProperties", "anyOf", "$defs", "$ref",
]);

function typeOf(v: unknown): string {
    if (v === null) return "null";
    if (Array.isArray(v)) return "array";
    return typeof v;
}

function matchesType(v: unknown, t: string): boolean {
    if (t === "integer") return typeof v === "number" && Number.isInteger(v);
    if (t === "number") return typeof v === "number";
    return typeOf(v) === t;
}

/** Resolve a local `$ref` ("#/$defs/<name>") against the root schema. */
function resolveRef(root: Schema, ref: string): Schema {
    const m = /^#\/\$defs\/([A-Za-z0-9_-]+)$/.exec(ref);
    const defs = (root.$defs ?? {}) as Record<string, Schema>;
    if (!m || !defs[m[1]]) throw new Error(`schema.ts: $ref "${ref}" does not name a $defs entry of the root schema`);
    return defs[m[1]];
}

/** The required property names a branch of an anyOf declares (through its $ref). */
function requiredOf(root: Schema, s: Schema): string[] {
    const t = typeof s.$ref === "string" ? resolveRef(root, s.$ref) : s;
    return (t.required as string[] | undefined) ?? [];
}

/** Validate against one named `$defs` entry of a schema file (world format 2 holds every document kind there). */
export function validateDef(root: Schema, name: string, value: unknown, path = "$"): SchemaIssue[] {
    return validateSchema({ $ref: `#/$defs/${name}` }, value, path, root);
}

export function validateSchema(schema: Schema, value: unknown, path = "$", root: Schema = schema): SchemaIssue[] {
    const out: SchemaIssue[] = [];
    for (const k of Object.keys(schema)) if (!SUPPORTED.has(k)) throw new Error(`schema.ts: keyword "${k}" at ${path} is not supported`);
    if (typeof schema.$ref === "string") out.push(...validateSchema(resolveRef(root, schema.$ref), value, path, root));
    if (Array.isArray(schema.anyOf)) {
        const branches = schema.anyOf as Schema[];
        const results = branches.map((b) => validateSchema(b, value, path, root));
        if (!results.some((r) => r.length === 0)) {
            const obj = value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
            // the branches that take a value of this JSON type (an array goes to the one array branch)
            const typed = branches.map((b, i) => ({ i, t: (typeof b.$ref === "string" ? resolveRef(root, b.$ref) : b).type as string | string[] | undefined })).filter((b) => b.t === undefined || (Array.isArray(b.t) ? b.t : [b.t]).some((t) => matchesType(value, t)));
            const keyed = obj ? typed.map((b) => ({ i: b.i, req: requiredOf(root, branches[b.i]) })).filter((b) => b.req.length && b.req.every((r) => r in obj)) : [];
            // the branch the value is most like: all its required keys present, the most of them
            const best = keyed.sort((a, b) => b.req.length - a.req.length)[0];
            if (typed.length === 1) out.push(...results[typed[0].i]);
            else if (best && (keyed.length === 1 || keyed[1].req.length < best.req.length)) out.push(...results[best.i]);
            else {
                const names = branches.map((b) => {
                    const req = requiredOf(root, b);
                    return req.length ? `{${req.join(", ")}}` : typeof b.$ref === "string" ? b.$ref.replace("#/$defs/", "") : String(b.type ?? "?");
                });
                out.push({ path, message: `matches none of ${names.join(" | ")}` });
            }
        }
    }
    if ("const" in schema && JSON.stringify(schema.const) !== JSON.stringify(value)) out.push({ path, message: `must be ${JSON.stringify(schema.const)}` });
    if (Array.isArray(schema.enum) && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) out.push({ path, message: `must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(", ")}` });
    if (schema.type !== undefined) {
        const types = Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string];
        if (!types.some((t) => matchesType(value, t))) {
            out.push({ path, message: `must be ${types.join(" or ")}, got ${typeOf(value)}` });
            return out;
        }
    }
    if (typeof value === "number") {
        if (typeof schema.minimum === "number" && value < schema.minimum) out.push({ path, message: `must be >= ${schema.minimum}` });
        if (typeof schema.maximum === "number" && value > schema.maximum) out.push({ path, message: `must be <= ${schema.maximum}` });
    }
    if (typeof value === "string") {
        if (typeof schema.minLength === "number" && value.length < schema.minLength) out.push({ path, message: `must be at least ${schema.minLength} characters` });
        if (typeof schema.maxLength === "number" && value.length > schema.maxLength) out.push({ path, message: `must be at most ${schema.maxLength} characters` });
        if (typeof schema.pattern === "string" && !new RegExp(schema.pattern, "u").test(value)) out.push({ path, message: `must match ${schema.pattern}` });
    }
    if (Array.isArray(value)) {
        if (typeof schema.minItems === "number" && value.length < schema.minItems) out.push({ path, message: `must have at least ${schema.minItems} items` });
        if (typeof schema.maxItems === "number" && value.length > schema.maxItems) out.push({ path, message: `must have at most ${schema.maxItems} items` });
        if (schema.items && typeof schema.items === "object") value.forEach((v, i) => out.push(...validateSchema(schema.items as Schema, v, `${path}[${i}]`, root)));
    }
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        const obj = value as Record<string, unknown>;
        const props = (schema.properties ?? {}) as Record<string, Schema>;
        const patterns = Object.entries((schema.patternProperties ?? {}) as Record<string, Schema>);
        for (const r of (schema.required as string[] | undefined) ?? []) if (!(r in obj)) out.push({ path, message: `missing required property "${r}"` });
        const n = Object.keys(obj).length;
        if (typeof schema.minProperties === "number" && n < schema.minProperties) out.push({ path, message: `must have at least ${schema.minProperties} properties` });
        if (typeof schema.maxProperties === "number" && n > schema.maxProperties) out.push({ path, message: `must have at most ${schema.maxProperties} properties` });
        for (const [k, v] of Object.entries(obj)) {
            const sub = `${path}.${k}`;
            let matched = false;
            if (k in props) {
                matched = true;
                out.push(...validateSchema(props[k], v, sub, root));
            }
            for (const [re, s] of patterns) {
                if (new RegExp(re, "u").test(k)) {
                    matched = true;
                    out.push(...validateSchema(s, v, sub, root));
                }
            }
            if (!matched && schema.additionalProperties === false) out.push({ path: sub, message: "unknown property" });
        }
    }
    return out;
}
