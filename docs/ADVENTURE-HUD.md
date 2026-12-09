# Adventure HUD presentation contracts

CLI-33 is implemented by `AdventureHudView` and `AdventureHudEnvelope` in `packages/protocol/adventureHud.ts`, the kit's `createAdventureHud` controller, Runic's `useAdventureHud`, and the shared client renderer. The pack authors presentation data and action handlers. The client renders it without knowing game page names, quest IDs, item rules, combat rules or onboarding steps.

## Authoring and transport

A game selects its interface groups and one snapshot text component in `game.json`:

```json
{"client":{"adventureHud":{"groups":[943],"component":7}}}
```

Those numbers are pack bindings, not reserved shared-client component IDs. Compile a text component at that address using `compileWidgetGroup`, attach its interface with the normal Runic interface rune, and publish the hook's string there. The pack must export the shared custom intent schema so the engine accepts its wire shape:

```tsx
import {adventureHudIntent, type AdventureHudView} from '@runic/protocol/adventureHud';
import {useAdventureHud} from '@runic/runic';

export const customIntents = () => [adventureHudIntent];

function Hud() {
    const view: AdventureHudView = /* game-authored view */;
    const handlers = /* one callback per declared action ID */;
    const snapshot = useAdventureHud(view, handlers, /* optional semantic target key */ '');
    return <interface group={943} slot={(548 << 16) | 18} type={1}>
        <component at={7} text={snapshot}/>
    </interface>;
}
```

`packages/kit/src/testing/hudSalvage.ts` (`@runic/kit/testing`) supplies a complete independent model; a fixture pack in the OSRS game's engine tests (`hud-pack.tsx`) supplies its mounted, native-tested handlers. Neither imports a game's content. Non-React packs can use `createAdventureHud(registry)` directly, publish into their chosen widget, refresh after actions, and call `close(player, owner)` on teardown and `dispose()` when retiring the controller. Use one controller and one active HUD owner per player. Owner-checked close cannot retire a replacement owner's offer.

The existing widget text transport carries `{revision, view}`. The client reads only the configured component in an attached configured group. Closing the interface removes the rendered HUD; malformed or unsupported snapshots fail closed. The existing custom-intent transport carries `{name:'adventure_hud_action', fields:{revision, action}}`. There is no new engine message variant and no numeric button-to-page table.

## Shared surfaces

- **Identity and location:** authored name, subtitle, progress percentage, detail, icon, optional identity action and location labels.
- **Navigation:** authored action IDs, labels, icons, optional single-character shortcuts, active and disabled state. The renderer provides keyboard handling and skips it during modal screens, native menus and text input.
- **Tracker and onboarding:** authored label, title, detail, optional action and dismiss action. A modal snapshot hides surrounding controls; onboarding rules and completion remain in the game. Character creation supplies an atlas, dimensions and selected cell through the panel preview, alongside ordinary declared choices. See [character creation](CHARACTER-CREATION.md).
- **Panels:** typed `text`, `dialogue`, `inventory`, `encounter` and `creator` presentation kinds, with authored titles, descriptions, notices, prose, choices, close action and pagination. Optional quest-state tags style choices without interpreting their labels. Dialogue paragraph stepping is local presentation; actual choices are server actions.
- **Inventory:** declared capacity, entries, quantity, action, tools and copy. Entries can supply image assets or native item IDs for sprite rendering. A six-cell cargo hold needs neither a 28-slot inventory assumption nor slot-number action IDs. Inventory contents, capacity policy and item behavior remain server-owned.
- **Encounter:** named participants/meters, resource labels and ranges, status, hint, feedback and prose. Resources choose continuous meters or discrete pips. The renderer does not infer victory, costs, turn order or eligibility.
- **Feedback and chat:** authored hint, help, toast, channel label and placeholder. Chat uses the existing chat transport. Local chat/tracker expansion, dialogue passage position and toast dismissal do not mutate game state.

Labels and assets live in the pack. Built-in icons are optional presentation vocabulary with a generic fallback. Pack-defined item images and portrait atlases do not require adding game code to the renderer. Games can continue using their own interfaces instead of this skin.

## Action ownership and recovery

Every offered action, including disabled actions, must have exactly one handler; extra handlers and missing handlers reject the declaration. An action ID may occur in multiple places only with an identical definition. IDs identify offers, not client commands to arbitrary game functions.

The server keeps the current offer per player, bound to the player's session, owner and revision. It checks that the requested action exists, is enabled and belongs to the current revision/session, consumes the offer before invoking the callback, and requests a fresh render afterward, including when a callback throws. Repeated, forged, hidden, disabled, cross-player, stale and retired-owner submissions cannot invoke handlers.

Equivalent renders retain the revision while updating callback closures. Changed presentation or the hook's `bindingKey` replaces it. Use `bindingKey` when identical visible text/actions refer to a different semantic target or stage. If another player changes a shared board, clients must observe the new offer before submitting another choice; the old board's choice is rejected.

The saved `runic.hudRevision` sequence and engine session identity keep revisions fresh through reconnect and content-epoch reattachment. Runic probe renders do not publish offers or register handlers. Scope teardown/logout closes the owner. This guards action dispatch, **not business transactions**: handlers must still check live range, ownership, resources and eligibility and use the existing durable transaction APIs for rewards. A fresh offer can legitimately repeat an action; once-only rewards remain a game/domain responsibility.

## Validation and migration

The envelope limit is 262,144 serialized characters; text fields are bounded to 4,096 characters. Action lists are bounded to 128 entries, IDs to 128 restricted characters, and inventory capacity to 256. Progress is finite and within 0–100; quantities are positive integers. Assets reject executable/protocol-relative URLs, control characters and unsafe CSS URL delimiters. Atlas dimensions are 1–64 and the selected cell must exist. Navigation shortcuts must be unique ignoring case.

Encounter limits are 16 participants, 16 resources and 65,536 serialized characters. Meter values must be finite and within a positive maximum. Pips require integers and at most 32 nodes; larger/fractional ranges use meters. These are presentation bounds, not simulation limits. Unknown versions or malformed nested models render nothing rather than inventing game state.

A game declares its groups and component, exports the shared intent and authors all its page/navigation, inventory, onboarding, tracker and encounter models. Build and deploy the client, pack and widget cache together.

## Acceptance evidence

- `apps/client/tests/adventure-hud.test.tsx`: the independent salvage game uses group 943/component 7, renders dialogue, six-cell inventory, tracker, navigation and a three-participant encounter with fractional battery/signal and eight probes, and rejects malformed models and unavailable actions.
- `packages/runic/test/adventure-hud.test.tsx`: session and player isolation, single-use dispatch, semantic-target replacement, owner-safe teardown, persistent revision sequences, probe safety and mounted action-driven rerendering.
- The OSRS game's engine tests (`kit.rs`), `independent_hud_game_validates_actions_and_recovers_with_fresh_offers`: actual widget packets and schema-validated custom intents, live eligibility checks, duplicate reward requests, disabled/hidden/cross-player rejection and fresh sandbox reattachment from a checkpoint.

This closes the HUD extraction. The broader third-game quest/resource/recipe/cooperative acceptance gate remains TST-22 in [BACKLOG.md](BACKLOG.md); the HUD fixture does not claim to close it.
