# Large actor movement and path validation

Native movement now checks the entering perimeter of actors larger than one
tile, using the same side and corner masks as the multi-tile pathfinder. A
single-tile mover retains its existing checks. Source and destination geometry
must be loaded for the entire footprint, and solid destination tiles still
refuse movement.

Previously the movement validator applied single-tile diagonal checks to every
body tile. That also checked trailing edges that the actor was leaving behind.
A two-tile actor turning away from a wall could have a legal path returned by
the search, then fail `find_path_steps` with `TraceBlocked`. Repeated content
movement requests could stall until unrelated roaming or recovery moved it.
The Ape Atoll prison patrol exposed this disagreement; the fix has no game IDs,
coordinates or quest behavior.

The new geometry tests use abstract wall ends and sizes 2–4. They prove that a
turn away from a trailing wall reaches the native movement frame, while moving
through the wall, entering blocked corners/solid tiles or leaving loaded
geometry still refuses.

The frozen TypeScript world fixture remains the reference for collision,
turn-point routes, single-tile movement and unchanged larger routes. Formerly
rejected large-actor traces are checked against an expansion of the independently
recorded turn points. Three reviewed NPC-step changes retain their original
`step` and record the corrected expectation as `perimeterStep` in `world.json`.

The 300-tick seeded roaming regression also retains its original recording.
`engine/fixtures/movement-perimeter.json` freezes the 151 changed native frames
under the corrected rules; unchanged frames still use `movement.json`. This is
a native regression snapshot, not an independently captured retail trace. The
hand-authored geometry tests establish the intended behavior separately from
the snapshot. Player movement, overlays, NPC scopes, recovery, relative planes,
scene construction and the simulator unit suite are also checked.

The [simulator replay follow-up](SIM-PERIMETER-REPLAY.md) isolates the four downstream historical replay failures to this same correction. Original TypeScript recordings remain immutable; explicit native expectations cover only the resulting differences, with original-file hashes and legacy-value anchors. This restores deterministic regression coverage without restoring the former movement bug or claiming an independent retail capture.
