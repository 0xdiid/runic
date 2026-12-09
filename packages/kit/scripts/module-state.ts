// Content keeps game state in host state (player.state, world.state, timers, the host stores),
// never in JS module or closure scope. Module and closure state is outside the state root, and a
// content epoch (a rebuild, a restart, a pack upgrade: docs/DETERMINISM.md section 9) starts
// a fresh sandbox, so whatever it held is silently lost. This build-pack gate flags:
// - module-scope `let`/`var`, and module-scope Maps, Sets, arrays and objects a function mutates,
//   in their own module or through an import;
// - closure state in factories: a function that returns a closure or an object, whose locals
//   (`let`/`var`, or a container) a nested function mutates;
// - component state: a `useRef`/`useState` a handler (a function nested in the component) writes:
//   `ref.current = x`, a mutator on a ref'd or state container, or a state setter call. Render-time
//   writes (`latest.current = handler`) are per-render scratch. Runic's host-state hooks keep it;
// - class fields mutated after construction (in a method, or a closure the constructor makes).
// A binding says why it may stay with a comment: `module-state: load (reason)` for tables only
// written while the pack loads (lookup tables, registries, caches of pack data), and
// `module-state: sandbox (reason)` for sandbox-only values (callbacks, script tasks, entity
// views) whose host counterpart an epoch ends anyway (open dialogs and screens, queues), and
// `module-state: derived (reason)` for values a fresh sandbox recomputes from host state.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const MUTATORS = new Set(["set", "add", "delete", "clear", "push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill"]);
const CONTAINERS = new Set(["Map", "Set", "WeakMap", "WeakSet", "Array"]);
const MARKER = /module-state: (load|sandbox|derived) \S/;

const isContainer = (init: ts.Expression | undefined) =>
  !!init &&
  ((ts.isNewExpression(init) && ts.isIdentifier(init.expression) && CONTAINERS.has(init.expression.text)) ||
    ts.isArrayLiteralExpression(init) ||
    ts.isObjectLiteralExpression(init));

/** The identifier a mutation lands on: `x` in `x.a.b = 1`, `delete x[k]`. */
const target = (e: ts.Expression): string | undefined => {
  while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) e = e.expression;
  return ts.isIdentifier(e) ? e.text : undefined;
};

/** What `node` mutates: a binding by assignment, or a container by a mutator call or a member write. */
function mutation(node: ts.Node): { assigned?: string; member?: string } {
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && MUTATORS.has(node.expression.name.text)
    && ts.isIdentifier(node.expression.expression))
    return { member: node.expression.expression.text };
  if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
    if (ts.isIdentifier(node.left)) return { assigned: node.left.text };
    if (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left)) return { member: target(node.left) };
  }
  if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && ts.isIdentifier(node.operand)
    && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken))
    return { assigned: node.operand.text };
  if (ts.isDeleteExpression(node)) return { member: target(node.expression) };
  return {};
}

interface Analysis {
  findings: string[];
  /** Exported module-scope containers without a marker. */
  exported: Set<string>;
  /** Imported names a function here mutates, as (module specifier, exported name). */
  importedMutations: [string, string][];
}

function analyze(file: string, text: string, rel: string): Analysis {
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const allowed = (node: ts.Node) =>
    (ts.getLeadingCommentRanges(text, node.getFullStart()) ?? []).some((c) => MARKER.test(text.slice(c.pos, c.end)));
  const findings: string[] = [];
  const containers = new Set<string>();
  const exported = new Set<string>();
  for (const stmt of src.statements) {
    if (!ts.isVariableStatement(stmt) || allowed(stmt)) continue;
    const constant = (stmt.declarationList.flags & ts.NodeFlags.Const) !== 0;
    const isExport = stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
    for (const d of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(d.name)) continue;
      if (!constant) findings.push(`${rel}:${d.name.text}`);
      else if (isContainer(d.initializer)) {
        containers.add(d.name.text);
        if (isExport) exported.add(d.name.text);
      }
    }
  }

  // Named imports by local name: [specifier, exported name].
  const imports = new Map<string, [string, string]>();
  for (const stmt of src.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const bindings = stmt.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const el of bindings.elements) imports.set(el.name.text, [stmt.moduleSpecifier.text, (el.propertyName ?? el.name).text]);
  }

  // Module containers mutated inside a function, here or through an import.
  const mutated = new Set<string>();
  const importedMutations: [string, string][] = [];
  const visit = (node: ts.Node, inFunction: boolean): void => {
    const fn = inFunction || ts.isFunctionLike(node);
    if (fn) {
      const name = mutation(node).member;
      if (name && containers.has(name)) mutated.add(name);
      const imported = name ? imports.get(name) : undefined;
      if (imported) importedMutations.push(imported);
    }
    ts.forEachChild(node, (c) => visit(c, fn));
  };
  visit(src, false);
  for (const name of mutated) findings.push(`${rel}:${name}`);

  // Factories: a function returning a closure or an object, whose locals a nested function mutates.
  const owner = (node: ts.Node): ts.Node | undefined => {
    for (let p = node.parent; p; p = p.parent) if (ts.isFunctionLike(p)) return p;
    return undefined;
  };
  const fnName = (f: ts.Node): string => {
    if ((ts.isFunctionDeclaration(f) || ts.isFunctionExpression(f) || ts.isMethodDeclaration(f)) && f.name && ts.isIdentifier(f.name)) return f.name.text;
    const p = f.parent;
    if (p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
    if (p && ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) return p.name.text;
    const outer = owner(f);
    return outer ? `${fnName(outer)}.<anonymous>` : "<anonymous>";
  };
  // A local function: `function f() {}` or `const f = () => {}` in the same function.
  const localFunctions = new Set<string>();
  const collect = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name) localFunctions.add(node.name.text);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) localFunctions.add(node.name.text);
    ts.forEachChild(node, collect);
  };
  collect(src);
  const isClosure = (e: ts.Expression): boolean =>
    ts.isArrowFunction(e) || ts.isFunctionExpression(e) || (ts.isIdentifier(e) && localFunctions.has(e.text));
  const returnsClosure = (e: ts.Expression | undefined): boolean => {
    if (!e) return false;
    while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
    if (ts.isObjectLiteralExpression(e))
      return e.properties.some((p) => ts.isMethodDeclaration(p) || ts.isGetAccessorDeclaration(p) ||
        (ts.isShorthandPropertyAssignment(p) && localFunctions.has(p.name.text)) ||
        (ts.isPropertyAssignment(p) && isClosure(p.initializer)));
    return isClosure(e);
  };
  // Callbacks an array method runs and drops: their writes are a computation, not state.
  const ITERATORS = new Set(["forEach", "map", "filter", "reduce", "reduceRight", "some", "every", "find", "findIndex", "findLast", "flatMap", "sort", "toSorted"]);
  const retained = (fn: ts.Node): boolean => {
    const call = fn.parent;
    return !(call && ts.isCallExpression(call) && call.arguments.includes(fn as ts.Expression) &&
      ts.isPropertyAccessExpression(call.expression) && ITERATORS.has(call.expression.name.text));
  };
  /** Names a function declares: its parameters and its own variables. */
  const declaredIn = (fn: ts.SignatureDeclaration): string[] => {
    const names: string[] = [];
    const bind = (n: ts.BindingName) => {
      if (ts.isIdentifier(n)) names.push(n.text);
      else for (const e of n.elements) if (!ts.isOmittedExpression(e)) bind(e.name);
    };
    for (const p of fn.parameters) bind(p.name);
    const walk = (n: ts.Node): void => {
      if (n !== fn && ts.isFunctionLike(n)) return;
      if (ts.isVariableDeclaration(n)) bind(n.name);
      ts.forEachChild(n, walk);
    };
    walk(fn);
    return names;
  };
  const factories = new Set<ts.Node>();
  const locals = new Map<ts.Node, Map<string, "let" | "container">>();
  const scan = (node: ts.Node): void => {
    if (ts.isReturnStatement(node) && returnsClosure(node.expression)) {
      const f = owner(node);
      if (f) factories.add(f);
    }
    if (ts.isArrowFunction(node) && !ts.isBlock(node.body) && returnsClosure(node.body)) factories.add(node);
    if (ts.isVariableStatement(node) && node.parent !== src && !allowed(node)) {
      const f = owner(node);
      const constant = (node.declarationList.flags & ts.NodeFlags.Const) !== 0;
      if (f) for (const d of node.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) continue;
        const kind = !constant ? "let" : isContainer(d.initializer) ? "container" : undefined;
        if (!kind) continue;
        if (!locals.has(f)) locals.set(f, new Map());
        locals.get(f)!.set(d.name.text, kind);
      }
    }
    ts.forEachChild(node, scan);
  };
  scan(src);
  const flagged = new Set<string>();
  for (const f of factories) {
    const own = locals.get(f);
    if (!own) continue;
    const inner = (node: ts.Node, nested: boolean, shadowed: Set<string>): void => {
      if (ts.isFunctionLike(node)) {
        if (!retained(node)) return;
        // A nested function's own parameters and locals hide the factory's.
        shadowed = new Set([...shadowed, ...declaredIn(node)]);
      }
      if (nested) {
        const m = mutation(node);
        const name = m.assigned ?? m.member;
        const kind = name && !shadowed.has(name) ? own.get(name) : undefined;
        if (kind && (m.member !== undefined || kind === "let")) flagged.add(`${rel}:${fnName(f)}.${name}`);
      }
      ts.forEachChild(node, (c) => inner(c, nested || ts.isFunctionLike(c), shadowed));
    };
    ts.forEachChild(f, (c) => inner(c, ts.isFunctionLike(c), new Set()));
  }
  findings.push(...flagged);
  findings.push(...componentState(src, rel, allowed, owner, fnName), ...classState(src, rel, allowed));
  return { findings: findings.sort(), exported, importedMutations };
}

const HOOKS = new Set(["useRef", "useState"]);

/** `useRef`/`useState` bindings a nested function of their component writes. */
function componentState(src: ts.SourceFile, rel: string, allowed: (n: ts.Node) => boolean,
  owner: (n: ts.Node) => ts.Node | undefined, fnName: (f: ts.Node) => string): string[] {
  // How a binding is written: "ref" (`x.current`), "box" (the container itself), "setter".
  type Hook = { component: ts.Node; label: string; kind: "ref" | "box" | "setter" };
  const hooks = new Map<string, Hook[]>();
  const add = (name: string, hook: Hook) => hooks.set(name, [...(hooks.get(name) ?? []), hook]);
  const hookCall = (e: ts.Expression | undefined): ts.CallExpression | undefined => {
    if (e && ts.isCallExpression(e)) {
      const callee = e.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
      if (HOOKS.has(name)) return e;
    }
    return undefined;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isVariableStatement(node) && !allowed(node)) {
      const component = owner(node);
      for (const d of node.declarationList.declarations) {
        if (!component) continue;
        let init = d.initializer;
        const viaCurrent = !!init && ts.isPropertyAccessExpression(init) && init.name.text === "current";
        if (viaCurrent) init = (init as ts.PropertyAccessExpression).expression;
        const call = hookCall(init);
        if (!call) continue;
        const label = `${rel}:${fnName(component)}`;
        if (ts.isIdentifier(d.name)) add(d.name.text, { component, label, kind: viaCurrent ? "box" : "ref" });
        else if (ts.isArrayBindingPattern(d.name)) {
          const [value, setter] = d.name.elements;
          if (value && ts.isBindingElement(value) && ts.isIdentifier(value.name)) add(value.name.text, { component, label, kind: "box" });
          if (setter && ts.isBindingElement(setter) && ts.isIdentifier(setter.name)) add(setter.name.text, { component, label, kind: "setter" });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  const flagged = new Set<string>();
  const check = (node: ts.Node): void => {
    const fn = owner(node);
    for (const [name, kind] of hookWrites(node)) for (const h of hooks.get(name) ?? []) {
      // Only handlers count: a write in the component body itself runs on every render.
      if (h.kind === kind && fn && fn !== h.component && isInside(fn, h.component)) flagged.add(`${h.label}.${name}`);
    }
    ts.forEachChild(node, check);
  };
  check(src);
  return [...flagged];
}

const isInside = (node: ts.Node, ancestor: ts.Node): boolean => {
  for (let p: ts.Node | undefined = node; p; p = p.parent) if (p === ancestor) return true;
  return false;
};

/** Hook bindings `node` writes, by the kind of binding the write applies to. */
function hookWrites(node: ts.Node): [string, "ref" | "box" | "setter"][] {
  const out: [string, "ref" | "box" | "setter"][] = [];
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) out.push([node.expression.text, "setter"]);
  // `x.current = v`, `x.current.set()`, `box.set()`, `box[k] = v`, `box.k = v`.
  let w: ts.Expression | undefined, call = false;
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && MUTATORS.has(node.expression.name.text)) {
    w = node.expression.expression;
    call = true;
  } else if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) w = node.left;
  else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) w = node.operand;
  else if (ts.isDeleteExpression(node)) w = node.expression;
  if (!w) return out;
  // `x.current...` writes a ref; anything else rooted at an identifier writes a box.
  let e = w;
  while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) {
    if (ts.isPropertyAccessExpression(e) && e.name.text === "current" && ts.isIdentifier(e.expression)) return [...out, [e.expression.text, "ref"]];
    e = e.expression;
  }
  if (ts.isIdentifier(e) && (call || e !== w)) out.push([e.text, "box"]);
  return out;
}

/** Class fields written after construction: in a method, an accessor, or a closure. A marker on the class covers every field. */
function classState(src: ts.SourceFile, rel: string, allowed: (n: ts.Node) => boolean): string[] {
  const flagged = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isClassLike(node) && !allowed(node)) {
      const fields = new Set<string>();
      for (const m of node.members) {
        if (ts.isPropertyDeclaration(m) && ts.isIdentifier(m.name) && !allowed(m) &&
          !m.modifiers?.some((x) => x.kind === ts.SyntaxKind.StaticKeyword)) fields.add(m.name.text);
        if (ts.isConstructorDeclaration(m)) for (const p of m.parameters)
          if (ts.isIdentifier(p.name) && ts.isParameterPropertyDeclaration(p, m) && !allowed(p)) fields.add(p.name.text);
      }
      const className = node.name?.text ?? "<class>";
      for (const m of node.members) {
        const scan = (n: ts.Node, after: boolean): void => {
          if (n !== m && ts.isClassLike(n)) return;
          const nested = after || (n !== m && ts.isFunctionLike(n));
          const w = nested && ts.isExpression(n) ? thisWrite(n) : undefined;
          if (w && fields.has(w)) flagged.add(`${rel}:${className}#${w}`);
          ts.forEachChild(n, (c) => scan(c, nested));
        };
        // Constructor bodies and field initializers run once; their closures and every method run later.
        scan(m, !ts.isConstructorDeclaration(m) && !ts.isPropertyDeclaration(m));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  return [...flagged];
}

/** The field that expression `e` writes: `this.f = v`, `this.f.x = v`, `this.f[k] = v`, `this.f.set(..)`. */
function thisWrite(e: ts.Expression): string | undefined {
  const field = (w: ts.Expression): string | undefined =>
    ts.isPropertyAccessExpression(w) && w.expression.kind === ts.SyntaxKind.ThisKeyword ? w.name.text : undefined;
  if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && MUTATORS.has(e.expression.name.text))
    return field(e.expression.expression);
  let w: ts.Expression | undefined;
  if (ts.isBinaryExpression(e) && e.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && e.operatorToken.kind <= ts.SyntaxKind.LastAssignment) w = e.left;
  else if ((ts.isPrefixUnaryExpression(e) || ts.isPostfixUnaryExpression(e)) &&
    (e.operator === ts.SyntaxKind.PlusPlusToken || e.operator === ts.SyntaxKind.MinusMinusToken)) w = e.operand;
  else if (ts.isDeleteExpression(e)) w = e.expression;
  if (!w) return undefined;
  return field(w) ?? ((ts.isPropertyAccessExpression(w) || ts.isElementAccessExpression(w)) ? field(w.expression) : undefined);
}

/** `file:name` for every binding of `file` that holds state (module scope or factory closures). */
export function moduleState(file: string, text: string, rel: string): string[] {
  return analyze(file, text, rel).findings;
}

function resolveImport(rel: string, spec: string, scanned: Set<string>): string | undefined {
  if (!spec.startsWith(".")) return undefined;
  const base = path.posix.join(path.posix.dirname(rel), spec);
  return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((c) => scanned.has(c));
}

/** Fails the build on module or closure state without a marker. */
export function checkModuleState(files: { abs: string; rel: string }[]): string[] {
  const scanned = new Set(files.map((f) => f.rel));
  const analyses = new Map(files.map((f) => [f.rel, analyze(f.abs, fs.readFileSync(f.abs, "utf8"), f.rel)]));
  const found = new Set([...analyses.values()].flatMap((a) => a.findings));
  for (const [rel, a] of analyses)
    for (const [spec, name] of a.importedMutations) {
      const from = resolveImport(rel, spec, scanned);
      if (from && analyses.get(from)!.exported.has(name)) found.add(`${from}:${name}`);
    }
  return [...found].sort().map((s) => `${s}: module, closure, component or class state (keep it in host state, or mark it module-state: load|sandbox|derived with a reason)`);
}
