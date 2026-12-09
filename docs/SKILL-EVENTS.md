# XP and level-up events

Content XP (`skills.addXp` and `skills.grantXpTotal`), non-combat spell XP and
native combat XP use one mutation/event path. Each award publishes changed
skill data and emits the following deferred events, in order when applicable:

1. `skill:xpGain`: player, skill ID, actual XP gained, total XP and source.
2. `skill:levelUp`: player, skill ID, old real level and new real level.
3. `combat:levelUp`: player, old combat level and new combat level.

Combat level comes from the game's `WorldRules::combat_level` before and after
the award. Runic assigns no skill combination or combat formula itself. A skill
increase that leaves the game's combat level unchanged emits no combat event.
Zero/capped awards emit no XP or level events when values do not change. A
multi-level award emits one event with the old and final level, rather than one
per crossed level. Each event carries the tick of the award.

Subscribers retain the event bus's priority and subscription ordering. Events
are deferred until the native mutation returns, so subscribers see the committed
award. Existing cumulative-grant receipts suppress the entire mutation/event
path on retry. Native combat retains its account/lifetime validation, award
policy and per-award truncation to tenths before entering this path. Notifications
follow the existing XP award order (including Hitpoints before attack XP);
launches, misses and later ticks do not manufacture an additional award.

Previously native combat changed skills directly without emitting the SDK XP
or level events, and the SDK award path omitted `combat:levelUp`. Content such
as level-up displays could consequently miss legitimate progression.

Acceptance covers a synthetic game's combat-level formula, multi-level awards,
unrelated skill levels, zero awards and cumulative receipt retries. A real native
combat impact crosses both a skill and combat-level boundary, emits the expected
source/player/tick payloads, and does not replay those events on the next tick.
Game-specific display variables and eligibility policy remain in content.
