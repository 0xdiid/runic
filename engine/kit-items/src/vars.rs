//! Varps and varbits. Varp values follow JavaScript number rules: a
//! varbit write packs into its varp as an int32, while a plain varp write keeps any integer.

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::vec::Vec;

use crate::Rules;

/// Var id to value.
pub type VarMap = BTreeMap<u32, i64>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VarbitDef {
    pub base: u32,
    pub lsb: u8,
    pub msb: u8,
}

impl VarbitDef {
    fn valid(self) -> bool {
        self.lsb <= self.msb && self.msb <= 31
    }

    /// The value mask, -1 for a full 32-bit varbit.
    fn mask(self) -> i32 {
        let width = u32::from(self.msb - self.lsb) + 1;
        if width == 32 {
            -1
        } else {
            ((1u32 << width) - 1) as i32
        }
    }

    fn shifted_mask(self) -> i32 {
        self.mask().wrapping_shl(u32::from(self.lsb))
    }
}

/// Load-time fix-up: when a save lacks `varbit`, derive it from bit `shift` of `from`,
/// or use `absent` when `from` is unset (or `None`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Migration {
    pub varbit: u32,
    pub from: Option<u32>,
    pub shift: u8,
    pub absent: i64,
}

/// Which vars persist, as content data.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct VarRules {
    /// Session-only, never saved or loaded.
    pub session_varps: BTreeSet<u32>,
    pub session_varbits: BTreeSet<u32>,
    /// Saved even when zero.
    pub zero_varps: BTreeSet<u32>,
    pub zero_varbits: BTreeSet<u32>,
    /// Applied in order after loading a save.
    pub migrations: Vec<Migration>,
    /// A new account's writes: varps, then varbits.
    pub fresh_varps: Vec<(u32, i64)>,
    pub fresh_varbits: Vec<(u32, i64)>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Vars {
    pub varps: VarMap,
    /// Explicitly written varbits. Those with a definition mirror their varp's bits.
    pub varbits: VarMap,
}

fn def(rules: &Rules, id: u32) -> Option<VarbitDef> {
    rules.varbits.get(&id).copied().filter(|d| d.valid())
}

impl Vars {
    pub fn varp(&self, id: u32) -> i64 {
        self.varps.get(&id).copied().unwrap_or(0)
    }

    fn packed(&self, d: VarbitDef) -> i64 {
        i64::from(((self.varp(d.base) as i32) >> d.lsb) & d.mask())
    }

    pub fn varbit(&self, rules: &Rules, id: u32) -> i64 {
        match self.varbits.get(&id) {
            Some(&v) => v,
            None => def(rules, id).map_or(0, |d| self.packed(d)),
        }
    }

    pub fn has_varbit(&self, id: u32) -> bool {
        self.varbits.contains_key(&id)
    }

    /// A whole-varp write; explicit varbits on it are refreshed from the new value.
    pub fn set_varp(&mut self, rules: &Rules, id: u32, value: i64) {
        self.varps.insert(id, value);
        let on_varp: Vec<(u32, VarbitDef)> = self
            .varbits
            .keys()
            .filter_map(|&v| def(rules, v).filter(|d| d.base == id).map(|d| (v, d)))
            .collect();
        for (v, d) in on_varp {
            let packed = self.packed(d);
            self.varbits.insert(v, packed);
        }
    }

    /// Negative values store 0; a value too wide for the varbit stores 0.
    pub fn set_varbit(&mut self, rules: &Rules, id: u32, value: i64) {
        let mut v = value.max(0);
        let Some(d) = def(rules, id) else {
            self.varbits.insert(id, v);
            return;
        };
        let mask = d.mask();
        if mask != -1 && v > i64::from(mask) {
            v = 0;
        }
        self.varbits.insert(id, v);
        let shifted = d.shifted_mask();
        let packed = ((self.varp(d.base) as i32) & !shifted)
            | ((v as i32).wrapping_shl(u32::from(d.lsb)) & shifted);
        self.set_varp(rules, d.base, i64::from(packed));
    }

    fn without_session_bits(&self, rules: &Rules, varp: u32, value: i64) -> i64 {
        let mut value = value;
        for &id in &rules.vars.session_varbits {
            if let Some(d) = def(rules, id).filter(|d| d.base == varp) {
                value = i64::from((value as i32) & !d.shifted_mask());
            }
        }
        value
    }

    /// The saved varps and varbits.
    pub fn save(&self, rules: &Rules) -> (VarMap, VarMap) {
        let r = &rules.vars;
        let mut varps = BTreeMap::new();
        for (&id, &raw) in &self.varps {
            if r.session_varps.contains(&id) {
                continue;
            }
            let v = self.without_session_bits(rules, id, raw);
            if v != 0 || r.zero_varps.contains(&id) {
                varps.insert(id, v);
            }
        }
        let mut varbits = BTreeMap::new();
        for (&id, &raw) in &self.varbits {
            if r.session_varbits.contains(&id) {
                continue;
            }
            let d = def(rules, id);
            let v = match d {
                Some(d) if r.session_varps.contains(&d.base) => continue,
                Some(d) => {
                    let base = self.without_session_bits(rules, d.base, self.varp(d.base));
                    let bits = ((base as i32) >> d.lsb) & d.mask();
                    if d.mask() == -1 {
                        i64::from(bits as u32)
                    } else {
                        i64::from(bits)
                    }
                }
                None => raw,
            };
            if v != 0 || r.zero_varbits.contains(&id) || d.is_some_and(|d| self.packed(d) != 0) {
                varbits.insert(id, v);
            }
        }
        (varps, varbits)
    }

    /// Replace everything from a save; `None` is a new account.
    pub fn load(&mut self, rules: &Rules, save: Option<(&VarMap, &VarMap)>) {
        let r = &rules.vars;
        self.varps.clear();
        self.varbits.clear();
        let Some((varps, varbits)) = save else {
            for &(id, v) in &r.fresh_varps {
                self.set_varp(rules, id, v);
            }
            for &(id, v) in &r.fresh_varbits {
                self.set_varbit(rules, id, v);
            }
            return;
        };
        for (&id, &v) in varps {
            if !r.session_varps.contains(&id) {
                self.set_varp(rules, id, v);
            }
        }
        for (&id, &v) in varbits {
            let on_session_varp = def(rules, id).is_some_and(|d| r.session_varps.contains(&d.base));
            if !r.session_varbits.contains(&id) && !on_session_varp {
                self.set_varbit(rules, id, v);
            }
        }
        let ids: Vec<u32> = self.varps.keys().copied().collect();
        for id in ids {
            let v = self.varp(id);
            let clean = self.without_session_bits(rules, id, v);
            if clean != v {
                self.set_varp(rules, id, clean);
            }
        }
        for m in &r.migrations {
            if self.has_varbit(m.varbit) {
                continue;
            }
            let v = match m.from {
                Some(p) if self.varps.contains_key(&p) => {
                    ((self.varp(p) as u32) >> m.shift) as i64 & 1
                }
                _ => m.absent,
            };
            self.set_varbit(rules, m.varbit, v);
        }
    }
}
