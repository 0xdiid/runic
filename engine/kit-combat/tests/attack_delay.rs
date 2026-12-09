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
    paid: bool,
    delta: i32,
    plan_delta: i32,
    calls: usize,
    committed: bool,
}
impl CombatHooks for Policy {
    fn normal_attack(&mut self, _: &AttackCtx) -> Option<RollPlan> {
        Some(RollPlan {
            hit_count: 3,
            guaranteed_hit: true,
            attack_speed_delta: self.plan_delta,
            extra_targets: vec![EntityRef::Npc(3)],
            ..Default::default()
        })
    }
    fn cast_spell(&mut self, _: &AttackCtx, _: i32, _: &mut Mulberry32) -> Result<(), u32> {
        if self.paid { Ok(()) } else { Err(1) }
    }
    fn capture_launch_data(&mut self, _: &AttackCtx) -> Vec<u8> {
        vec![7]
    }
    fn on_attack_committed(&mut self, _: &Attack) {
        self.committed = true;
    }
    fn attack_delay_adjustment(
        &mut self,
        c: &AttackCtx,
        h: &[HitEvaluation],
        _: &mut Mulberry32,
    ) -> i32 {
        assert!(self.paid && self.committed);
        assert_eq!(c.attack.target, EntityRef::Npc(2));
        assert_eq!(c.attack.launch_data, vec![7]);
        assert_eq!(h.len(), 3);
        self.calls += 1;
        self.delta
    }
}

#[test]
fn attack_delay_policy_is_paid_primary_only_composes_plan_timing_and_clips_at_one() {
    for (paid, delta, plan_delta, expected) in [
        (false, -1, 0, 5),
        (true, -1, 0, 4),
        (true, -3, 2, 4),
        (true, -99, 0, 2),
        (true, 2, 0, 7),
    ] {
        let mut world = support::world();
        world.rules.spells.insert(
            100,
            SpellDef {
                base_max_hit: 10,
                base_xp: 0.0,
            },
        );
        let mut source = Fighter::new(Stats::Player(PlayerCombat::default()), 0, 0, 0, 99);
        source.target = Some(EntityRef::Npc(2));
        let mut traits = Traits::new(AttackType::Magic, None, 7, 4);
        traits.spell = Some(100);
        source.traits = Some(traits);
        world.players.insert(1, source);
        for id in [2, 3] {
            world.npcs.insert(
                id,
                Fighter::new(Stats::Npc(NpcCombatDef::default()), 1, 0, 0, 100),
            );
        }
        let mut policy = Policy {
            paid,
            delta,
            plan_delta,
            calls: 0,
            committed: false,
        };
        world.tick(1, &mut Mulberry32::new(1), &mut policy, &mut Open);
        assert_eq!(
            policy.calls,
            usize::from(paid),
            "one primary call despite three hits and a sweep"
        );
        assert_eq!(world.players[&1].attack_delay, expected);
        assert_eq!(world.queue.iter().count(), if paid { 4 } else { 0 });
    }
}
