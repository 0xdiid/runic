//! Combat vocabulary shared by kit-sim and kit-combat, so a game without combat still names it.

/// A combatant reference. Ordering is players before NPCs, then by id.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum EntityRef {
    Player(u32),
    Npc(u32),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum AttackType {
    Melee,
    Ranged,
    Magic,
}

/// What content lets a fatal hit do.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lethal {
    Allow,
    /// Leave the NPC at one hitpoint.
    Survive,
    PreventAll,
}

/// Indices into an equipment bonus array.
pub mod bonus {
    /// Fractional equipment bonuses use signed thousandths of a bonus point.
    pub const SUBUNITS_PER_POINT: i32 = 1000;
    pub const MAGIC_ATTACK: usize = 3;
    pub const RANGED_ATTACK: usize = 4;
    pub const STAB_DEFENCE: usize = 5;
    pub const MAGIC_DEFENCE: usize = 8;
    pub const RANGED_DEFENCE: usize = 9;
    pub const MELEE_STRENGTH: usize = 10;
    pub const RANGED_STRENGTH: usize = 11;
    pub const MAGIC_DAMAGE: usize = 12;
    pub const PRAYER: usize = 13;
    /// The array's length.
    pub const COUNT: usize = 14;
}
