import { useRef } from 'react';
import { deepEqual } from '@runic/kit/runtime';
import { createProductionMenu, type ProductionChoice, type ProductionMenu, type ProductionMenuPolicy } from '@runic/kit/productionMenu';
import { useEngine } from './scope';

/** Keep equivalent renders on the same menu. Replacing choices or unmounting
 * invalidates old callbacks, including callbacks already captured by a client. */
export function useProductionMenu(choices: readonly ProductionChoice[], policy: ProductionMenuPolicy = {}): ProductionMenu {
  const definition = { choices: choices.map(({ id, label, max }) => ({ id, label, max })),
    policy: { max: policy.max, maxRequest: policy.maxRequest } };
  const current = useRef<{ definition: typeof definition; menu: ProductionMenu } | undefined>(undefined);
  if (!current.current || !deepEqual(current.current.definition, definition)) {
    current.current?.menu.close();
    current.current = { definition, menu: createProductionMenu(definition.choices, definition.policy) };
  }
  const menu = current.current.menu;
  useEngine(() => () => { menu.close(); }, [menu]);
  return menu;
}
