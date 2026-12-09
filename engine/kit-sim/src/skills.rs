//! One XP mutation/event path for content, casts and native combat.
use crate::{World, dispatch::player_ref, events::emit};
use kit_content::HostResult;
use serde_json::json;

pub(crate) fn award_xp(
    world: &mut World,
    tick: u64,
    id: u32,
    skill: usize,
    tenths: i64,
    source: &str,
) -> HostResult<()> {
    let p = world.players.get(&id).ok_or("no player")?;
    let before = *p.record.skills.skills.get(skill).ok_or("no such skill")?;
    let combat_before = world.combat_level(p);
    let p = world.players.get_mut(&id).expect("validated player");
    p.add_xp(&world.rules.items.skills, skill, tenths);
    let after = p.record.skills.skills[skill];
    let combat_after = world.combat_level(&world.players[&id]);
    world.content.out(id).skills.insert(skill);
    if after.xp != before.xp {
        emit(
            world,
            tick,
            "skill:xpGain",
            json!({
                "player": player_ref(id), "skillId": skill,
                "xpGained": (after.xp - before.xp) as f64 / 10.0,
                "totalXp": after.xp as f64 / 10.0, "source": source,
            }),
        );
    }
    if after.base > before.base {
        emit(
            world,
            tick,
            "skill:levelUp",
            json!({
                "player": player_ref(id), "skillId": skill,
                "oldLevel": before.base, "newLevel": after.base,
            }),
        );
    }
    if combat_after > combat_before {
        emit(
            world,
            tick,
            "combat:levelUp",
            json!({
                "player": player_ref(id), "oldLevel": combat_before, "newLevel": combat_after,
            }),
        );
    }
    Ok(())
}
