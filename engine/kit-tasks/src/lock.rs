//! `LockState` and its checks (LockState.ts).

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum LockState {
    #[default]
    None,
    /// Teleports: delays prayer and damage.
    DelayActions,
    FullWithItemInteraction,
    FullWithDamageImmunity,
    FullWithLogout,
    Full,
}

impl LockState {
    /// The host API's name for the state (`LockState` in packages/kit/src/constants.ts).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::DelayActions => "delay_actions",
            Self::FullWithItemInteraction => "full_with_item_interaction",
            Self::FullWithDamageImmunity => "full_with_damage_immunity",
            Self::FullWithLogout => "full_with_logout",
            Self::Full => "full",
        }
    }

    /// The state a host API name names.
    pub fn parse(name: &str) -> Option<Self> {
        [
            Self::None,
            Self::DelayActions,
            Self::FullWithItemInteraction,
            Self::FullWithDamageImmunity,
            Self::FullWithLogout,
            Self::Full,
        ]
        .into_iter()
        .find(|l| l.as_str() == name)
    }

    pub fn can_logout(self) -> bool {
        matches!(self, Self::None | Self::FullWithLogout)
    }
    pub fn can_move(self) -> bool {
        self == Self::None
    }
    pub fn can_attack(self) -> bool {
        self == Self::None
    }
    pub fn can_teleport(self) -> bool {
        self == Self::None
    }
}
