// @test-environment: unit
import assert from "node:assert/strict";
import { test } from "node:test";
import { useState } from "react";
import { getRunicRoot } from "../src/index";
import { createFakeWorld } from "@runic/kit/testing";

const setup = () => {
  const world = createFakeWorld();
  return { world, root: getRunicRoot(world.registry, world.host) };
};
const events = (world: ReturnType<typeof setup>["world"]) =>
  world.callsTo("interfaces.queueWidgetEvent").map(([, e]) => e);

test("a changed prop sends only its set_*; the interface stays open", () => {
  const { world, root } = setup();
  const p = world.player(1);
  let setLabel!: (s: string) => void;
  function Panel() {
    const [label, set] = useState("a");
    setLabel = set;
    return (
      <interface group={300} slot="chatbox" varbits={{ 5: label.length }}>
        <component at={2} text={label} item={{ id: 995 }} />
        <component at={3} text="fixed" />
      </interface>
    );
  }
  root.openFor(p, <Panel />);
  assert.deepEqual(events(world).map((e) => e.action), ["set_text", "set_item", "set_text"]);
  world.calls.length = 0;
  setLabel("bb");
  root.flush();
  assert.deepEqual(events(world), [{ action: "set_text", uid: (300 << 16) | 2, text: "bb" }]);
  assert.deepEqual(world.callsTo("vars.queueVarbit"), [[1, 5, 2]]);
  assert.equal(world.callsTo("interfaces.openChatboxModal").length + world.callsTo("interfaces.closeChatboxModal").length, 0);
  root.unmount();
});

test("a new group reopens; scripts go inline in tree order and re-run when deps change", () => {
  const { world, root } = setup();
  const p = world.player(1);
  let set!: (s: { group: number; dep: number }) => void;
  function Panel() {
    const [s, setS] = useState({ group: 300, dep: 0 });
    set = setS;
    return (
      <interface group={s.group} slot={(161 << 16) | 16}>
        <clientscript phase="post" id={20} args={[1]} />
        <clientscript phase="pre" id={10} />
        <clientscript phase="post" id={21} args={["x"]} deps={[s.dep]} />
      </interface>
    );
  }
  root.openFor(p, <Panel />);
  const [[, target, group, type, opts]] = world.callsTo("dialog.openSubInterface");
  assert.deepEqual([target, group, type], [(161 << 16) | 16, 300, 0]);
  assert.deepEqual(opts.preScripts, [{ scriptId: 10, args: [] }]);
  assert.deepEqual(opts.postScripts, [{ scriptId: 20, args: [1] }, { scriptId: 21, args: ["x"] }]);
  world.calls.length = 0;
  set({ group: 300, dep: 1 });
  root.flush();
  assert.deepEqual(events(world), [{ action: "run_script", scriptId: 21, args: ["x"] }]);
  world.calls.length = 0;
  set({ group: 301, dep: 1 });
  root.flush();
  assert.deepEqual(world.calls.map((c) => [c.method, c.args[2]]), [
    ["dialog.closeSubInterface", 300],
    ["dialog.openSubInterface", 301],
  ]);
  root.unmount();
});

test("an engine close reaches onClose once and the unmount does not close again", () => {
  const { world, root } = setup();
  const p = world.player(1);
  const closes: string[] = [];
  let close!: () => void;
  close = root.openFor(p, <interface group={300} slot="modal" onClose={() => { closes.push("engine"); close(); }} />);
  const [[, , , opts]] = world.callsTo("interfaces.openModal");
  assert.equal(opts.declared, true);
  opts.onClose();
  opts.onClose();
  assert.deepEqual(closes, ["engine"]);
  assert.equal(world.callsTo("dialog.closeModal").length, 0, "closed by the engine, not re-closed by the tree");
  // A tree-driven close is not reported as an engine close.
  const again = root.openFor(p, <interface group={301} slot="modal" onClose={() => closes.push("again")} />);
  const [, [, , , second]] = world.callsTo("interfaces.openModal");
  again();
  second.onClose();
  assert.deepEqual(closes, ["engine"]);
  assert.equal(world.callsTo("dialog.closeModal").length, 1);
  root.unmount();
});

test("components declare their inputs as event flags; resumes reach the component", () => {
  const { world, root } = setup();
  const p = world.player(1);
  const resumed: number[] = [];
  let setOps!: (ops: number[]) => void;
  function Panel() {
    const [ops, set] = useState([1, 3]);
    setOps = set;
    return (
      <interface group={300} slot="chatbox">
        <component at={4} ops={ops} />
        <component at={5} slots={[0, 9]} onResume={(v) => void resumed.push(v)} />
        <component at={6} text="no inputs" />
      </interface>
    );
  }
  root.openFor(p, <Panel />);
  assert.deepEqual(events(world).filter((e) => e.action === "set_flags_range"), [
    { action: "set_flags_range", uid: (300 << 16) | 4, fromSlot: -1, toSlot: -1, flags: (1 << 1) | (1 << 3) },
    { action: "set_flags_range", uid: (300 << 16) | 5, fromSlot: 0, toSlot: 9, flags: 1 },
  ]);
  const [[, , , opts]] = world.callsTo("interfaces.openChatboxModal");
  opts.onResume(5, 7);
  assert.deepEqual(resumed, [7]);
  world.calls.length = 0;
  setOps([1]);
  root.flush();
  assert.deepEqual(events(world), [{ action: "set_flags_range", uid: (300 << 16) | 4, fromSlot: -1, toSlot: -1, flags: 1 << 1 }]);
  root.unmount();
});

test("custom groups compile from JSX to schema nodes, parents first", async () => {
  const { compileWidgetGroup, Layer, Text, ItemIcon } = await import("../src/index");
  const Row = ({ at }: { at: number }) => <ItemIcon id={at} item={995} />;
  const group = compileWidgetGroup(30005, (
    <Layer id={0} w={100}>
      <Text id={1} font={494} color={1} text="hi" />
      <Layer id={2}>{[3, 4].map((at) => <Row key={at} at={at} />)}</Layer>
    </Layer>
  ));
  assert.deepEqual(group, {
    groupId: 30005,
    nodes: [
      { kind: "layer", id: 0, w: 100 },
      { kind: "text", id: 1, font: 494, color: 1, text: "hi", parent: 0 },
      { kind: "layer", id: 2, parent: 0 },
      { kind: "item", id: 3, item: 995, parent: 2 },
      { kind: "item", id: 4, item: 995, parent: 2 },
    ],
  });
  assert.throws(() => compileWidgetGroup(1, <Layer id={0}><Layer id={0} /></Layer>), /component 0 twice/);
});

test("changing an interface group moves unchanged button bindings to the new group", () => {
  const { world, root } = setup();
  const p = world.player(1);
  let switchGroup!: (group: number) => void;
  const clicked: number[] = [];
  function Panel() {
    const [group, set] = useState(930);
    switchGroup = set;
    return <interface group={group} slot={(931 << 16) | 2}>
      <component at={35} text="More" ops={[1]} onButton={() => clicked.push(group)} />
    </interface>;
  }
  root.openFor(p, <Panel />);
  world.registry.findButton(930, 35)!({ player: p });
  for (const group of [932, 930, 932]) {
    const old = group === 932 ? 930 : 932;
    switchGroup(group);
    root.flush();
    assert.equal(world.registry.findButton(old, 35), undefined);
    const button = world.registry.findButton(group, 35);
    assert.ok(button, `button must follow interface group ${group}`);
    button({ player: p });
  }
  assert.deepEqual(clicked, [930, 932, 930, 932]);
  root.unmount();
  assert.equal(world.registry.findButton(932, 35), undefined);
});
