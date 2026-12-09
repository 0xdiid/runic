# Owned actor lifetime after lazy scope entry

A conditional owned NPC could spawn on area entry and immediately disappear
before the callback returned. Logging in inside the same area worked. This was
a generic Runic probe-lifetime bug, exposed by Demon Slayer's Aris actor during
elite clue acceptance.

A dispatch re-matches the player's scope before invoking the binding. Entering
an area can select an eager variant that owns an actor, while the binding that
fired still belongs to the original outside probe. `fired` had cached that
original probe as sufficient evidence for releasing the scope. If the handler
then made no host writes, the stamp optimization trusted the cached result and
released the newly mounted tree, disposing its actor.

The dispatch now verifies that the firing probe still fits the player's current
state before caching it as releasable. A mismatch clears that cached result.
This preserves the actor's scope; leaving the area still disposes the actor.
Binding-only scopes retain the existing shared-read/stamp optimization. No game
IDs, quest rules, actor types or new framework API are involved.

The SDK-backed regression test uses a real kit transport and host stamps. It
checks an initially shared outside scope, retained ownership after entry and a
second read-only dispatch, cleanup on exit, a second entry and cleanup on root
unmount. It checks the live actor set, since checking spawn calls alone would
miss immediate disposal. The existing read/write dispatch-count test also
passes. Native OSRS acceptance exercises the actual zone callback, quest actor
and clue exchange rather than supplying a substitute NPC.

Validation: all 463 Runic tests and the Runic TypeScript check pass.
