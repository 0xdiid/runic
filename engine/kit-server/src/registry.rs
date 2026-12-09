//! What a server binary can boot packs with: rulesets by the name a manifest gives, and the
//! minigames content may open. The binary a game assembles fills it; kit-server names no game.

use std::collections::BTreeMap;

use kit_sim::{Minigames, SharedRuleset};

pub struct Registry {
    rulesets: BTreeMap<&'static str, fn() -> SharedRuleset>,
    pub minigames: Minigames,
}

impl Default for Registry {
    /// The engine's `default` ruleset and no minigames.
    fn default() -> Self {
        Registry {
            rulesets: BTreeMap::from([("default", kit_sim::default_rules as fn() -> _)]),
            minigames: Minigames::new(),
        }
    }
}

impl Registry {
    pub fn ruleset(mut self, name: &'static str, rules: fn() -> SharedRuleset) -> Self {
        self.rulesets.insert(name, rules);
        self
    }

    pub fn minigame(mut self, name: &'static str, verify: kit_session::Verifier) -> Self {
        self.minigames.insert(name, verify);
        self
    }

    /// The ruleset called `name`.
    pub fn named(&self, name: &str) -> Result<SharedRuleset, String> {
        let known = || self.rulesets.keys().copied().collect::<Vec<_>>().join(", ");
        self.rulesets
            .get(name)
            .map(|rules| rules())
            .ok_or_else(|| format!("unknown ruleset {name} (known: {})", known()))
    }

    /// The ruleset a boot uses: the flag, else the pack manifest's, else (no pack) `default`.
    pub fn choose(
        &self,
        flag: Option<&str>,
        manifest: Option<&kit_content::Manifest>,
    ) -> Result<SharedRuleset, String> {
        self.named(
            flag.or_else(|| manifest.map(|m| m.ruleset.as_str()))
                .unwrap_or("default"),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pack_boots_with_its_ruleset_or_the_flag() {
        let registry = Registry::default();
        let mut m = kit_content::Manifest::for_bundle("", "default");
        assert!(registry.choose(None, None).is_ok(), "no pack plays default");
        assert!(registry.choose(None, Some(&m)).is_ok());
        m.ruleset = "nope".into();
        assert!(registry.choose(None, Some(&m)).is_err());
        assert!(
            registry.choose(Some("default"), Some(&m)).is_ok(),
            "the flag wins"
        );
        let registry = registry.ruleset("other", kit_sim::default_rules);
        assert!(registry.choose(Some("other"), None).is_ok());
    }
}
