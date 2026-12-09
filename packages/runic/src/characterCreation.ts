import { useRef } from 'react';
import { useEngine, usePlayerRef, usePlayerState } from './scope';

export type CharacterVariant<T> = {
  /** Stable identity, independent of catalogue order. */
  id: string;
  choices: Readonly<Record<string, string>>;
  value: T;
};
export type CharacterCreator<T> = {
  /** A game-owned, namespaced persistence key. */
  id: string;
  fields: readonly { id: string; label: string }[];
  variants: readonly CharacterVariant<T>[];
  defaultVariant?: string;
};

/** A finite catalogue can represent baked bodies, equipment sets, or generated appearances.
 * Games retain responsibility for models and applying the selected value. */
export function defineCharacterCreator<T>(definition: CharacterCreator<T>): CharacterCreator<T> {
  if (!definition.id || !definition.fields.length || !definition.variants.length)
    throw new Error('A character creator needs an id, fields and variants');
  const fields = definition.fields.map(f => f.id);
  if (fields.some(id => !id) || new Set(fields).size !== fields.length)
    throw new Error('Character creator field ids must be unique and nonempty');
  const ids = new Set<string>(), combinations = new Set<string>();
  for (const variant of definition.variants) {
    if (!variant.id || ids.has(variant.id)) throw new Error('Character variant ids must be unique and nonempty');
    ids.add(variant.id);
    if (Object.keys(variant.choices).length !== fields.length || fields.some(id => !variant.choices[id]))
      throw new Error(`Character variant ${variant.id} must specify every declared field`);
    const key = JSON.stringify(fields.map(id => variant.choices[id]));
    if (combinations.has(key)) throw new Error('Character variants must have distinct choices');
    combinations.add(key);
  }
  if (definition.defaultVariant && !ids.has(definition.defaultVariant))
    throw new Error('Unknown default character variant');
  return definition;
}

type CreationState = { variantId: string; complete: boolean };
export type CharacterCreationOptions<T> = {
  /** Opt in new players explicitly; do not force existing saves through onboarding. */
  enabled: boolean;
  /** Optional migration from an earlier game-specific draft. Used only before a saved draft exists. */
  initialVariant?: string;
  onComplete: (variant: CharacterVariant<T>) => void;
};

/** Per-player, persistent onboarding. Only server-authored catalogue values reach onComplete.
 * Confirmation is one-shot, and callbacks from a closed/unmounted creator cannot change it. */
export function useCharacterCreator<T>(definition: CharacterCreator<T>, options: CharacterCreationOptions<T>) {
  const initial: CreationState = { variantId: options.initialVariant ?? definition.defaultVariant ?? definition.variants[0].id, complete: false };
  const [saved, setSaved] = usePlayerState(definition.id, initial);
  const savedRef = usePlayerRef(definition.id, initial);
  const current = useRef({ definition, options });
  const mounted = useRef(true), confirming = useRef(false);
  useEngine(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  current.current = { definition, options };
  const resolve = (id: string) => definition.variants.find(v => v.id === id)
    ?? definition.variants.find(v => v.id === definition.defaultVariant) ?? definition.variants[0];
  const selection = resolve(saved.variantId);
  const active = options.enabled && !saved.complete;
  const canEdit = () => mounted.current && !confirming.current && current.current.definition === definition && current.current.options.enabled && !savedRef.current.complete;
  const select = (variant: CharacterVariant<T>) => {
    if (canEdit()) setSaved({ variantId: variant.id, complete: false });
  };
  // A constrained catalogue only offers combinations that actually exist: the variants that keep
  // every other field as chosen.
  const compatibleWith = (selected: CharacterVariant<T>, fieldId: string) => definition.variants.filter(v =>
    definition.fields.every(other => other.id === fieldId || v.choices[other.id] === selected.choices[other.id]));
  const fields = definition.fields.map(field => ({
    ...field, value: selection.choices[field.id],
    /** This field's values that exist with the other current choices, in catalogue order. */
    options: [...new Set(compatibleWith(selection, field.id).map(v => v.choices[field.id]))],
    next: () => {
      if (!canEdit()) return;
      const selected = resolve(savedRef.current.variantId);
      const compatible = compatibleWith(selected, field.id);
      select(compatible[(compatible.findIndex(v => v.id === selected.id) + 1) % compatible.length]);
    },
    /** Pick one of `options` directly; a value that does not exist with the other choices is ignored. */
    choose: (value: string) => {
      if (!canEdit()) return;
      const chosen = compatibleWith(resolve(savedRef.current.variantId), field.id).find(v => v.choices[field.id] === value);
      if (chosen) select(chosen);
    },
  }));
  return {
    active, selection, fields,
    randomize: () => {
      if (canEdit()) select(definition.variants[Math.floor(Math.random() * definition.variants.length)]);
    },
    confirm: () => {
      if (!canEdit()) return;
      const chosen = resolve(savedRef.current.variantId);
      confirming.current = true;
      try {
        current.current.options.onComplete(chosen);
        setSaved({ variantId: chosen.id, complete: true });
      } finally { confirming.current = false; }
    },
  };
}
