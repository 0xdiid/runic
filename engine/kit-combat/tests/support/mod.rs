//! The OSRS constants the fixtures were recorded with (the OSRS game's rules.json `constants.combat`);
//! the crate's own defaults are zero.
#![allow(dead_code)]

use kit_combat::*;

/// OSRS ammo recovery with no Ava's device (the OSRS game's `ammoData.getAmmoTable().unequipped`).
pub const UNEQUIPPED_AMMO: AmmoRecovery = AmmoRecovery {
    save: 0.0,
    drop: 0.8,
};

pub fn constants() -> CombatConstants {
    CombatConstants {
        player_level_bonus: 8,
        npc_level_bonus: 9,
        protection_from_npc: 0.0,
        protection_from_player: 0.6,
        xp: XpRates {
            hitpoints: 1.33,
            single: 4.0,
            shared: 1.33,
            longrange: 2.0,
            magic: 2.0,
            magic_defence: 1.0,
        },
        aggression: AggressionRules {
            timer_ticks: 1000,
            tolerance_radius: 10,
            safe_level_cap: 63,
            safe_level_ratio: 2,
        },
        poison: PoisonRules {
            poison_interval: 30,
            venom_interval: 30,
        },
        burn: BurnRules {
            interval: 4,
            damage: 1,
            hits: 10,
            max_stacks: 5,
            independent_stacks: false,
            damage_type: Some(AttackType::Ranged),
        },
        npc_retreat_range: 18,
        npc_chase_range: 32,
        spell_range: 10,
        autocast_speed: 5,
    }
}

pub fn rules() -> Rules {
    Rules {
        constants: constants(),
        ..Rules::default()
    }
}

pub fn world() -> CombatWorld {
    CombatWorld {
        rules: rules(),
        ..CombatWorld::default()
    }
}
