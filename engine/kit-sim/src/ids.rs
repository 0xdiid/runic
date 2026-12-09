//! Game ids the engine reads: skills, equipment slots, varps and varbits, interface groups,
//! scripts, items, animations, sounds and cache params. The pack's rules `ids` block sets
//! every group; a world without one (a bare fixture) has none, all zero.

use serde::Deserialize;

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Ids {
    pub skills: SkillIds,
    pub slots: SlotIds,
    pub varps: VarpIds,
    pub varbits: VarbitIds,
    pub groups: GroupIds,
    /// Components as `[group, child]`.
    pub components: ComponentIds,
    /// IF_SETEVENTS flag sets.
    pub flags: FlagIds,
    pub scripts: ScriptIds,
    pub chat: ChatIds,
    pub items: ItemIds,
    pub anims: AnimIds,
    pub sounds: SoundIds,
    pub params: ParamIds,
    /// Weapon categories (`weaponData` profiles).
    pub categories: CategoryIds,
    /// Head icons.
    pub icons: IconIds,
    /// The gameframe the engine opens modals and panels into; the pack's `client-layout.json`
    /// roots replace these at load.
    pub gameframe: GameframeIds,
    /// The chatbox dialog layouts the dialog capability renders into.
    pub dialog: DialogIds,
    /// Spellbook names by their spellbook varbit value; an unknown name is the first.
    pub spellbooks: Vec<String>,
    /// The item ops that wear an item when content binds none.
    pub wear_ops: Vec<String>,
    /// Loc ops that route to a wall loc's open side, as a door's do.
    pub door_ops: Vec<String>,
    /// Ground item ops that say the item is gone when its stack is.
    pub take_ops: Vec<String>,
    /// NPC ops that start native combat; an NPC with one is attackable.
    pub attack_ops: Vec<String>,
}

/// Whether the op label `label` is one of `ops` (lower case), ignoring case and padding. An
/// entry ending in `(` matches every label it starts, such as a priced op.
pub fn has_op(ops: &[String], label: &str) -> bool {
    let label = label.trim().to_ascii_lowercase();
    ops.iter().any(|o| {
        if o.ends_with('(') {
            label.starts_with(o.as_str())
        } else {
            label == *o
        }
    })
}

impl Ids {
    /// The spellbook varbit value of a spellbook name.
    pub fn spellbook(&self, name: &str) -> i64 {
        self.spellbooks.iter().position(|b| b == name).unwrap_or(0) as i64
    }
}

/// Skill indices by role; `names` labels skills in messages, by index. The combat roles are
/// checked against the skill list only when combat is on; without combat, `hitpoints` out of
/// range reads as level 1.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillIds {
    pub attack: usize,
    pub defence: usize,
    pub strength: usize,
    pub hitpoints: usize,
    pub ranged: usize,
    pub magic: usize,
    /// The skill whose level is the status points (prayer drain); none, no drain.
    #[serde(default)]
    pub prayer: Option<usize>,
    /// The skill that sets run energy regen; none regenerates as level 1.
    #[serde(default)]
    pub agility: Option<usize>,
    pub names: Vec<String>,
}

impl SkillIds {
    /// Every role that indexes the skill list must be below `count`.
    pub fn check(&self, count: usize, combat: bool) -> Result<(), String> {
        let combat_roles = [
            ("attack", self.attack),
            ("defence", self.defence),
            ("strength", self.strength),
            ("hitpoints", self.hitpoints),
            ("ranged", self.ranged),
            ("magic", self.magic),
        ];
        let roles = (combat_roles.into_iter().filter(|_| combat)).chain(
            [("prayer", self.prayer), ("agility", self.agility)]
                .into_iter()
                .filter_map(|(n, r)| Some((n, r?))),
        );
        for (name, role) in roles {
            if role >= count {
                return Err(format!(
                    "rules ids.skills.{name} is {role}, but the skills block declares {count} skills"
                ));
            }
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SlotIds {
    pub weapon: usize,
    pub ammo: usize,
    /// Cache wearpos to equipment slot, `[wearpos, slot]`; unlisted wearpos are not worn.
    pub wearpos: Vec<(u8, u8)>,
}

impl SlotIds {
    /// The equipment slot a cache wearpos wears into.
    pub fn for_wearpos(&self, wear_pos: Option<u8>) -> Option<u8> {
        let p = wear_pos?;
        self.wearpos.iter().find(|w| w.0 == p).map(|w| w.1)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VarpIds {
    pub attack_style: u32,
    pub special_attack: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VarbitIds {
    pub weapon_category: u32,
    pub spellbook: u32,
    pub autocast_spell: u32,
    pub chatmodal_unclamp: u32,
    pub dialog_mode: u32,
    pub busy: u32,
    /// On while the player is in a level-range PvP zone.
    pub in_pvp_level_area: u32,
    pub multicombat_area: u32,
    /// On while the player is in a PvP zone (OSRS: the PvP special orb).
    #[serde(default)]
    pub pvp_area: Option<u32>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GroupIds {
    pub dialog_npc: i64,
    pub dialog_message: i64,
    pub dialog_player: i64,
    pub dialog_sprite: i64,
    pub dialog_double_sprite: i64,
    pub dialog_options: i64,
    pub skill_multi: i64,
    pub inventory: i64,
    pub trade_confirm: i64,
    pub trade_offer: i64,
    pub trade_inventory: i64,
    pub friends_chat_tab: i64,
    pub friends_chat_setup: i64,
    pub spellbook: i64,
    pub pvp_icons: i64,
}

impl GroupIds {
    /// The chatbox dialog groups.
    pub fn dialogs(&self) -> [i64; 7] {
        [
            self.dialog_npc,
            self.dialog_message,
            self.dialog_player,
            self.dialog_sprite,
            self.dialog_double_sprite,
            self.dialog_options,
            self.skill_multi,
        ]
    }
}

/// `[group, child]`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
pub struct Component(pub i64, pub i64);

impl Component {
    pub fn uid(self) -> i64 {
        (self.0 << 16) | self.1
    }
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ComponentIds {
    pub chatbox: Component,
    /// Draws the PvP level.
    pub pvp_level: Component,

    /// Components showing the inventory (inventory, bank side, deposit box) and the bank.
    pub inventory_containers: Vec<Component>,
    pub bank_containers: Vec<Component>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FlagIds {
    pub inventory: i64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScriptIds {
    pub trade_inventory_init: i64,
    pub name_prompt: i64,
    pub pvp_level: i64,
    /// Switches the side panel to a tab (`interfaces.focusTab`).
    pub focus_tab: i64,
}

/// Chat message types.
#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChatIds {
    pub private_from: i64,
    pub private_to: i64,
    pub message: i64,
    pub notification: i64,
    pub login_logout: i64,
    pub trade_request: i64,
    /// The chat icon an admin's lines carry.
    pub admin_icon: i64,
    /// The player type an admin's public chat lines carry when content names none.
    pub admin_player_type: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ItemIds {
    /// The currency.
    pub coins: i32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnimIds {
    pub powered_staff: i64,
    pub pickup_floor: i64,
    pub pickup_table: i64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SoundIds {
    pub pickup: i64,
}

/// Cache obj params the engine reads.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ParamIds {
    /// The ten attack and defence bonuses, in bonus order.
    pub bonuses: Vec<u32>,
    pub strength: u32,
    pub prayer: u32,
    pub ranged_strength: u32,
    pub range: u32,
    pub speed: u32,
    /// Tenths of a percent.
    pub magic_damage: u32,
    /// `[skill param, level param]` requirement pairs.
    pub requirements: Vec<(u32, u32)>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CategoryIds {
    /// Staves a spell is cast with (`MAGIC_WEAPON_CATEGORIES`).
    pub magic: Vec<i64>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IconIds {
    pub skull: i64,
    /// Cosmetic, no item-loss penalty; an ordinary skull replaces it.
    pub cosmetic_skull: i64,
}

/// Children of each chatbox dialog shape, and the scripts that frame them. A script arg
/// `"@n"` is child `n` of the dialog's group.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DialogIds {
    /// Runs before every dialog but the item sprite.
    pub open_script: i64,
    /// Run after a speaker (NPC or player) dialog opens.
    pub speaker_scripts: Vec<serde_json::Value>,
    pub speaker: SpeakerDialog,
    pub message: MessageDialog,
    pub sprite: SpriteDialog,
    pub double_sprite: DoubleSpriteDialog,
    pub options: OptionsDialog,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SpeakerDialog {
    pub head: i64,
    pub title: i64,
    pub text: i64,
    #[serde(rename = "continue")]
    pub cont: i64,
    pub default_anim: i64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MessageDialog {
    pub text: i64,
    #[serde(rename = "continue")]
    pub cont: i64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SpriteDialog {
    pub item: i64,
    pub text: i64,
    /// The child a click resumes through.
    pub resume: i64,
    /// Shows the continue line, with its text as the arg.
    pub continue_script: i64,
    pub max_quantity: i64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DoubleSpriteDialog {
    pub left_item: i64,
    pub right_item: i64,
    pub text: i64,
    #[serde(rename = "continue")]
    pub cont: i64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OptionsDialog {
    /// Draws the title and the `|`-joined choices.
    pub script: i64,
    /// The child whose slots are the choices.
    pub choices: i64,
    pub max: usize,
}

impl DialogIds {
    /// `scripts` with each `"@n"` arg made child `n` of `group`.
    pub fn scripts_for(scripts: &[serde_json::Value], group: i64) -> serde_json::Value {
        let arg = |a: &serde_json::Value| match a.as_str().and_then(|s| s.strip_prefix('@')) {
            Some(child) => serde_json::json!((group << 16) | child.parse::<i64>().unwrap_or(0)),
            None => a.clone(),
        };
        (scripts.iter())
            .map(|s| {
                let args: Vec<_> = (s["args"].as_array().into_iter().flatten())
                    .map(arg)
                    .collect();
                serde_json::json!({ "scriptId": s["scriptId"], "args": args })
            })
            .collect()
    }
}

/// Toplevel roots per display mode and the named components under them.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameframeIds {
    /// The mode whose root an unknown mode uses.
    pub default_mode: i64,
    /// `[display mode, root group]`.
    pub roots: Vec<(i64, i64)>,
    pub components: std::collections::BTreeMap<String, GameframeComponent>,
}

/// A component per display mode: `child` under the mode's root (or the fixed `uid`), with
/// per-mode children under that mode's root in `modes`.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GameframeComponent {
    #[serde(default)]
    pub child: Option<i64>,
    #[serde(default)]
    pub uid: Option<Component>,
    pub modes: Vec<(i64, i64)>,
}

impl GameframeIds {
    /// The toplevel root group of display mode `mode`.
    pub fn root(&self, mode: i64) -> i64 {
        let find = |m| self.roots.iter().find(|r| r.0 == m).map(|r| r.1);
        find(mode).or_else(|| find(self.default_mode)).unwrap_or(-1)
    }

    /// The uid of component `name` in display mode `mode`, or -1 when the gameframe has none.
    pub fn uid(&self, name: &str, mode: i64) -> i64 {
        let Some(c) = self.components.get(name) else {
            return -1;
        };
        if let Some(&(_, child)) = c.modes.iter().find(|m| m.0 == mode) {
            return (self.root(mode) << 16) | child;
        }
        match (c.uid, c.child) {
            (Some(uid), _) => uid.uid(),
            (None, Some(child)) => (self.root(mode) << 16) | child,
            (None, None) => -1,
        }
    }
}
