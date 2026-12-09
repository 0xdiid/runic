//! The rest of the `player.*` and `npc.*` views: engine state the dispatch arms in
//! dispatch.rs do not cover. OSRS rules on top of this state (prayer drain, divine potion
//! decay, slayer assignment) are content.

use kit_combat::Stats;
use kit_content::HostResult;
use kit_core::EntityRef;
use kit_protocol::actor::HitsplatEvent;
use serde_json::{Value as Json, json};

use crate::dispatch::{Args, NULL, WorldHost, not_implemented, npc_ref, num, player_ref, state_of};
use crate::host::{Approach, ApproachTarget, ContentPlayer};
use crate::world::PLAYER_INDEX_OFFSET;
use crate::world::World;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PeriodicEdit {
    #[serde(default)]
    clear: Vec<kit_combat::StatusKind>,
    #[serde(default)]
    clear_channels: Vec<String>,
    #[serde(default)]
    damage_channels: std::collections::BTreeMap<String, DamageChannelEdit>,
    venom_to_poison: Option<VenomConversion>,
    protection: Option<PeriodicProtection>,
    #[serde(default)]
    allow_noop: bool,
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DamageChannelEdit {
    damage: i64,
    interval: i64,
    duration: i64,
    initial_delay: Option<i64>,
    moving_interval: Option<i64>,
    running_interval: Option<i64>,
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PeriodicProtection {
    poison_ticks: Option<i64>,
    venom_ticks: Option<i64>,
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct VenomConversion {
    interval: Option<i64>,
    #[serde(default)]
    use_last_pulse: bool,
}
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct PeriodicPlan {
    version: u8,
    world: String,
    epoch: String,
    player: u32,
    generation: String,
    life: String,
    travel: String,
    position: (i32, i32, i32),
    view: String,
    tick: String,
    before: String,
    after: String,
}

/// `hasRecentPlayerInput`: input within this many ticks.
const RECENT_INPUT_TICKS: u64 = 500;

/// Damage to a player from anything but the combat engine: hp, a hitsplat, the logout timer,
/// and a death at zero. Returns `HitResult`.
pub fn damage_player(
    world: &mut World,
    id: u32,
    amount: i64,
    style: i64,
    source: Option<EntityRef>,
    tick: u64,
) -> Json {
    let rules = &world.rules.items.skills;
    let hp_skill = rules.hitpoints;
    let Some(p) = world.players.get_mut(&id) else {
        return NULL;
    };
    let max = p.record.skills.hp_max(rules);
    let before = p.record.skills.hitpoints;
    let amount = amount.max(0).min(before);
    p.record.skills.hitpoints = before - amount;
    let hp = p.record.skills.hitpoints;
    if source.is_some() {
        p.combat_timer = world.rules.timers.active_combat.max(1);
    }
    if let Some(f) = world.combat.players.get_mut(&id) {
        f.hp = hp as i32;
    }
    let (source_type, source_player_id) = match source {
        Some(EntityRef::Player(p)) => ("player", Some(i64::from(p))),
        Some(EntityRef::Npc(_)) => ("npc", None),
        None => ("status", None),
    };
    world.content.out(id).skills.insert(hp_skill);
    world.content.actors.hitsplats.push(HitsplatEvent {
        target_id: i64::from(id),
        target_type: "player".into(),
        style: Some(style),
        damage: amount,
        source_type: Some(source_type.into()),
        source_player_id,
        tick: Some(tick as i64),
        ..HitsplatEvent::default()
    });
    if hp == 0 && before > 0 {
        let killer = match source {
            Some(EntityRef::Player(k)) => Some(k),
            _ => None,
        };
        crate::death::start(world, id, killer, tick);
    }
    json!({ "amount": amount, "style": style, "hpCurrent": hp, "hpMax": max })
}

fn strings(v: &Json) -> Vec<String> {
    v.as_array()
        .map(|a| {
            a.iter()
                .filter_map(|s| s.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

fn tile_of(v: &Json) -> Option<(i32, i32)> {
    Some((num(&v["x"])? as i32, num(&v["y"])? as i32))
}

pub(crate) fn entity_json(r: EntityRef) -> Json {
    match r {
        EntityRef::Player(id) => json!({ "kind": "player", "player": player_ref(id) }),
        EntityRef::Npc(id) => json!({ "kind": "npc", "npc": npc_ref(id) }),
    }
}

/// Player face-entity index -> combat entity.
fn entity_of(v: &Json) -> Option<EntityRef> {
    if let Some(p) = v.get("$player").and_then(Json::as_u64) {
        return Some(EntityRef::Player(p as u32));
    }
    v.get("$npc")
        .and_then(Json::as_u64)
        .map(|n| EntityRef::Npc(n as u32))
}

/// `faceAngleRs` from sub-tile `from` toward the centre of tile `to`.
pub(crate) fn face_angle(from: (i32, i32), to: (i32, i32)) -> i32 {
    let (dx, dy) = (
        f64::from(from.0 - (to.0 * 128 + 64)),
        f64::from(from.1 - (to.1 * 128 + 64)),
    );
    if dx == 0.0 && dy == 0.0 {
        return 0;
    }
    ((dx.atan2(dy) * 2048.0 / std::f64::consts::TAU) as i32) & 2047
}

impl WorldHost<'_, '_> {
    pub(crate) fn cp(&mut self, id: u32) -> &mut ContentPlayer {
        self.world.content.player(id)
    }

    fn prop(&mut self, id: u32, key: &str, default: Json) -> Json {
        self.cp(id).props.get(key).cloned().unwrap_or(default)
    }

    fn set_prop(&mut self, id: u32, key: &str, v: Json) {
        let props = &mut self.cp(id).props;
        if v.is_null() {
            props.remove(key);
        } else {
            props.insert(key.to_string(), v);
        }
    }

    fn varbit(&self, id: u32, varbit: u32) -> i64 {
        self.world.players[&id]
            .record
            .vars
            .varbit(&self.world.rules.items, varbit)
    }

    /// Whether any NPC or player has `id` as its combat target.
    fn is_targeted(&self, id: u32) -> bool {
        let me = Some(EntityRef::Player(id));
        self.world.combat.npcs.values().any(|f| f.target == me)
            || self
                .world
                .combat
                .players
                .iter()
                .any(|(&p, f)| p != id && f.target == me)
    }

    /// `player.*` members not served in dispatch.rs.
    pub(crate) fn player_view(
        &mut self,
        method: &str,
        m: &str,
        id: u32,
        a: Args,
    ) -> HostResult<Json> {
        let tick = self.tick;
        Ok(match m {
            // ------------------------------------------------------------ movement
            "movement.releaseMovementHold" => {
                self.p(id)?.actor.hold_movement_until(0);
                NULL
            }
            "movement.teleportGeneration" => json!(self.cp(id).teleport_generation),
            "movement.travelGenerations" => self.cp(id).travel_generations.view(),
            "movement.faceTile" => {
                let (x, y) = (a.int(0)? as i32, a.int(1)? as i32);
                let p = self.p(id)?;
                let rot = face_angle((p.actor.sub_x(), p.actor.sub_y()), (x, y));
                p.face(rot);
                NULL
            }
            "movement.pendingFaceTile" => match self.cp(id).pending_face {
                Some((x, y)) => json!({ "x": x, "y": y }),
                None => NULL,
            },
            "movement.pendingFaceTile=" => {
                let t = tile_of(a.v(0)).map(|(x, y)| (i64::from(x), i64::from(y)));
                self.cp(id).pending_face = t;
                NULL
            }

            // ------------------------------------------------------------ run energy
            "runEnergy.drainEnabled" => json!(self.cp(id).drain_enabled),
            "runEnergy.drainEnabled=" => {
                self.cp(id).drain_enabled = a.bool(0);
                NULL
            }

            // ------------------------------------------------------------ inventory / bank
            "inventory.bankDirty" => json!(self.world.content.out(id).bank),
            "inventory.bankDirty=" => {
                self.world.content.out(id).bank = a.bool(0);
                NULL
            }
            "bank.setEntries" | "bank.loadSnapshot" => {
                let entries = a.v(0).as_array().cloned().unwrap_or_default();
                let states = entries
                    .iter()
                    .map(|e| state_of(&e["state"]))
                    .collect::<HostResult<Vec<_>>>()?;
                for (entry, state) in entries.iter().zip(&states) {
                    if state.is_some() {
                        let item = num(&entry["itemId"]).unwrap_or(-1);
                        let qty = num(&entry["quantity"]).unwrap_or(0);
                        if item <= 0
                            || item > i64::from(i32::MAX)
                            || !(1..=kit_items::MAX_STACK).contains(&qty)
                            || entry["placeholder"] == true
                            || entry["filler"] == true
                            || (qty != 1
                                && !self
                                    .world
                                    .rules
                                    .items
                                    .items
                                    .get(&(item as i32))
                                    .is_some_and(|d| d.bank_state_stackable))
                        {
                            return Err(format!("{method}: invalid stateful bank entry"));
                        }
                    }
                }
                let capacity = a.opt_int(1)?;
                let p = self.p(id)?;
                let bank = &mut p.record.bank;
                if let Some(c) = capacity {
                    bank.set_capacity(c);
                }
                let n = bank.slots.len();
                for (i, s) in bank.slots.iter_mut().enumerate() {
                    let e = entries.get(i).unwrap_or(&NULL);
                    s.item = num(&e["itemId"]).unwrap_or(-1) as i32;
                    s.qty = num(&e["quantity"]).unwrap_or(0);
                    s.tab = num(&e["tab"]).unwrap_or(0);
                    s.placeholder = e["placeholder"] == json!(true);
                    s.filler = e["filler"] == json!(true);
                    s.state = states.get(i).copied().flatten();
                }
                if entries.len() > n {
                    return Err(format!(
                        "{method}: {} entries over capacity {n}",
                        entries.len()
                    ));
                }
                self.world.content.out(id).bank = true;
                NULL
            }

            // ------------------------------------------------------------ equipment
            "equipment.bonuses" => {
                let c = &self.world.players[&id].combat_rules;
                Json::Array(
                    c.bonuses
                        .iter()
                        .enumerate()
                        .map(|(i, &whole)| {
                            let fraction = c.bonus_milli.get(i).copied().unwrap_or(0);
                            if fraction == 0 {
                                json!(whole)
                            } else {
                                json!(
                                    f64::from(whole)
                                        + f64::from(fraction)
                                            / f64::from(kit_core::bonus::SUBUNITS_PER_POINT)
                                )
                            }
                        })
                        .collect(),
                )
            }
            "equipment.attackSpeed" => {
                // The resolved speed already includes the style's change.
                let resolved = self.world.players[&id].combat_rules.traits.speed_ticks;
                let actual = if resolved > 0 {
                    resolved
                } else {
                    self.world.rules.constants.attack.default_speed
                };
                let base = crate::equip::unstyled_speed(self.world, id).unwrap_or(actual);
                json!({ "base": base, "actual": actual })
            }
            "equipment.setItemState" => {
                let slot = a.int(0)? as usize;
                let state = state_of(a.v(1))?;
                let e = &mut self.p(id)?.record.equipment;
                *e.states
                    .get_mut(slot)
                    .ok_or_else(|| a.bad(0, "an equipment slot"))? = state;
                NULL
            }
            "equipment.clearItemStates" => {
                self.p(id)?.record.equipment.states.fill(None);
                NULL
            }
            "equipment.loadCharges" => {
                let list = a.v(0).as_array().cloned().unwrap_or_default();
                let e = &mut self.p(id)?.record.equipment;
                for c in list {
                    if let (Some(item), Some(n)) = (num(&c["itemId"]), num(&c["charges"])) {
                        e.set_charges(item as i32, n);
                    }
                }
                NULL
            }
            "equipment.blowpipe" => self.prop(
                id,
                "equipment.blowpipe",
                json!({ "dartId": -1, "dartCount": 0, "scales": 0 }),
            ),
            "equipment.setBlowpipe" => {
                self.set_prop(id, "equipment.blowpipe", a.v(0).clone());
                NULL
            }

            // ------------------------------------------------------------ skills
            "skills.inflictPoison" => {
                let (potency, now) = (a.int(0)?, a.int(1)?);
                let poison = self.world.rules.constants.combat.poison;
                let interval = a.int_or(2, poison.poison_interval)?;
                let hits = a.int_or(3, 0)?;
                let immune = crate::combat_rules(&*self.world.ruleset)
                    .poison_immunity(self.world, EntityRef::Player(id))
                    .0;
                if let Some(f) = self.world.combat.players.get_mut(&id) {
                    f.status
                        .inflict_poison(potency, now, interval, hits, immune);
                }
                NULL
            }
            "skills.drinkAntipoison" => {
                let (now, immunity) = (a.int(0)?, a.int(1)?);
                if let Some(f) = self.world.combat.players.get_mut(&id) {
                    let interval = self.world.combat.rules.constants.poison.poison_interval;
                    f.status.antipoison(now, immunity, interval);
                }
                NULL
            }
            "skills.curePoison" | "skills.cureVenom" | "skills.cureBurn" => {
                if let Some(f) = self.world.combat.players.get_mut(&id) {
                    match m {
                        "skills.curePoison" => f.status.poison = None,
                        "skills.cureVenom" => f.status.venom = None,
                        _ => f.status.burn = None,
                    }
                }
                NULL
            }

            // ------------------------------------------------------------ combat
            "combat.planResources" => {
                return crate::resource_plan::plan(self.world, id, tick, a.v(0));
            }
            "combat.commitResources" => {
                return crate::resource_plan::commit(self.world, id, tick, a.v(0), a.bool(1));
            }
            "combat.planPeriodicEffects" => {
                let edit: PeriodicEdit = serde_json::from_value(a.v(0).clone())
                    .map_err(|_| a.bad(0, "periodic effect changes"))?;
                if edit.venom_to_poison.is_some()
                    && edit.clear.iter().any(|k| {
                        matches!(
                            k,
                            kit_combat::StatusKind::Poison | kit_combat::StatusKind::Venom
                        )
                    })
                {
                    return Err(a.bad(0, "nonconflicting periodic changes"));
                }
                if self
                    .world
                    .players
                    .get(&id)
                    .is_none_or(|p| p.record.skills.hitpoints <= 0)
                    || self.world.player_deaths.iter().any(|(who, _)| *who == id)
                {
                    return Ok(NULL);
                }
                if edit.protection.as_ref().is_some_and(|v| {
                    [v.poison_ticks, v.venom_ticks]
                        .into_iter()
                        .flatten()
                        .any(|n| n <= 0 || n > i64::from(u32::MAX))
                }) {
                    return Err(a.bad(0, "positive bounded protection durations"));
                }
                let Some(f) = self.world.combat.players.get(&id) else {
                    return Ok(NULL);
                };
                let now = i64::try_from(self.tick).map_err(|_| a.bad(0, "a signed status tick"))?;
                let bounded = |n: i64| n > 0 && n <= i64::from(u32::MAX);
                let key_valid = |key: &str| !key.is_empty() && key.len() <= 128;
                if edit.clear_channels.iter().any(|key| !key_valid(key))
                    || edit.damage_channels.iter().any(|(key, v)| {
                        !key_valid(key)
                            || edit.clear_channels.contains(key)
                            || !bounded(v.damage)
                            || !bounded(v.interval)
                            || !bounded(v.duration)
                            || v.initial_delay
                                .is_some_and(|n| n < 0 || n > i64::from(u32::MAX))
                            || [v.moving_interval, v.running_interval]
                                .into_iter()
                                .flatten()
                                .any(|n| !bounded(n))
                    })
                    || (!edit.damage_channels.is_empty()
                        && edit.clear.contains(&kit_combat::StatusKind::Damage))
                {
                    return Err(a.bad(
                        0,
                        "nonconflicting named clocks with bounded positive damage and durations",
                    ));
                }
                let before = f.status.clone();
                let mut after = before.clone();
                for key in edit.clear_channels {
                    after.damage_channels.remove(&key);
                }
                for (key, channel) in edit.damage_channels {
                    if !after.application_blocked(kit_combat::StatusKind::Damage, now) {
                        after.damage_channels.insert(
                            key,
                            kit_combat::DamageChannel {
                                damage: channel.damage,
                                interval: channel.interval,
                                moving_interval: channel.moving_interval,
                                running_interval: channel.running_interval,
                                started_at: now,
                                expires_at: now.saturating_add(channel.duration),
                                next_tick: now.saturating_add(
                                    channel.initial_delay.unwrap_or(channel.interval),
                                ),
                                last_pulse: None,
                            },
                        );
                    }
                }
                if let Some(conversion) = edit.venom_to_poison {
                    let interval = conversion
                        .interval
                        .unwrap_or(self.world.rules.constants.combat.poison.poison_interval);
                    if interval < 1 {
                        return Err(a.bad(0, "a positive conversion interval"));
                    }
                    if conversion.use_last_pulse {
                        after.downgrade_venom_last_pulse(interval);
                    } else {
                        after.downgrade_venom(interval);
                    }
                }
                for kind in edit.clear {
                    match kind {
                        kit_combat::StatusKind::Poison => after.poison = None,
                        kit_combat::StatusKind::Venom => after.venom = None,
                        kit_combat::StatusKind::Burn => after.burn = None,
                        kit_combat::StatusKind::Damage => after.damage_channels.clear(),
                    }
                }
                if let Some(protection) = edit.protection {
                    let now =
                        i64::try_from(self.tick).map_err(|_| a.bad(0, "a signed status tick"))?;
                    if let Some(ticks) = protection.poison_ticks {
                        after.immunity_until = after.immunity_until.max(now.saturating_add(ticks));
                    }
                    if let Some(ticks) = protection.venom_ticks {
                        after.protect_venom(now, ticks);
                    }
                }
                if before == after && !edit.allow_noop {
                    return Ok(NULL);
                }
                let actor = &self.world.players[&id].actor;
                json!(PeriodicPlan {
                    version: 2,
                    world: self.world.id.clone(),
                    epoch: self.world.genesis_ms.to_string(),
                    player: id,
                    generation: self
                        .world
                        .content
                        .player_session_generations
                        .get(&id)
                        .copied()
                        .unwrap_or(0)
                        .to_string(),
                    life: self.world.content.players[&id]
                        .combat_generation
                        .to_string(),
                    travel: self.world.content.players[&id]
                        .teleport_generation
                        .to_string(),
                    position: (actor.tile_x, actor.tile_y, actor.level),
                    view: self.world.content.world_view(id).to_string(),
                    tick: self.tick.to_string(),
                    before: serde_json::to_string(&before).expect("status serialization"),
                    after: serde_json::to_string(&after).expect("status serialization")
                })
            }
            "combat.commitPeriodicEffects" => {
                let plan: PeriodicPlan = serde_json::from_value(a.v(0).clone())
                    .map_err(|_| a.bad(0, "a periodic effect plan"))?;
                let rollback = a.bool(1);
                let actor = &self.world.players[&id].actor;
                if self.world.players[&id].record.skills.hitpoints <= 0
                    || self.world.player_deaths.iter().any(|(who, _)| *who == id)
                    || plan.version != 2
                    || plan.life
                        != self.world.content.players[&id]
                            .combat_generation
                            .to_string()
                    || plan.travel
                        != self.world.content.players[&id]
                            .teleport_generation
                            .to_string()
                    || plan.position != (actor.tile_x, actor.tile_y, actor.level)
                    || plan.world != self.world.id
                    || plan.epoch != self.world.genesis_ms.to_string()
                    || plan.player != id
                    || plan.tick != self.tick.to_string()
                    || plan.view != self.world.content.world_view(id).to_string()
                    || plan.generation
                        != self
                            .world
                            .content
                            .player_session_generations
                            .get(&id)
                            .copied()
                            .unwrap_or(0)
                            .to_string()
                {
                    return Ok(json!(false));
                }
                let Some(f) = self.world.combat.players.get_mut(&id) else {
                    return Ok(json!(false));
                };
                let before: kit_combat::StatusEffects = serde_json::from_str(&plan.before)
                    .map_err(|_| a.bad(0, "a periodic effect snapshot"))?;
                let after: kit_combat::StatusEffects = serde_json::from_str(&plan.after)
                    .map_err(|_| a.bad(0, "a periodic effect snapshot"))?;
                let (expected, next) = if rollback {
                    (after, before)
                } else {
                    (before, after)
                };
                if f.status != expected {
                    return Ok(json!(false));
                }
                f.status = next;
                json!(true)
            }
            "combat.periodicEffects" => {
                if let Some(f) = self.world.combat.players.get(&id) {
                    let mut state = json!({
                        "poison":f.status.poison.map_or(0, |p| p.potency.max(0)),
                        "poisonProgress":f.status.poison.map_or(0, |p| p.hits_since_decrease.max(0)),
                        "venom":f.status.venom.map_or(0, |v| v.stage.max(0)),
                        "burnStacks":f.status.burn.as_ref().map_or(0, |b| b.stacks.len()),
                        "poisonImmunityTicks":f.status.immunity_until.saturating_sub(self.tick as i64).max(0),
                        "venomImmunityTicks":f.status.venom_immunity_until.saturating_sub(self.tick as i64).max(0)
                    });
                    let channels: serde_json::Map<String, Json> = f
                        .status
                        .damage_channels
                        .iter()
                        .filter(|(_, c)| c.valid() && c.expires_at > self.tick as i64)
                        .map(|(key, c)| {
                            (
                                key.clone(),
                                json!({"damage":c.damage,"interval":c.interval,
                            "movingInterval":c.moving_interval,"runningInterval":c.running_interval,
                            "remainingTicks":c.expires_at.saturating_sub(self.tick as i64),
                            "nextPulseTicks":c.next_tick.saturating_sub(self.tick as i64).max(0)}),
                            )
                        })
                        .collect();
                    if !channels.is_empty() {
                        state["damageChannels"] = json!(channels);
                    }
                    return Ok(state);
                }
                json!({"poison":0,"poisonProgress":0,"venom":0,"burnStacks":0,
                    "poisonImmunityTicks":0,"venomImmunityTicks":0})
            }
            "combat.preventStatusApplications" => {
                let values = a.v(0).as_array().ok_or_else(|| a.bad(0, "status kinds"))?;
                // Validate the complete request before changing any channel.
                let kinds: Vec<_> = values
                    .iter()
                    .map(|v| match v.as_str() {
                        Some("poison") => Ok("poison"),
                        Some("venom") => Ok("venom"),
                        Some("burn") => Ok("burn"),
                        Some("damage") => Ok("damage"),
                        _ => Err(a.bad(0, "poison, venom, burn or damage")),
                    })
                    .collect::<Result<_, _>>()?;
                let duration = a.int(1)?;
                {
                    let kinds: Vec<_> = kinds
                        .into_iter()
                        .map(|kind| match kind {
                            "poison" => kit_combat::StatusKind::Poison,
                            "venom" => kit_combat::StatusKind::Venom,
                            "burn" => kit_combat::StatusKind::Burn,
                            _ => kit_combat::StatusKind::Damage,
                        })
                        .collect();
                    return Ok(json!(self.world.combat.players.get_mut(&id).is_some_and(
                        |f| {
                            f.status
                                .prevent_applications(&kinds, self.tick as i64, duration)
                        }
                    )));
                }
            }
            "combat.protectVenom" => {
                let duration = a.int(0)?;
                return Ok(json!(self.world.combat.players.get_mut(&id).is_some_and(
                    |f| f.status.protect_venom(self.tick as i64, duration)
                )));
            }
            "combat.downgradeVenom" => {
                let interval =
                    a.int_or(0, self.world.rules.constants.combat.poison.poison_interval)?;
                let last_pulse = a.bool(1);
                json!(
                    self.world
                        .combat
                        .players
                        .get_mut(&id)
                        .is_some_and(|f| if last_pulse {
                            f.status.downgrade_venom_last_pulse(interval)
                        } else {
                            f.status.downgrade_venom(interval)
                        })
                )
            }
            "combat.reducePoison" => {
                let amount = a.int(0)?;
                json!(
                    self.world
                        .combat
                        .players
                        .get_mut(&id)
                        .is_some_and(|f| f.status.reduce_poison(amount))
                )
            }
            "combat.recentTicksRemaining" => {
                let remaining = self.world.players[&id].combat_timer.max(0);
                let remaining =
                    remaining.max(self.world.combat.players.get(&id).map_or(0, |fighter| {
                        if fighter.last_combat_clock < 0 {
                            return 0;
                        }
                        (self.world.rules.timers.active_combat.max(1)
                            - (self.tick as i64 - fighter.last_combat_clock))
                            .max(0)
                    }));
                json!(remaining)
            }
            "combat.isBeingAttacked" => json!(self.is_targeted(id)),
            "combat.target" => {
                let fighting = self.world.combat.players.get(&id).and_then(|f| f.target);
                fighting.or(self.cp(id).target).map_or(NULL, entity_json)
            }
            "combat.setTarget" => {
                let t = entity_of(a.v(0));
                self.cp(id).target = t;
                let p = self.p(id)?;
                match t {
                    Some(EntityRef::Npc(n)) => p.npc_combat = Some(n),
                    _ => {
                        p.npc_combat = None;
                        p.clear_interaction_target();
                    }
                }
                if let Some(f) = self.world.combat.players.get_mut(&id) {
                    f.target = t;
                }
                if t.is_none() {
                    self.cp(id).combat_generation += 1;
                }
                NULL
            }
            "combat.lifeIdentity" => json!(self.cp(id).actor_life_generation.to_string()),
            "combat.generation" => json!(self.cp(id).combat_generation),
            "combat.attribute" => self.combat_attribute(id, a.str(0)?),
            "combat.spellbook" => json!(self.varbit(id, self.world.rules.ids.varbits.spellbook)),
            "combat.spellId" => {
                let auto = self.cp(id).autocast.map(|(s, _)| s);
                let varbit = self.world.rules.ids.varbits.autocast_spell;
                json!(auto.unwrap_or_else(|| self.varbit(id, varbit)))
            }
            "combat.weaponCategory" => {
                json!(self.varbit(id, self.world.rules.ids.varbits.weapon_category))
            }
            "combat.weaponItemId" => {
                let worn = self.world.players[&id]
                    .record
                    .equipment
                    .worn(self.world.rules.ids.slots.weapon);
                self.prop(id, "combat.weaponItemId", json!(worn))
            }
            "combat.weaponItemId=" => {
                self.set_prop(id, "combat.weaponItemId", a.v(0).clone());
                NULL
            }
            "combat.autoRetaliate=" => {
                let on = a.bool(0);
                self.p(id)?.combat_rules.auto_retaliate = on;
                if let Some(f) = self.world.combat.players.get_mut(&id) {
                    f.auto_retaliate = on;
                }
                NULL
            }
            "combat.autocastEnabled" => json!(self.cp(id).autocast.is_some()),
            "combat.countQueuedInstantSpecialAttacks" => {
                let weapon = self.world.players[&id]
                    .record
                    .equipment
                    .worn(self.world.rules.ids.slots.weapon);
                let worn = i64::from(weapon) == num(a.v(0)).unwrap_or(-1);
                json!(if worn {
                    self.cp(id).instant_specials.len()
                } else {
                    0
                })
            }

            // ------------------------------------------------------------ statuses
            "statuses.activationToken" => {
                let name = a.str(0)?;
                let token = if a.v(1).as_bool().unwrap_or(false) {
                    self.cp(id).status_last_activation_token(name)
                } else {
                    self.cp(id).status_activation_token(name)
                };
                token.map_or(NULL, |v| json!(v))
            }
            "statuses.setActive" | "statuses.clearActive" => {
                let mut next = if m == "statuses.setActive" {
                    strings(a.v(0))
                } else {
                    Vec::new()
                };
                let ruleset = self.world.ruleset.clone();
                ruleset.filter_active_statuses(self.world, id, &mut next);
                let p = self.cp(id);
                let changed = p.prayers != next;
                let introduced = next.iter().any(|n| !p.prayers.contains(n));
                if !p.set_active_statuses(next, tick) {
                    return Err("status activation identity exhausted".into());
                }
                if introduced {
                    p.prayer_activated = tick;
                }
                json!(changed)
            }
            "statuses.quick" => json!(self.cp(id).quick_prayers),
            "statuses.setQuick" => {
                let next = strings(a.v(0));
                let p = self.cp(id);
                let changed = p.quick_prayers != next;
                p.quick_prayers = next;
                json!(changed)
            }
            "statuses.quickEnabled" => json!(self.cp(id).quick_prayers_enabled),
            "statuses.setQuickEnabled" => {
                self.cp(id).quick_prayers_enabled = a.bool(0);
                NULL
            }
            "statuses.resetDrainAccumulator" => {
                self.cp(id).prayer_drain = 0;
                NULL
            }

            // ------------------------------------------------------------ resource
            "resource.isActivated" => json!(self.cp(id).special_activated),
            "resource.setActivated" => {
                let mut on = a.bool(0);
                // A hitless special acts on the click and leaves the bar off.
                if on && crate::special::click(self.world, id, tick).is_some() {
                    let p = self.cp(id);
                    let changed = p.special_activated;
                    p.special_activated = false;
                    return Ok(json!(changed));
                }
                // The bar will not turn on without the energy for the weapon's special.
                let weapon = self.world.players[&id]
                    .record
                    .equipment
                    .worn(self.world.rules.ids.slots.weapon);
                let cost = self.world.rules.specials.get(&weapon).map(|s| s.cost);
                if on && cost.is_some_and(|c| self.world.players[&id].special_energy < c) {
                    crate::messages::chat(
                        self.world,
                        id,
                        "You do not have enough special attack energy.",
                    );
                    on = false;
                }
                let p = self.cp(id);
                let changed = p.special_activated != on;
                p.special_activated = on;
                json!(changed)
            }

            // ------------------------------------------------------------ interaction
            "interaction.hasRecentInput" => {
                json!(tick.saturating_sub(self.cp(id).last_input) <= RECENT_INPUT_TICKS)
            }
            "interaction.approachPlayer"
            | "interaction.approachTile"
            | "interaction.approachLoc" => {
                let target = if m == "interaction.approachPlayer" {
                    let t = a.player(0)?;
                    self.live(t)?;
                    ApproachTarget::Player(t)
                } else if m == "interaction.approachLoc" {
                    let t = a.v(0);
                    let (Some((x, y)), Some(level), Some(loc), Some(view), Some(identity)) = (
                        tile_of(&t["tile"]),
                        num(&t["level"]),
                        num(&t["locId"]),
                        num(&t["worldViewId"]),
                        t["identity"].as_str(),
                    ) else {
                        return Err(a.bad(0, "a captured location"));
                    };
                    let walking = num(&t["actorLevel"]).unwrap_or(level);
                    if view != self.world.content.world_view(id)
                        || self.world.players[&id].actor.level as i64 != walking
                    {
                        return Ok(json!(false));
                    }
                    let source = if t["sourceKey"].is_null() {
                        None
                    } else {
                        Some(
                            t["sourceKey"]
                                .as_str()
                                .ok_or_else(|| a.bad(0, "a source key"))?,
                        )
                    };
                    let Ok(walking) = i32::try_from(walking) else {
                        return Ok(json!(false));
                    };
                    let Ok((captured, _, _)) = crate::locations::capture_target(
                        self.world,
                        self.data,
                        id,
                        loc,
                        (x, y, walking),
                        source,
                        None,
                    ) else {
                        return Ok(json!(false));
                    };
                    if captured.identity != identity || i64::from(captured.level) != level {
                        return Ok(json!(false));
                    }
                    ApproachTarget::Loc(Box::new(captured))
                } else {
                    let t = a.v(0);
                    let (Some((x, y)), Some(level)) = (tile_of(t), num(&t["plane"])) else {
                        return Err(a.bad(0, "a plane tile"));
                    };
                    ApproachTarget::Tile(x, y, level as i32)
                };
                let scope_target = match &target {
                    ApproachTarget::Player(t) => Some(EntityRef::Player(*t)),
                    ApproachTarget::Tile(..) | ApproachTarget::Loc(..) => None,
                };
                let location = m == "interaction.approachLoc";
                let approach = Approach {
                    scope: Some(self.world.content.interaction_scope(id, scope_target)),
                    target,
                    range: if location { 1 } else { a.int(1)?.max(0) },
                    validate: a.handle(if location { 1 } else { 2 })?,
                    on_arrive: a.handle(if location { 2 } else { 3 })?,
                    can_arrive: if m == "interaction.approachPlayer" && !a.v(4).is_null() {
                        Some(a.handle(4)?)
                    } else {
                        None
                    },
                };
                self.cp(id).approach = Some(approach);
                json!(true)
            }

            // ------------------------------------------------------------ account
            "account.accountStage" => self.prop(id, "account.accountStage", json!(0)),
            "account.preferredMode" => self.prop(id, "account.preferredMode", NULL),
            "account.accountStage=" | "account.preferredMode=" => {
                self.set_prop(id, &m[..m.len() - 1], a.v(0).clone());
                NULL
            }
            "account.ignores" => {
                json!(crate::social::ignores(self.world, id, a.str(0)?))
            }
            "account.onlineTimeMs" => json!(
                self.world
                    .players
                    .get(&id)
                    .map_or(0, |p| p.online_time_ms)
                    .min(kit_core::MAX_SAFE_INTEGER as u64)
            ),

            // ------------------------------------------------------------ companion
            "companion.npcId" => self.cp(id).companion.map_or(NULL, |n| json!(n)),
            "companion.pause" => {
                self.cp(id).companion_paused_until = tick + a.int(0)?.max(0) as u64;
                NULL
            }

            // ------------------------------------------------------------ held losses
            "heldLosses.get" => self.cp(id).held_losses.as_ref().map_or(NULL, |g| {
                json!({
                    "location": { "x": g.tile.0, "y": g.tile.1, "level": g.tile.2 },
                    "ticks": g.ticks,
                    "items": g.items,
                })
            }),
            "heldLosses.set" => {
                let r = a.v(0);
                let loc = &r["location"];
                self.cp(id).held_losses = match (loc["x"].as_i64(), loc["y"].as_i64()) {
                    (Some(x), Some(y)) => Some(crate::host::HeldLosses {
                        tile: (x, y, loc["level"].as_i64().unwrap_or(0)),
                        ticks: r["ticks"].as_i64().unwrap_or(0),
                        items: r["items"].as_array().cloned().unwrap_or_default(),
                    }),
                    _ => None,
                };
                NULL
            }

            "instance.npcIds" => json!(self.cp(id).instance_npcs),

            _ => return Err(not_implemented(method)),
        })
    }

    /// `CombatAttributeStore.get` by name, from the fighter and the player.
    fn combat_attribute(&mut self, id: u32, name: &str) -> Json {
        let f = self.world.combat.players.get(&id);
        let p = &self.world.players[&id];
        match name {
            "combat.target" => f.and_then(|f| f.target).map_or(NULL, entity_json),
            "combat.attack_delay" => f.map_or(json!(-1), |f| json!(f.attack_delay)),
            "combat.auto_retaliate_enabled" => json!(p.combat_rules.auto_retaliate),
            "combat.special_attack_energy" => json!(p.special_energy * 10),
            "combat.last_attack_clock" => f.map_or(json!(-1), |f| json!(f.last_attack_clock)),
            "combat.last_combat_clock" => f.map_or(json!(-1), |f| json!(f.last_combat_clock)),
            "combat.last_pvp_attack_clock" => p
                .pvp
                .last_player_attack_tick(id)
                .map_or(json!(-1), |tick| json!(tick)),
            "combat.last_pvp_combat_clock" => p.pvp.last_pvp.map_or(json!(-1), |tick| json!(tick)),
            "combat.freeze_until_clock" => f.map_or(json!(0), |f| json!(f.freeze_until)),
            "combat.stun_until_clock" => json!(self.world.content.player(id).stun_until),
            "combat.is_dead" => json!(p.locked),
            "combat.special_attack_active" => json!(self.cp(id).special_activated),
            "combat.autocast_spell_id" => self.cp(id).autocast.map_or(json!(-1), |(s, _)| json!(s)),
            other => self.prop(id, other, NULL),
        }
    }

    // ---------------------------------------------------------------- npc.*

    /// The fighter's hp, else the spawn's (an NPC that cannot fight).
    fn npc_hp_set(&mut self, id: u32, hp: i64) {
        if let Some(f) = self.world.combat.npcs.get_mut(&id) {
            f.hp = hp as i32;
            return;
        }
        if let Some(n) = self.world.npcs.get_mut(&id) {
            n.spawn.hp = hp;
        }
    }

    /// `engageCombat` from content: target the player, face it, drop a path to a new target.
    pub(crate) fn npc_engage(&mut self, id: u32, player: u32) {
        let (Some(f), Some(n)) = (
            self.world.combat.npcs.get_mut(&id),
            self.world.npc_world.npcs.get_mut(&id),
        ) else {
            return;
        };
        if n.dead {
            return;
        }
        let target = Some(EntityRef::Player(player));
        if f.target != target {
            n.actor.clear_path();
        }
        f.target = target;
        n.in_combat = true;
        self.world.npcs.get_mut(&id).unwrap().interaction = PLAYER_INDEX_OFFSET + i64::from(player);
    }

    pub(crate) fn npc_view(&mut self, method: &str, m: &str, id: u32, a: Args) -> HostResult<Json> {
        let meta = self.world.npcs[&id].spawn.clone();
        // Reading an untouched actor must not publish a persistent metadata row.
        let c = self
            .world
            .content
            .npcs
            .get(&id)
            .cloned()
            .unwrap_or_default();
        Ok(match m {
            // A content rename, else the cache name.
            "name" => c.name.map(|n| json!(n)).unwrap_or_else(|| {
                let t = self.world.rules.npc_ops.get(&meta.type_id);
                t.map_or(NULL, |t| json!(t.name))
            }),
            "interactionGeneration" => json!(c.generation),
            "hp.damage" | "hp.heal" => {
                let amount = a.int(0)?.max(0);
                let hp = self.world.npc_hp(id);
                let next = if m == "hp.damage" {
                    (hp - amount).max(0)
                } else {
                    (hp + amount).min(meta.hp_max)
                };
                self.npc_hp_set(id, next);
                json!({ "current": next, "max": meta.hp_max })
            }
            "combat.species" => {
                self.world
                    .rules
                    .npc_types
                    .get(&meta.type_id)
                    .map_or(json!([]), |t| {
                        t.combat
                            .get("species")
                            .cloned()
                            .unwrap_or_else(|| json!([]))
                    })
            }
            "combat.isDead" => json!(self.world.npc_world.npcs.get(&id).is_none_or(|n| n.dead)),
            "combat.isInCombat" => json!(
                self.world.npc_world.npcs.get(&id).is_some_and(|n| !n.dead)
                    && matches!(
                        self.world.combat.npcs.get(&id).and_then(|f| f.target),
                        Some(EntityRef::Player(_))
                    )
            ),
            "combat.engage" => {
                let player = a.id(0, "$player")?;
                let from = &a.v(2);
                if let (Some(x), Some(y)) = (num(&from["tileX"]), num(&from["tileY"])) {
                    let (dx, dy) = ((x as i32 - meta.x).abs(), (y as i32 - meta.y).abs());
                    if dx.max(dy) > self.world.rules.constants.combat.npc_retreat_range {
                        return Ok(NULL);
                    }
                }
                self.npc_engage(id, player);
                NULL
            }
            "combat.targetPlayerId" => match self.world.combat.npcs.get(&id).and_then(|f| f.target)
            {
                Some(EntityRef::Player(p)) => json!(p),
                _ => NULL,
            },
            "combat.stat" => {
                let stat = a.str(0)?;
                let base = self
                    .world
                    .rules
                    .npc_types
                    .get(&meta.type_id)
                    .map(|t| t.combat_def());
                let current = self
                    .world
                    .combat
                    .npcs
                    .get(&id)
                    .and_then(|f| match &f.stats {
                        Stats::Npc(d) => Some(d),
                        _ => None,
                    });
                let read = |d: &kit_combat::NpcCombatDef| match stat {
                    "attack" => Some(d.attack_level),
                    "strength" => Some(d.strength_level),
                    "defence" => Some(d.defence_level),
                    "magic" => Some(d.magic_level),
                    "ranged" => Some(d.ranged_level),
                    _ => None,
                };
                match (current.and_then(read), base.as_ref().and_then(read)) {
                    (Some(current), Some(base)) => json!({"current":current,"base":base}),
                    _ => return Err(a.bad(0, "an available NPC combat stat")),
                }
            }
            "combat.drainStat" => {
                let (stat, amount) = (a.str(0)?, a.int(1)?.max(0));
                let floor = a.int_or(2, 0)?.max(0) as i32;
                let Some(Stats::Npc(def)) =
                    self.world.combat.npcs.get_mut(&id).map(|f| &mut f.stats)
                else {
                    return Ok(json!(0));
                };
                let level = match stat {
                    "attack" => &mut def.attack_level,
                    "strength" => &mut def.strength_level,
                    "defence" => &mut def.defence_level,
                    "magic" => &mut def.magic_level,
                    "ranged" => &mut def.ranged_level,
                    _ => return Err(a.bad(0, "an NPC combat stat")),
                };
                let current = (*level).max(0);
                let next = current.min(floor.max(current - amount as i32));
                *level = next;
                json!(current - next)
            }
            "combat.attribute" => c.attributes.get(a.str(0)?).cloned().unwrap_or(NULL),
            "movement.setPath" => {
                let steps: Vec<(i32, i32)> = a
                    .v(0)
                    .as_array()
                    .ok_or_else(|| a.bad(0, "an array of tiles"))?
                    .iter()
                    .filter_map(tile_of)
                    .collect();
                if let Some(n) = self.world.npc_world.npcs.get_mut(&id) {
                    n.actor.set_path(&steps, a.bool(1));
                }
                NULL
            }
            "movement.forceStep" | "movement.scriptedStep" => {
                let scripted = m == "movement.scriptedStep";
                let (x, y) = if scripted {
                    (
                        a.v(0)
                            .as_i64()
                            .and_then(|n| i32::try_from(n).ok())
                            .ok_or_else(|| a.bad(0, "an integer i32 coordinate"))?,
                        a.v(1)
                            .as_i64()
                            .and_then(|n| i32::try_from(n).ok())
                            .ok_or_else(|| a.bad(1, "an integer i32 coordinate"))?,
                    )
                } else {
                    (a.int(0)? as i32, a.int(1)? as i32)
                };
                let scope = crate::entities::npc_collision_scope(self.world, id);
                let Some(n) = self.world.npc_world.npcs.get_mut(&id) else {
                    return Ok(json!(false));
                };
                if scripted && n.dead {
                    return Ok(json!(false));
                }
                let ac = &n.actor;
                let previous = self.world.collision.scope();
                self.world.collision.set_scope(scope);
                let ok = if scripted {
                    let dx = i64::from(x) - i64::from(ac.tile_x);
                    let dy = i64::from(y) - i64::from(ac.tile_y);
                    dx.abs().max(dy.abs()) == 1
                        && [(ac.tile_x, ac.tile_y), (x, y)].into_iter().all(|(x, y)| {
                            (0..ac.size).all(|dx| {
                                (0..ac.size).all(|dy| {
                                    x.checked_add(dx).zip(y.checked_add(dy)).is_some_and(
                                        |(x, y)| {
                                            self.world
                                                .collision
                                                .flag_at(x, y, ac.level)
                                                .is_some_and(|flags| flags != -1)
                                        },
                                    )
                                })
                            })
                        })
                } else {
                    kit_world::can_actor_step(
                        &self.world.collision,
                        ac.tile_x,
                        ac.tile_y,
                        x,
                        y,
                        ac.level,
                        ac.size,
                    )
                };
                self.world.collision.set_scope(previous);
                if ok {
                    if scripted {
                        n.actor.push_scripted(x, y);
                    } else {
                        n.actor.set_path(&[(x, y)], false);
                    }
                }
                json!(ok)
            }
            "movement.teleport" => {
                let (x, y) = (a.int(0)? as i32, a.int(1)? as i32);
                let level = a.opt_int(2)?.map_or(meta.level, |l| l as i32);
                self.npc_teleport(id, x, y, level);
                NULL
            }
            "movement.isBeyondRetreatInteractionRange" => {
                let (x, y) = (a.int(0)? as i32, a.int(1)? as i32);
                json!(
                    (x - meta.x).abs().max((y - meta.y).abs())
                        > self.world.rules.constants.combat.npc_retreat_range
                )
            }
            "follower.state" => match c.companion {
                Some((owner, item)) => json!({ "ownerPlayerId": owner, "itemId": item }),
                None => NULL,
            },
            "follower.isPlayerFollower" => json!(c.companion.is_some()),
            _ => return Err(not_implemented(method)),
        })
    }

    pub(crate) fn npc_teleport(&mut self, id: u32, x: i32, y: i32, level: i32) {
        let w = &mut *self.world;
        let Some(n) = w.npc_world.npcs.get(&id) else {
            return;
        };
        let old = crate::world::npc_region_key(n.actor.tile_x, n.actor.tile_y, n.actor.level);
        w.npc_world.teleport(id, x, y, level);
        if let Some(b) = w.npc_regions.get_mut(&old) {
            b.remove(&id);
        }
        w.npc_regions.retain(|_, b| !b.is_empty());
        w.npc_regions
            .entry(crate::world::npc_region_key(x, y, level))
            .or_default()
            .insert(id);
        w.content.npcs.entry(id).or_default().generation += 1;
    }
}
