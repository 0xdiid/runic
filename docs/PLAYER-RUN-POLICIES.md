# Ordinary running permission

A game may supply `canPlayerRun(player): boolean | undefined`. It is a protected
read-only gamemode policy, evaluated after player queues and path continuation,
before movement reservations and ordinary movement. Missing hooks, `undefined`
and `true` retain the ordinary run request/energy rules. `false`, invalid values,
exceptions, asynchronous answers or attempted effects limit that tick to the
configured walking speed. SDK validation occurs before JSON serialization, so
non-finite numbers cannot become an absent answer.

Refusal changes neither the run toggle, queued run intent nor route. Existing
paths, fresh run requests and scripted ordinary paths all walk while refused;
restoring permission lets their requested running resume. Reservation planning
uses the same decision as movement, and energy depends on the actual steps.
A checkpoint retains the path, preference and game-owned policy state; the
permission is reevaluated after recovery. Scripted forced movement and explicit
relocation retain their separate authority. `resolveRequestedRun` remains the
request/energy helper; this policy gates the final native movement step.

No game IDs, locations or transformed-body semantics are in the framework.
OSRS uses this hook for the two classic zombie-monkey forms. Its other greegree
rules live in the OSRS adapter.
