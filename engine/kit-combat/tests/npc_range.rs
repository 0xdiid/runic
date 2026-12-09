mod support;

use kit_combat::*;
use kit_core::Mulberry32;

struct Geometry {
    wall: bool,
    projectile: bool,
}
impl Reach for Geometry {
    fn edge_blocked(&self, _: EntityRef, _: (i32, i32), _: (i32, i32), _: i32) -> bool {
        self.wall
    }
    fn projectile_clear(&self, _: EntityRef, _: (i32, i32), _: (i32, i32), _: i32) -> bool {
        self.projectile
    }
    fn route(&mut self, _: EntityRef, _: &Fighter, _: &Fighter, _: &Traits) -> bool {
        false
    }
}
struct Hooks;
impl CombatHooks for Hooks {}

#[test]
fn npc_authored_reach_uses_footprint_and_keeps_melee_walls_and_projectile_los() {
    for (kind, range, x, y, plane, wall, projectile, expected) in [
        (AttackType::Melee, 2, 4, 1, 0, false, true, true),
        (AttackType::Melee, 1, 4, 1, 0, false, true, false),
        (AttackType::Melee, 2, 5, 1, 0, false, true, false),
        (AttackType::Melee, 2, -2, 1, 0, false, true, true),
        (AttackType::Melee, 2, 4, 4, 0, false, true, true),
        (AttackType::Melee, 2, 4, 1, 0, true, true, false),
        (AttackType::Melee, 2, 1, 1, 0, false, true, false),
        (AttackType::Melee, 2, 4, 1, 1, false, true, false),
        (AttackType::Magic, 4, 6, 1, 0, true, true, true),
        (AttackType::Magic, 4, 6, 1, 0, false, false, false),
        (AttackType::Ranged, 4, 7, 1, 0, false, true, false),
    ] {
        let mut world = support::world();
        let mut npc = Fighter::new(Stats::Npc(NpcCombatDef::default()), 0, 0, 0, 100);
        npc.size = 3;
        npc.spawn = Some((0, 0));
        npc.target = Some(EntityRef::Player(1));
        npc.traits = Some(Traits::new(kind, None, range, 6));
        let mut player = Fighter::new(Stats::Player(PlayerCombat::default()), x, y, plane, 100);
        player.auto_retaliate = false;
        world.npcs.insert(2, npc);
        world.players.insert(1, player);
        let mut reach = Geometry { wall, projectile };
        let out = world.tick(1, &mut Mulberry32::new(1), &mut Hooks, &mut reach);
        assert_eq!(
            !out.prepared.is_empty(),
            expected,
            "{kind:?}/{range} -> ({x},{y},{plane}), wall={wall}, projectile={projectile}"
        );
        assert_eq!((world.npcs[&2].x, world.npcs[&2].y), (0, 0));
    }
}
