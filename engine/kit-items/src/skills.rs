//! Skills: XP in tenths, levels from the XP table, boosts and current
//! hitpoints. The skill list and the table are content.

use alloc::vec::Vec;

use kit_core::CanonicalEncode;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SkillRules {
    /// Whole XP needed for each level; index 0 and 1 are 0.
    pub xp_table: Vec<i64>,
    pub max_real: i64,
    pub max_virtual: i64,
    /// The XP cap, in whole XP.
    pub max_xp: i64,
    /// The skill whose level is the hitpoints maximum; out of range (a game with no skills)
    /// reads as level 1.
    pub hitpoints: usize,
    /// The highest boosted hitpoints level.
    pub hitpoints_cap: i64,
    /// Lowest current level per skill.
    pub min_level: Vec<i64>,
    /// Starting XP per skill, in tenths; its length is the skill count.
    pub initial_xp: Vec<i64>,
}

impl SkillRules {
    /// `getLevelForXp`.
    pub fn level_for_xp(&self, tenths: i64, virtual_level: bool) -> i64 {
        let limit = if virtual_level {
            self.max_virtual
        } else {
            self.max_real
        };
        let xp = (tenths / 10).clamp(0, self.max_xp);
        for level in 1..=limit {
            if xp < self.xp_table[level as usize] {
                return (level - 1).max(1);
            }
        }
        limit
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Skill {
    pub xp: i64,
    pub base: i64,
    pub virtual_level: i64,
    pub boost: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Skills {
    pub skills: Vec<Skill>,
    pub hitpoints: i64,
}

impl Skills {
    pub fn new(rules: &SkillRules) -> Self {
        let skills: Vec<Skill> = rules
            .initial_xp
            .iter()
            .map(|&xp| Skill {
                xp,
                base: rules.level_for_xp(xp, false),
                virtual_level: rules.level_for_xp(xp, true),
                boost: 0,
            })
            .collect();
        let hitpoints = skills.get(rules.hitpoints).map_or(1, |s| s.base);
        Self { skills, hitpoints }
    }

    /// The hitpoints skill, or a level 1 stand-in when the game has none.
    fn hp_skill(&self, rules: &SkillRules) -> Skill {
        let none = Skill {
            xp: 0,
            base: 1,
            virtual_level: 1,
            boost: 0,
        };
        self.skills.get(rules.hitpoints).copied().unwrap_or(none)
    }

    /// The hitpoints base level, at least 1.
    pub fn hp_base(&self, rules: &SkillRules) -> i64 {
        self.hp_skill(rules).base.max(1)
    }

    pub fn total_level(&self) -> i64 {
        self.skills.iter().map(|s| s.base).sum()
    }

    pub fn current_level(&self, rules: &SkillRules, id: usize) -> i64 {
        if id == rules.hitpoints {
            return self.hitpoints.clamp(0, self.hp_max(rules));
        }
        let s = self.skills[id];
        (s.base + s.boost).max(rules.min_level[id])
    }

    /// Clamped to 0..=cap. Changing hitpoints XP caps current hitpoints at the base level.
    pub fn set_xp(&mut self, rules: &SkillRules, id: usize, tenths: i64) {
        let xp = tenths.clamp(0, rules.max_xp * 10);
        let s = &mut self.skills[id];
        if s.xp == xp {
            return;
        }
        s.xp = xp;
        s.base = rules.level_for_xp(xp, false).min(rules.max_real);
        s.virtual_level = rules.level_for_xp(xp, true).min(rules.max_virtual);
        let min = rules.min_level[id];
        if s.boost + s.base < min {
            s.boost = min - s.base;
        }
        if id == rules.hitpoints {
            self.hitpoints = self.hitpoints.max(0).min(s.base);
        }
    }

    pub fn add_xp(&mut self, rules: &SkillRules, id: usize, tenths: i64) {
        let hitpoints = self.hitpoints;
        self.set_xp(rules, id, self.skills[id].xp + tenths);
        // Awarding experience must not consume health granted by an overheal.
        // Explicit XP resets keep set_xp's clamping semantics.
        if id == rules.hitpoints && tenths >= 0 {
            self.set_hp(rules, hitpoints);
        }
    }

    /// Set the current level, clamped to min..=max (the hitpoints cap for hitpoints).
    pub fn set_boost(&mut self, rules: &SkillRules, id: usize, level: i64) {
        let upper = if id == rules.hitpoints {
            rules.hitpoints_cap
        } else {
            rules.max_virtual
        };
        let boost = level.max(rules.min_level[id]).min(upper) - self.skills[id].base;
        if boost == self.skills[id].boost {
            return;
        }
        self.skills[id].boost = boost;
        if id == rules.hitpoints {
            self.hitpoints = self.hitpoints.min(self.hp_max(rules));
        }
    }

    pub fn adjust_boost(&mut self, rules: &SkillRules, id: usize, delta: i64) {
        let s = self.skills[id];
        self.set_boost(rules, id, s.base + s.boost + delta);
    }

    /// The boosted hitpoints level, 1..=cap.
    pub fn hp_max(&self, rules: &SkillRules) -> i64 {
        let s = self.hp_skill(rules);
        (s.base.max(1) + s.boost).clamp(1, rules.hitpoints_cap.max(1))
    }

    pub fn set_hp(&mut self, rules: &SkillRules, value: i64) {
        self.hitpoints = value.min(self.hp_max(rules)).max(0);
    }

    /// Returns current hitpoints.
    pub fn damage(&mut self, rules: &SkillRules, amount: i64) -> i64 {
        if amount > 0 {
            self.set_hp(rules, self.hitpoints - amount);
        }
        self.hitpoints
    }

    /// Heal up to the base level; returns current hitpoints.
    pub fn heal(&mut self, rules: &SkillRules, amount: i64) -> i64 {
        if amount > 0 {
            let base = self.hp_base(rules);
            let target = self.hitpoints.max(base.min(self.hitpoints + amount));
            self.set_hp(rules, target);
        }
        self.hitpoints
    }

    /// Heal past the base level up to `maximum`, raising the boost to fit; returns current hitpoints.
    pub fn overheal(&mut self, rules: &SkillRules, amount: i64, maximum: i64) -> i64 {
        if amount <= 0 {
            return self.hitpoints;
        }
        let hp = rules.hitpoints;
        let base = self.hp_base(rules);
        let cap = base.max(rules.hitpoints_cap.min(maximum));
        let target = self.hitpoints.max(cap.min(self.hitpoints + amount));
        if target > self.hp_max(rules)
            && let Some(skill) = self.skills.get_mut(hp)
        {
            let boost = (target.max(1) - base).clamp(1 - base, rules.hitpoints_cap - base);
            if boost != skill.boost {
                skill.boost = boost;
                self.hitpoints = self.hitpoints.min(self.hp_max(rules));
            }
        }
        self.set_hp(rules, target);
        self.hitpoints
    }
}

impl CanonicalEncode for Skills {
    fn encode(&self, out: &mut Vec<u8>) {
        for s in &self.skills {
            s.xp.encode(out);
            s.base.encode(out);
            s.virtual_level.encode(out);
            s.boost.encode(out);
        }
        self.hitpoints.encode(out);
    }
}
