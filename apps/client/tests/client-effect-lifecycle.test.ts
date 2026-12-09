// @test-environment: unit
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

// Execute the production effect with deferred cache discovery and fake workers.
// Restarting before discovery finishes must dispose each setup's resources and
// must not let its stale async continuation create a client later.
const source = ts.createSourceFile("OsrsClientApp.tsx", fs.readFileSync(
    new URL("../game/OsrsClientApp.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let callback: ts.ArrowFunction | undefined;
function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "useEffect") {
        const candidate = node.arguments[0];
        if (ts.isArrowFunction(candidate) && candidate.getText(source).includes("const load = async")) callback = candidate;
    }
    ts.forEachChild(node, visit);
}
visit(source);
assert.ok(callback, "client initialization effect exists");
const body = ts.transpileModule(`return ${callback.getText(source)}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
let discover!: (value: any) => void;
const cachesPromise = new Promise(resolve => { discover = resolve; });
const pools: { terminated: number }[] = [];
const errors: unknown[] = [];
let staleContinuations = 0;
const setup = new Function("RenderDataWorkerPool", "cachesPromise", "setErrorMessage", "window", "isStandaloneDisplayMode", "setOsrsClient", body)(
    { create: () => {
        const pool = { terminated: 0 };
        pools.push(pool);
        return { terminate: async () => { pool.terminated++; } };
    } }, cachesPromise, (error: unknown) => errors.push(error), {}, () => { staleContinuations++; return false; }, () => {},
);
const firstCleanup = setup();
firstCleanup();
const secondCleanup = setup();
assert.equal(pools.length, 2, "effect restart creates a fresh pool");
assert.equal(pools[0].terminated, 1);
assert.equal(pools[1].terminated, 0, "first cleanup cannot terminate replacement");
secondCleanup();
assert.equal(pools[1].terminated, 1);
discover({ latest: { name: "test" } });
setImmediate(() => {
    assert.equal(staleContinuations, 0, "disposed cache discovery must stop before client setup");
    assert.deepEqual(errors, [undefined, undefined], "disposed loads cannot publish errors or continue initialization");
    console.log("Client effect restart and stale initialization regression passed");
});

// Exercise ownership at cleanup: a stale effect must not close a replacement's socket.
assert.ok(ts.isBlock(callback.body));
const cleanupReturn = callback.body.statements.find(ts.isReturnStatement)!;
const cleanupJs = ts.transpileModule(`return ${cleanupReturn.expression!.getText(source)}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
for (const ownsConnection of [true, false]) {
    let disconnects = 0;
    const client = { dispose() {} };
    const current = ownsConnection ? client : { dispose() {} };
    const windowState: { runic?: { client: typeof client } } = { runic: { client: current } };
    const cleanup = new Function('clientToDispose', 'window', 'disposeServerConnection',
        'workerPool', 'abortController', 'loginUnsubscribers',
        `let disposed=false,rendererCheckTimer,rendererCheckFrame; ${cleanupJs}`)(
        client, windowState, () => disconnects++, { terminate: async () => {} },
        new AbortController(), [],
    );
    cleanup();
    assert.equal(disconnects, ownsConnection ? 1 : 0);
    assert.equal(windowState.runic?.client, ownsConnection ? undefined : current);
}
