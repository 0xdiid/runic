mod support;

use kit_combat::*;
use kit_core::Mulberry32;
struct Open;
impl Reach for Open {
    fn edge_blocked(&self, _: EntityRef, _: (i32, i32), _: (i32, i32), _: i32) -> bool {
        false
    }
    fn projectile_clear(&self, _: EntityRef, _: (i32, i32), _: (i32, i32), _: i32) -> bool {
        true
    }
    fn route(&mut self, _: EntityRef, _: &Fighter, _: &Fighter, _: &Traits) -> bool {
        false
    }
}
struct Policy {
    allow: bool,
    switch_spell: bool,
    seen: Vec<(AttackType, Option<i32>)>,
}
impl CombatHooks for Policy {
    fn attack_attempt(&mut self, w: &mut CombatWorld, _: &mut Mulberry32, _: &Attack, _: bool) {
        if self.switch_spell {
            w.players.get_mut(&1).unwrap().manual_spell = Some(100);
        }
    }
    fn can_prepare_attack(&mut self, _: &mut CombatWorld, a: &Attack) -> bool {
        self.seen.push((a.traits.kind, a.traits.spell));
        self.allow
    }
}
#[test]
fn refused_launch_retains_clocks_resources_and_queued_inputs_after_fresh_trait_resolution() {
    for manual in [false, true] {
        let mut w = support::world();
        let mut a = Fighter::new(Stats::Player(PlayerCombat::default()), 0, 0, 0, 99);
        a.target = Some(EntityRef::Npc(2));
        a.traits = Some(Traits::new(AttackType::Melee, None, 1, 4));
        a.charges = Some(9);
        a.instant_specials = 2;
        a.instant_armed = true;
        let before = (
            a.attack_delay,
            a.last_attack_clock,
            a.last_combat_clock,
            a.charges,
        );
        w.players.insert(1, a);
        w.npcs.insert(
            2,
            Fighter::new(Stats::Npc(NpcCombatDef::default()), 1, 0, 0, 100),
        );
        let mut policy = Policy {
            allow: false,
            switch_spell: manual,
            seen: vec![],
        };
        let mut rng = Mulberry32::new(7);
        let original_rng = rng.clone();
        let out = w.tick(1, &mut rng, &mut policy, &mut Open);
        assert_eq!(
            policy.seen,
            vec![(
                if manual {
                    AttackType::Magic
                } else {
                    AttackType::Melee
                },
                manual.then_some(100)
            )]
        );
        let a = &w.players[&1];
        assert_eq!(
            (
                a.attack_delay,
                a.last_attack_clock,
                a.last_combat_clock,
                a.charges
            ),
            before
        );
        assert_eq!(
            (a.instant_specials, a.instant_armed, a.manual_spell),
            (2, true, manual.then_some(100))
        );
        assert!(
            out.prepared.is_empty()
                && out.launched.is_empty()
                && out.xp.is_empty()
                && w.queue.is_empty()
        );
        assert_eq!(w.npcs[&2].hp, 100);
        assert_eq!(rng, original_rng);
        policy.allow = true;
        policy.switch_spell = false;
        let out = w.tick(2, &mut rng, &mut policy, &mut Open);
        assert!(
            !out.prepared.is_empty(),
            "restored permission retains a usable interaction"
        );
    }
}

#[test]
fn each_queued_launch_rechecks_permission_after_an_earlier_attack_commits() {
    struct Once {
        committed: usize,
    }
    impl CombatHooks for Once {
        fn can_launch_attack(&mut self, _: &mut CombatWorld, _: &Attack) -> bool {
            self.committed == 0
        }
        fn on_attack_committed(&mut self, _: &Attack) {
            self.committed += 1;
        }
    }
    let mut w = support::world();
    let mut a = Fighter::new(Stats::Player(PlayerCombat::default()), 0, 0, 0, 99);
    a.target = Some(EntityRef::Npc(2));
    a.traits = Some(Traits::new(AttackType::Melee, None, 1, 4));
    a.instant_specials = 2;
    w.players.insert(1, a);
    w.npcs.insert(
        2,
        Fighter::new(Stats::Npc(NpcCombatDef::default()), 1, 0, 0, 100),
    );
    let mut hook = Once { committed: 0 };
    let out = w.tick(1, &mut Mulberry32::new(7), &mut hook, &mut Open);
    assert_eq!(out.prepared.len(), 3);
    assert_eq!(out.launched.len(), 1);
    assert_eq!(hook.committed, 1);
    assert_eq!(out.rejected, 2);
    assert_eq!(
        out.rejections,
        vec![(EntityRef::Player(1), Rejection::Policy); 2]
    );
    assert!(!out.launched[0].traits.special);
}
