import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

// A game's sizes live in its own kit, read from its rules.
test('the generic kit declares no OSRS equipment slots or sizes', () => {
  const kit = readFileSync(join(root, 'packages/kit/src/constants.ts'), 'utf8');
  const sizes = ['EquipmentSlot', 'INVENTORY_SLOT_COUNT', 'DEFAULT_BANK_CAPACITY', 'RUN_ENERGY_MAX', 'ACTIVE_COMBAT_TIMER_TICKS'];
  for (const name of sizes) assert.doesNotMatch(kit, new RegExp(`export const ${name}\\b`), `${name} is OSRS's`);
});
