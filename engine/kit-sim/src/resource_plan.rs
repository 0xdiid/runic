//! Conditional, nonlethal resource edits for content-owned exchanges. No damage,
//! death, recharge-clock or presentation side effects occur inside the transaction.
use crate::World;
use kit_items::Skill;
use serde::{Deserialize, Serialize};
use serde_json::{Value as Json, json};
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Edit {
    hitpoints: Option<i64>,
    run_energy_units: Option<i32>,
    resource_percent: Option<i64>,
    skill_levels: Option<Vec<SkillEdit>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SkillEdit {
    skill: usize,
    current_level: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Balances {
    hp: i64,
    hp_max: i64,
    run: i32,
    resource: i64,
    #[serde(default)]
    skills: BTreeMap<usize, Skill>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Scope {
    world: String,
    epoch: String,
    player: u32,
    session: String,
    life: String,
    travel: String,
    view: String,
    position: (i32, i32, i32),
    tick: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Plan {
    version: u8,
    scope: Scope,
    // Opaque strings retain exact native integer values across JavaScript.
    before: String,
    after: String,
}

fn capture(world: &World, id: u32, tick: u64) -> Option<(Scope, Balances)> {
    let p = world.players.get(&id)?;
    let c = world.content.players.get(&id)?;
    if p.record.skills.hitpoints <= 0 || world.player_deaths.iter().any(|(who, _)| *who == id) {
        return None;
    }
    Some((
        Scope {
            world: world.id.clone(),
            epoch: world.genesis_ms.to_string(),
            player: id,
            session: world
                .content
                .player_session_generations
                .get(&id)
                .copied()
                .unwrap_or(0)
                .to_string(),
            life: c.combat_generation.to_string(),
            travel: c.teleport_generation.to_string(),
            view: world.content.world_view(id).to_string(),
            position: (p.actor.tile_x, p.actor.tile_y, p.actor.level),
            tick: tick.to_string(),
        },
        Balances {
            hp: p.record.skills.hitpoints,
            hp_max: p.record.skills.hp_max(&world.rules.items.skills),
            run: p.actor.run_energy,
            resource: p.special_energy,
            skills: BTreeMap::new(),
        },
    ))
}

fn valid(values: &Balances) -> bool {
    values.hp > 0
        && values.hp <= values.hp_max
        && (0..=kit_world::RUN_ENERGY_MAX).contains(&values.run)
        && (0..=100).contains(&values.resource)
}

pub(crate) fn plan(world: &World, id: u32, tick: u64, change: &Json) -> Result<Json, String> {
    let edit: Edit =
        serde_json::from_value(change.clone()).map_err(|_| "invalid resource changes")?;
    let Some((scope, mut before)) = capture(world, id, tick) else {
        return Ok(Json::Null);
    };
    let mut requested = BTreeMap::new();
    for edit in edit.skill_levels.unwrap_or_default() {
        let rules = &world.rules.items.skills;
        let state = world.players[&id]
            .record
            .skills
            .skills
            .get(edit.skill)
            .ok_or("unknown skill resource")?;
        if edit.skill == rules.hitpoints
            || rules
                .min_level
                .get(edit.skill)
                .is_none_or(|minimum| edit.current_level < *minimum)
            || edit.current_level > rules.max_virtual
            || requested.insert(edit.skill, edit.current_level).is_some()
        {
            return Err("invalid or duplicate skill resource; health-capacity skill requires an explicit health policy".into());
        }
        before.skills.insert(edit.skill, *state);
    }
    let mut after = before.clone();
    for (skill, level) in requested {
        after.skills.get_mut(&skill).unwrap().boost = level
            .checked_sub(before.skills[&skill].base)
            .ok_or("skill resource overflow")?;
    }

    if let Some(hp) = edit.hitpoints {
        after.hp = hp;
    }
    if let Some(run) = edit.run_energy_units {
        after.run = run;
    }
    if let Some(resource) = edit.resource_percent {
        after.resource = resource;
    }
    if !valid(&after) {
        return Err("resource changes must be bounded and nonlethal".into());
    }
    Ok(json!(Plan {
        version: 1,
        scope,
        before: serde_json::to_string(&before).expect("resource serialization"),
        after: serde_json::to_string(&after).expect("resource serialization"),
    }))
}

pub(crate) fn commit(
    world: &mut World,
    id: u32,
    tick: u64,
    value: &Json,
    rollback: bool,
) -> Result<Json, String> {
    let plan: Plan = serde_json::from_value(value.clone()).map_err(|_| "invalid resource plan")?;
    let Some((scope, mut current)) = capture(world, id, tick) else {
        return Ok(json!(false));
    };
    if plan.version != 1 || scope != plan.scope {
        return Ok(json!(false));
    }
    let before: Balances =
        serde_json::from_str(&plan.before).map_err(|_| "invalid resource snapshot")?;
    let after: Balances =
        serde_json::from_str(&plan.after).map_err(|_| "invalid resource snapshot")?;
    if !valid(&before) || !valid(&after) || before.hp_max != after.hp_max {
        return Err("invalid resource snapshot bounds".into());
    }
    if before.skills.keys().ne(after.skills.keys()) {
        return Err("skill resource keys changed".into());
    }
    for (&skill, old) in &before.skills {
        let rules = &world.rules.items.skills;
        let Some(actual) = world.players[&id].record.skills.skills.get(skill) else {
            return Ok(json!(false));
        };
        let new = after.skills[&skill];
        if skill == rules.hitpoints
            || old.xp != new.xp
            || old.base != new.base
            || old.virtual_level != new.virtual_level
            || [old, &new].iter().any(|v| {
                v.base.checked_add(v.boost).is_none_or(|level| {
                    rules
                        .min_level
                        .get(skill)
                        .is_none_or(|minimum| level < *minimum)
                        || level > rules.max_virtual
                })
            })
        {
            return Err("invalid skill resource snapshot".into());
        }
        current.skills.insert(skill, *actual);
    }
    let (expected, next) = if rollback {
        (after, before)
    } else {
        (before, after)
    };
    if current != expected {
        return Ok(json!(false));
    }
    let p = world.players.get_mut(&id).unwrap();
    let health_changed = p.record.skills.hitpoints != next.hp;
    if p.actor.run_energy != next.run {
        p.energy_dirty = true;
    }
    p.record.skills.hitpoints = next.hp;
    p.actor.run_energy = next.run;
    p.special_energy = next.resource;
    let mut changed_skills = Vec::new();
    for (&skill, next) in &next.skills {
        if p.record.skills.skills[skill].boost != next.boost {
            changed_skills.push(skill);
        }
        // XP and base are protected by the snapshot, never written by a boost exchange.
        p.record.skills.skills[skill].boost = next.boost;
    }
    world.content.out(id).skills.extend(changed_skills);
    if health_changed {
        world
            .content
            .out(id)
            .skills
            .insert(world.rules.items.skills.hitpoints);
    }
    Ok(json!(true))
}
