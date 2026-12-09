# Character creation

Runic provides a server-owned character-creation flow with `defineCharacterCreator` and `useCharacterCreator`. Games supply the catalogue, labels, artwork and application behavior. The API does not require a particular species, equipment-based bodies or a particular login screen.

```tsx
const creatorDefinition = defineCharacterCreator({
  id: 'my-game.character-creation',
  fields: [{ id: 'colour', label: 'Colour' }],
  variants: [
    { id: 'blue', choices: { colour: 'Blue' }, value: { body: 100 } },
    { id: 'red', choices: { colour: 'Red' }, value: { body: 101 } },
  ],
});

function NewCharacter() {
  const [story, setStory] = usePlayerState('my-game.story', { needsCharacter: true, body: 100 });
  const creator = useCharacterCreator(creatorDefinition, {
    enabled: story.needsCharacter,
    onComplete: ({ value }) => setStory({ needsCharacter: false, body: value.body }),
  });
  // Bind creator.fields[].next, creator.randomize and creator.confirm to authored
  // widget actions. creator.selection.value is the current preview/application data.
  // Show onboarding while creator.active; otherwise show the normal game UI.
  return null;
}
```

Define catalogues outside the component. IDs are persistent identities: reordering a catalogue does not alter an unfinished character. Every variant must specify exactly the declared fields, with nonempty string choices. Duplicate IDs and duplicate combinations fail at definition time. Cycling a field preserves all other fields and only visits combinations present in the catalogue. Randomization chooses among the authored variants. If a saved variant is removed, the creator falls back to the declared default or first variant.

The hook saves `{ variantId, complete }` under the definition’s namespaced `id` using player state. Drafts and completion survive reconnects and content reloads. Confirmation invokes `onComplete` once for the current catalogue value; stale callbacks cannot edit completed or unmounted creators. An exception from `onComplete` leaves creation unfinished. Keep that callback limited to the game’s synchronous state update, and use the existing transaction APIs for inventory or other resource effects.

The game explicitly opts players in with `enabled`. When adding creation to an existing game, preserve old saves: opt in only players whose creation flag is explicitly `false`, and have the login handler write that flag for fresh characters. `initialVariant` supports migrating an earlier game-specific draft and is ignored once the Runic draft exists. The game also gates story actions until confirmation. The hook itself does not block movement, interactions, or authentication.

## Adventure HUD presentation

The [typed adventure HUD](ADVENTURE-HUD.md) renders a panel with `kind: "creator"`. The game supplies its title, description and named actions, plus `preview: {src, columns, rows, index}` with the selected zero-based portrait index. Set `modal: true` to present creation without surrounding controls. A game can keep its atlas declaration in the game manifest and copy it into this typed preview:

```json
{
  "client": {
    "adventureHud": {
      "groups": [930, 932],
      "component": 85,
      "portrait": "ui/portrait.png",
      "creatorPortraits": {
        "src": "ui/character-portraits.png",
        "columns": 8,
        "rows": 9
      }
    }
  }
}
```

The client serves and bundles the declared atlas. Cells are square, ordered left to right, then top to bottom. The HUD has no knowledge of the catalogue’s species, number of variants, or model IDs. Other games can render their own widgets using the same hook without using this HUD.
