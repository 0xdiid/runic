//! The engine's provider contract: every pack function the engine calls, by section and member.
//! A pack registers them with `hooks.setEngineProviders` (wire: `hooks.provider [section,
//! object]`); each section is optional and a missing member turns its feature off. The kit
//! declares the same table in `packages/kit/engine-providers.json`, and the pack build checks a
//! pack against it.

use crate::world::World;

/// Bumped when a member is added, renamed or changes its arguments.
pub const VERSION: u32 = 4;

/// One engine provider member: `section.member(args)`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Provider {
    pub section: &'static str,
    pub member: &'static str,
}

const fn p(section: &'static str, member: &'static str) -> Provider {
    Provider { section, member }
}

/// `() -> Spell[]`
pub const SPELLS_ALL: Provider = p("spells", "all");
/// `()`: runs once before `all`.
pub const SPELLS_INIT: Provider = p("spells", "init");
/// `(spellId) -> number`
pub const SPELLS_BASE_XP: Provider = p("spells", "baseXp");
/// `() -> BuiltInSpell[]`: weapons with a built-in spell.
pub const SPELLS_POWERED_STAVES: Provider = p("spells", "poweredStaves");
/// `() -> AreaBonus[]`
pub const SPELLS_AREA_BONUSES: Provider = p("spells", "areaBonuses");
/// Read-only. `(detached launch actor, spellId, base) -> percent`
pub const SPELLS_DEBUFF_PERCENT: Provider = p("spells", "debuffPercent");
/// `(projectileId) -> params`
pub const PROJECTILES_PARAMS: Provider = p("projectiles", "params");
pub const RUNES_COSTS: Provider = p("runes", "costs");
/// SDK read-only bulk quote optimization; never used for payment.
pub const RUNES_COST_BATCH_SIZE: Provider = p("runes", "costBatchSize");
pub const RUNES_SUBSTITUTIONS: Provider = p("runes", "substitutions");
pub const RUNES_COMBINATIONS: Provider = p("runes", "combinations");
pub const RUNES_EXTRA_SOURCES: Provider = p("runes", "extraSources");
/// `(player) -> {itemId, quantity}[]`
pub const RUNES_SUPPLIES: Provider = p("runes", "supplies");
/// `(worn) -> runeId[]`
pub const RUNES_NEGATED: Provider = p("runes", "negated");
/// `(player, worn) -> worn`
pub const RUNES_FILTER_WORN: Provider = p("runes", "filterWorn");
/// `(snapshot, {weaponId}) -> PaymentPlan | false`
pub const RUNES_PLAN_POWERED_PAYMENT: Provider = p("runes", "planPoweredPayment");
/// `(snapshot, {spellId, againstPlayer, bill}) -> PaymentPlan | false`
pub const RUNES_PLAN_PAYMENT: Provider = p("runes", "planPayment");
/// `(player, spellId) -> chance`
pub const RUNES_SAVE_CHANCE: Provider = p("runes", "saveChance");
/// Hot. `(player, weaponId) -> charges`
pub const RUNES_POWERED_CHARGES: Provider = p("runes", "poweredCharges");
/// `() -> CombatProfile[]`
pub const WEAPONS_PROFILES: Provider = p("weapons", "profiles");
/// `() -> AmmoTable`
pub const AMMO_TABLE: Provider = p("ammo", "table");
/// `() -> Prayer[]`
pub const PRAYERS_ALL: Provider = p("prayers", "all");
/// `() -> BonusSet[]`
pub const PRAYERS_BONUS_SETS: Provider = p("prayers", "bonusSets");
/// `() -> Special[]`
pub const SPECIALS_ALL: Provider = p("specials", "all");
/// Hot, read by rulesets. `(player, npc) -> boolean`
pub const COMBAT_IS_TASK_TARGET: Provider = p("combat", "isTaskTarget");
/// Hot, read by rulesets. `(player, spellId) -> number`
pub const COMBAT_SPELL_BASE_DAMAGE_BONUS: Provider = p("combat", "spellBaseDamageBonus");

/// Every member the engine and its rulesets read.
pub const ALL: &[Provider] = &[
    SPELLS_ALL,
    SPELLS_INIT,
    SPELLS_BASE_XP,
    SPELLS_POWERED_STAVES,
    SPELLS_AREA_BONUSES,
    SPELLS_DEBUFF_PERCENT,
    PROJECTILES_PARAMS,
    RUNES_COSTS,
    RUNES_COST_BATCH_SIZE,
    RUNES_SUBSTITUTIONS,
    RUNES_COMBINATIONS,
    RUNES_EXTRA_SOURCES,
    RUNES_SUPPLIES,
    RUNES_NEGATED,
    RUNES_FILTER_WORN,
    RUNES_PLAN_PAYMENT,
    RUNES_PLAN_POWERED_PAYMENT,
    RUNES_SAVE_CHANCE,
    RUNES_POWERED_CHARGES,
    WEAPONS_PROFILES,
    AMMO_TABLE,
    PRAYERS_ALL,
    PRAYERS_BONUS_SETS,
    SPECIALS_ALL,
    COMBAT_IS_TASK_TARGET,
    COMBAT_SPELL_BASE_DAMAGE_BONUS,
];

fn handle(world: &World, key: &str, name: &str) -> Option<u32> {
    let f = world.content.hooks.get(key)?.get(name)?.get("$fn")?;
    f.as_u64().and_then(|f| u32::try_from(f).ok())
}

/// The pack's function for `p`.
pub fn member(world: &World, p: Provider) -> Option<u32> {
    handle(world, &format!("provider.{}", p.section), p.member)
}

/// A gamemode hook's function.
pub fn gamemode_hook(world: &World, name: &str) -> Option<u32> {
    handle(world, "hooks.gamemode", name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_unique() {
        let mut seen = std::collections::BTreeSet::new();
        for p in ALL {
            assert!(seen.insert((p.section, p.member)), "{p:?}");
        }
    }

    fn sources(dir: &std::path::Path, out: &mut String) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                sources(&path, out);
            } else if path.extension().is_some_and(|e| e == "rs") {
                out.push_str(&std::fs::read_to_string(&path).unwrap());
            }
        }
    }

    #[test]
    fn the_kit_names_the_state_keys_the_engine_reads() {
        let text = include_str!("../../../packages/kit/host-methods.json");
        let v: serde_json::Value = serde_json::from_str(text).unwrap();
        assert_eq!(
            v["engineStateKeys"]["pendingXpGrants"],
            crate::dispatch::PENDING_XP_GRANTS
        );
    }

    #[test]
    fn the_kit_bounds_keys_as_the_engine_does() {
        let text = include_str!("../../../packages/kit/host-methods.json");
        let v: serde_json::Value = serde_json::from_str(text).unwrap();
        assert_eq!(v["limits"]["keyUnits"], kit_core::MAX_KEY_UNITS);
    }

    /// The kit's `gamemodeHooks` are the hooks the engine reads: every name passed to
    /// `gamemode_hook` is declared, and every declared name is read somewhere in this crate.
    #[test]
    fn the_kit_declares_exactly_the_gamemode_hooks_the_engine_reads() {
        let text = include_str!("../../../packages/kit/host-methods.json");
        let v: serde_json::Value = serde_json::from_str(text).unwrap();
        let declared: std::collections::BTreeSet<&str> = (v["gamemodeHooks"].as_array().unwrap())
            .iter()
            .map(|h| h.as_str().unwrap())
            .collect();
        let mut src = String::new();
        sources(
            &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
            &mut src,
        );
        for call in src.split("gamemode_hook(world, \"").skip(1) {
            let name = &call[..call.find('"').unwrap()];
            assert!(
                declared.contains(name),
                "the engine reads {name}, which GamemodeHooks lacks"
            );
        }
        for name in declared {
            assert!(
                src.contains(&format!("\"{name}\"")),
                "the engine never reads the gamemode hook {name}"
            );
        }
    }

    /// The kit's generated table declares every member the engine reads, at this version.
    #[test]
    fn the_kit_declares_every_engine_member() {
        let text = include_str!("../../../packages/kit/engine-providers.json");
        let v: serde_json::Value = serde_json::from_str(text).unwrap();
        assert_eq!(v["version"], VERSION);
        for p in ALL {
            assert!(
                v["providers"][p.section][p.member].is_object(),
                "packages/kit/engine-providers.json lacks {}.{}",
                p.section,
                p.member
            );
        }
    }
}
