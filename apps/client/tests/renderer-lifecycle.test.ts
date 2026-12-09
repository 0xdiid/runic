// @test-environment: unit
import assert from "node:assert/strict";

let scheduled = 0;
(globalThis as any).document = {
    createElement: () => ({ style: {}, setAttribute() {} }),
    addEventListener() {},
    removeEventListener() {},
    hidden: false,
};
(globalThis as any).requestAnimationFrame = () => ++scheduled;
(globalThis as any).cancelAnimationFrame = () => {};

async function main(): Promise<void> {
    const { Renderer } = await import("../game/render/Renderer");

    class TestRenderer extends Renderer {
        initCalls = 0;
        cleanupCalls = 0;
        resources = false;

        async init() {
            this.initCalls++;
            this.resources = true;
        }
        cleanUp() { this.cleanupCalls++; this.resources = false; }
        render() {}
    }

    const renderer = new TestRenderer();
    await Promise.all([renderer.initOnce(), renderer.initOnce()]);
    assert.equal(renderer.initCalls, 1, "init must run only once");
    renderer.start();
    renderer.start();
    assert.equal(scheduled, 1, "start must create only one render loop");
    renderer.stop();
    renderer.stop();
    await renderer.initOnce();
    assert.equal(renderer.cleanupCalls, 1, "repeated stop cleans each generation once");
    assert.equal(renderer.initCalls, 2, "restart rebuilds destroyed resources");
    assert.equal(renderer.resources, true);

    let releaseInit!: () => void;
    let releaseCleanup!: () => void;
    const order: string[] = [];
    class SlowRenderer extends Renderer {
        async init() { order.push("init"); await new Promise<void>(resolve => { releaseInit = resolve; }); }
        async cleanUp() { order.push("cleanup"); await new Promise<void>(resolve => { releaseCleanup = resolve; }); }
        render() {}
    }
    const slow = new SlowRenderer();
    const first = slow.initOnce();
    await Promise.resolve();
    slow.stop();
    const second = slow.initOnce();
    assert.deepEqual(order, ["init"]);
    releaseInit();
    await first;
    // Wait for the queued cleanup to enter, without releasing it.
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(order, ["init", "cleanup"], "cleanup waits for initial resources");
    releaseCleanup();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(order, ["init", "cleanup", "init"], "replacement waits for asynchronous cleanup");
    releaseInit();
    await second;
    console.log("Renderer lifecycle regression test passed");
}

void main();
