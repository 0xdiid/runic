// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defineCharacterCreator, useCharacterCreator, RunicRoot, usePlayer } from '../src/index';
import { renderRoot } from '../src/scope';
import { createFakeWorld } from '@runic/kit/testing';

const rootOf = (world: ReturnType<typeof createFakeWorld>) => {
  const root = new RunicRoot({registry:world.registry,services:world.host});
  root.setRenderer(renderRoot);
  return root;
};

const catalogue = () => defineCharacterCreator({
  id: 'test.character',
  fields: [{ id: 'colour', label: 'Colour' }, { id: 'hat', label: 'Hat' }],
  variants: [
    { id: 'blue-bare', choices: { colour: 'blue', hat: 'none' }, value: 10 },
    { id: 'red-bare', choices: { colour: 'red', hat: 'none' }, value: 20 },
    { id: 'blue-cap', choices: { colour: 'blue', hat: 'cap' }, value: 30 },
  ],
});

test('drafts are private, survive remount and reorder, and confirm once', () => {
  const world = createFakeWorld();
  let definition = catalogue();
  const controls = new Map<number, ReturnType<typeof useCharacterCreator<number>>>();
  const confirmed: [number, number][] = [];
  function Creator() {
    const player = usePlayer();
    const creator = useCharacterCreator(definition, { enabled: true, onComplete: v => confirmed.push([player.id, v.value]) });
    controls.set(player.id, creator);
    return null;
  }
  const alice = world.player(1), bob = world.player(2);
  let first = rootOf(world);
  first.openFor(alice, <Creator />);
  first.openFor(bob, <Creator />);
  controls.get(1)!.fields[0].next();
  assert.equal(controls.get(1)!.selection.id, 'red-bare');
  assert.equal(controls.get(2)!.selection.id, 'blue-bare');
  // There is no red cap: cycling hats must not invent that appearance.
  controls.get(1)!.fields[1].next();
  assert.equal(controls.get(1)!.selection.id, 'red-bare');
  const abandoned = controls.get(1)!;
  first.unmount();
  abandoned.confirm();
  assert.deepEqual(confirmed, []);
  first = rootOf(world);
  definition = defineCharacterCreator({ ...catalogue(), variants: [...catalogue().variants].reverse() });
  first.openFor(alice, <Creator />);
  const restored = controls.get(1)!;
  assert.equal(restored.selection.id, 'red-bare');
  restored.confirm();
  restored.confirm();
  restored.randomize();
  assert.deepEqual(confirmed, [[1, 20]]);
  assert.equal(controls.get(1)!.active, false);
  assert.deepEqual(alice.state.get('test.character'), { variantId: 'red-bare', complete: true });
  first.unmount();
  first = rootOf(world);
  first.openFor(alice, <Creator />);
  assert.equal(controls.get(1)!.active, false, 'completion survives a fresh mount');
  first.unmount();
});

test('disabled existing players are untouched and deleted variants fall back safely', () => {
  const world = createFakeWorld(), player = world.player(1);
  let root = rootOf(world);
  let control!: ReturnType<typeof useCharacterCreator<number>>;
  function Creator({ enabled }: { enabled: boolean }) {
    control = useCharacterCreator(catalogue(), { enabled, onComplete: () => {} });
    return null;
  }
  root.openFor(player, <Creator enabled={false} />);
  control.fields[0].next(); control.randomize(); control.confirm();
  assert.equal(player.state.get('test.character'), undefined);
  root.unmount();
  root = rootOf(world);
  player.state.set('test.character', { variantId: 'deleted', complete: false });
  root.openFor(player, <Creator enabled />);
  assert.equal(control.selection.id, 'blue-bare');
  control.confirm();
  assert.deepEqual(player.state.get('test.character'), { variantId: 'blue-bare', complete: true });
  root.unmount();
});

test('invalid catalogues fail at authoring time', () => {
  const valid = catalogue();
  assert.throws(() => defineCharacterCreator({ ...valid, variants: [] }));
  assert.throws(() => defineCharacterCreator({ ...valid, fields: [...valid.fields, valid.fields[0]] }));
  assert.throws(() => defineCharacterCreator({ ...valid, variants: [...valid.variants, valid.variants[0]] }));
  assert.throws(() => defineCharacterCreator({ ...valid, defaultVariant: 'missing' }));
  assert.throws(() => defineCharacterCreator({ ...valid, variants: [{ id: 'bad', choices: { colour: 'red' }, value: 0 }] }));
});

test('migration seeds only a new draft, randomization stays in the catalogue, and failed confirmation can retry', () => {
  const world = createFakeWorld(), player = world.player(1), definition = catalogue();
  let root = rootOf(world), control!: ReturnType<typeof useCharacterCreator<number>>;
  let fail = true, calls = 0;
  function Creator({ initialVariant }: { initialVariant: string }) {
    control = useCharacterCreator(definition, { enabled: true, initialVariant, onComplete: () => {
      calls++;
      control.confirm(); // Reentrant confirmation must not recurse or apply twice.
      if (fail) throw new Error('try again');
    } });
    return null;
  }
  root.openFor(player, <Creator initialVariant="blue-cap" />);
  assert.equal(control.selection.id, 'blue-cap');
  control.randomize();
  assert.ok(definition.variants.some(v => v.id === control.selection.id));
  const savedId = control.selection.id;
  root.unmount();
  root = rootOf(world);
  root.openFor(player, <Creator initialVariant="ignored" />);
  assert.equal(control.selection.id, savedId);
  assert.throws(() => control.confirm(), /try again/);
  assert.equal(control.active, true);
  fail = false;
  control.confirm();
  assert.equal(control.active, false);
  assert.equal(calls, 2);
  root.unmount();
});

test('fields list their existing options and choose one directly', () => {
  const world = createFakeWorld(), player = world.player(1);
  const root = rootOf(world);
  let control!: ReturnType<typeof useCharacterCreator<number>>;
  function Creator() {
    control = useCharacterCreator(catalogue(), { enabled: true, onComplete: () => {} });
    return null;
  }
  root.openFor(player, <Creator />);
  assert.deepEqual(control.fields[0].options, ['blue', 'red']);
  assert.deepEqual(control.fields[1].options, ['none', 'cap']);
  control.fields[1].choose('cap');
  assert.equal(control.selection.id, 'blue-cap');
  // With a cap there is no red: red is not offered, and choosing it changes nothing.
  assert.deepEqual(control.fields[0].options, ['blue']);
  control.fields[0].choose('red');
  assert.equal(control.selection.id, 'blue-cap');
  control.fields[1].choose('none');
  control.fields[0].choose('red');
  assert.equal(control.selection.id, 'red-bare');
  control.fields[0].choose('green');
  assert.equal(control.selection.id, 'red-bare');
  root.unmount();
});
