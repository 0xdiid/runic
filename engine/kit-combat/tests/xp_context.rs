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
struct Facts {
    level: Option<i64>,
    changed: bool,
}
impl CombatHooks for Facts {
    fn actor_combat_level(&self, _: EntityRef) -> Option<i64> {
        self.level
    }
    fn on_hit_applied(&mut self, _: &AppliedHit, _: &mut HitQueue) {
        self.level = Some(126);
        self.changed = true;
    }
}
#[test]
fn earning_context_freezes_the_level_before_hit_effects_and_uses_clipped_damage() {
    for level in [None, Some(19), Some(100)] {
        let mut world = support::world();
        world.rules.hitsplats = HitsplatIds {
            block: 0,
            damage: 1,
            damage_max: 2,
            ..Default::default()
        };
        world.players.insert(
            1,
            Fighter::new(Stats::Player(PlayerCombat::default()), 0, 0, 0, 99),
        );
        world.players.insert(
            2,
            Fighter::new(Stats::Player(PlayerCombat::default()), 1, 0, 0, 3),
        );
        world.queue.enqueue(
            Attack {
                attacker: EntityRef::Player(1),
                target: EntityRef::Player(2),
                clock: 7,
                traits: Traits::new(AttackType::Melee, Some(Style::Accurate), 1, 4),
                launch_data: Vec::new(),
                origin: None,
                lifetimes: None,
            },
            &HitEvaluation {
                landed: true,
                max_hit: 20,
                damage: 20,
                ..Default::default()
            },
            AttackType::Melee,
            10,
        );
        let mut facts = Facts {
            level,
            changed: false,
        };
        let out = world.tick(10, &mut Mulberry32::new(1), &mut facts, &mut Open);
        assert!(facts.changed);
        assert_eq!(facts.level, Some(126));
        assert_eq!(out.xp.len(), 2);
        for xp in &out.xp {
            assert_eq!(xp.context.target_combat_level, level);
            assert_eq!(xp.context.target, EntityRef::Player(2));
            assert_eq!(xp.context.phase, XpPhase::Damage);
            assert_eq!((xp.context.launch_tick, xp.context.tick), (7, 10));
        }
        assert_eq!(
            out.xp
                .iter()
                .find(|x| x.skill == CombatSkill::Attack)
                .unwrap()
                .xp,
            12.0
        );
        assert_eq!(
            out.hitsplats[0].damage, 3,
            "actual HP loss, not overkill, earns XP"
        );
    }
}
