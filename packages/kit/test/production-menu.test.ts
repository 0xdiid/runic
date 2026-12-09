// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProductionMenu } from '../src/productionMenu';

test('production menu freezes offers and validates requests before consuming a selection', () => {
  const choices = [{ id: 'seat', label: 'Seat', max: 8 }, { id: 'table', label: 'Table', max: 0 }];
  const menu = createProductionMenu(choices, { max: 5, maxRequest: 100 });
  choices[0].max = 99;
  assert.deepEqual(menu.choices, [{ id: 'seat', label: 'Seat', max: 5 }]);
  for (const quantity of [0, -1, 1.5, NaN, 101]) assert.equal(menu.select('seat', quantity), undefined);
  assert.equal(menu.select('table', 1), undefined);
  assert.equal(menu.select('seat', 1, 0), undefined);
  assert.equal(menu.status, 'open');
  assert.deepEqual(menu.select('seat', 50, 3), { id: 'seat', quantity: 3 });
  assert.equal(menu.select('seat', 1), undefined);
  assert.equal(menu.close(), false);
});

test('production menu rejects ambiguous definitions and invalidates closed offers', () => {
  assert.throws(() => createProductionMenu([{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }]));
  assert.throws(() => createProductionMenu([{ id: 'a', label: 'A', max: -1 }]));
  const menu = createProductionMenu([{ id: 'a', label: 'A' }]);
  assert.equal(menu.close(), true);
  assert.equal(menu.close(), false);
  assert.equal(menu.select('a', 1), undefined);
});
