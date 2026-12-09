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
    accurate: bool,
    cost: (u32, u32),
    commits: usize,
}
impl CombatHooks for Policy {
    fn normal_attack(&mut self, _: &AttackCtx) -> Option<RollPlan> {
        Some(RollPlan {
            hit_count: 2,
            extra_targets: vec![EntityRef::Npc(3)],
            current_health_cost: Some(self.cost),
            guaranteed_hit: self.accurate,
            max_hit_override: Some(0),
            attack_speed_delta_on_hit: -1,
            ..Default::default()
        })
    }
    fn attack_roll(&mut self, _: &RollCtx, _: i64) -> i64 {
        0
    }
    fn cast_spell(&mut self, _: &AttackCtx, _: i32, _: &mut Mulberry32) -> Result<(), u32> {
        if self.paid { Ok(()) } else { Err(1) }
    }
    fn on_attack_committed(&mut self, _: &Attack) {
        self.commits += 1;
    }
}

#[test]
fn current_health_cost_is_nonlethal_current_based_paid_once_and_not_hit_damage() {
    for hp in [1, 2, 3, 4, 5, 10, 99, 120] {
        for paid in [false, true] {
            for accurate in [false, true] {
                let (mut world, mut policy) = setup(hp, paid, accurate, (1, 4));
                let out = world.tick(1, &mut Mulberry32::new(1), &mut policy, &mut Open);
                assert_eq!(world.players[&1].hp, if paid { hp - hp / 4 } else { hp });
                assert_eq!(policy.commits, usize::from(paid));
                assert_eq!(
                    world.players[&1].attack_delay,
                    if paid && accurate { 4 } else { 5 },
                    "accurate zeros grant conditional speed; misses do not"
                );
                assert_eq!(
                    world.queue.iter().count(),
                    if paid { 3 } else { 0 },
                    "two primary hits and one area hit pay once"
                );
                assert!(
                    out.xp.is_empty() && out.hitsplats.is_empty() && out.deaths.is_empty(),
                    "a health bill is not reflected combat damage or XP"
                );
            }
        }
    }
}

#[test]
fn malformed_health_cost_refuses_before_payment_and_conditional_delay_draws_no_rng() {
    for cost in [(1, 0), (1, 1), (5, 4)] {
        let (mut world, mut policy) = setup(99, true, true, cost);
        let mut rng = Mulberry32::new(1);
        let out = world.tick(1, &mut rng, &mut policy, &mut Open);
        assert_eq!(world.players[&1].hp, 99);
        assert_eq!(policy.commits, 0);
        assert_eq!(
            out.rejections,
            vec![(EntityRef::Player(1), Rejection::InvalidPlan)]
        );
        assert!(world.queue.is_empty());
        assert_eq!(rng.random(), Mulberry32::new(1).random());
    }
    let (mut world, mut policy) = setup(99, true, true, (1, 4));
    let mut rng = Mulberry32::new(1);
    world.tick(1, &mut rng, &mut policy, &mut Open);
    let mut oracle = Mulberry32::new(1);
    // The two guaranteed primary hits and one guaranteed sweep only draw damage.
    for _ in 0..3 {
        oracle.random();
    }
    assert_eq!(
        rng.random(),
        oracle.random(),
        "conditional guaranteed haste has no chance draw"
    );
}

fn setup(hp: i32, paid: bool, accurate: bool, cost: (u32, u32)) -> (CombatWorld, Policy) {
    let mut world = support::world();
    world.rules.spells.insert(
        100,
        SpellDef {
            base_max_hit: 10,
            base_xp: 0.0,
        },
    );
    let mut source = Fighter::new(Stats::Player(PlayerCombat::default()), 0, 0, 0, 100);
    source.hp = hp;
    source.target = Some(EntityRef::Npc(2));
    let mut traits = Traits::new(AttackType::Magic, None, 7, 4);
    traits.spell = Some(100);
    source.traits = Some(traits);
    world.players.insert(1, source);
    for id in [2, 3] {
        world.npcs.insert(
            id,
            Fighter::new(
                Stats::Npc(NpcCombatDef {
                    defence_level: 1_000_000,
                    magic_level: 1_000_000,
                    defence_magic: 1_000_000,
                    ..Default::default()
                }),
                1,
                0,
                0,
                100,
            ),
        );
    }
    (
        world,
        Policy {
            paid,
            accurate,
            cost,
            commits: 0,
        },
    )
}
