//! Special attacks (`SpecialAttackProvider`, `CombatEffectApplicator.applySpecialEffects`): the
//! pack's special table, the energy, the roll plan, and the effects of a landed special, with
//! the PvP rules (protection prayers, run energy, prayer drains, stat drains on players).

use kit_combat::{MaxHitSource, PhysicalDamageStat, RollPlan};
use kit_core::AttackType;
use kit_protocol::wire::ServerMessage;
use serde_json::Value as Json;

use crate::dispatch::num;
use crate::world::World;

/// The status a click special with `meleeDamageHalvedTicks` sets: incoming melee is halved
/// while it is on and the weapon is worn.
pub(crate) const MELEE_HALVED: &str = "melee_halved";

/// What a special does when it lands (`SpecialAttackEffect`).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Effects {
    pub freeze: i64,
    pub stun: i64,
    pub heal: f64,
    pub prayer: f64,
    /// Fractions of the current level: attack, strength, defence, ranged.
    pub drains: [f64; 4],
    pub defence_by_damage: f64,
    pub defence_only_by_damage: f64,
    pub magic_by_damage: bool,
    pub all_by_damage: bool,
    pub stat_by_damage: bool,
    /// Percent of the target's run energy moved to the attacker (PvP).
    pub run_energy: f64,
    pub poison: i64,
    pub venom: bool,
    pub guaranteed_first: bool,
    pub range_boost: i32,
    pub prayer_by_damage: bool,
    pub ignore_protection: bool,
    /// Ticks a landed hit turns off and locks the target's protection prayers (PvP).
    pub disable_protection: i64,
    /// The least a landed hit heals and restores when `heal` / `prayer` are set.
    pub heal_min: i64,
    pub prayer_min: i64,
    /// An absolute restoration cap; absent uses the unboosted level.
    pub prayer_maximum: Option<i64>,
    /// Use queued damage before impact mitigation and HP clipping instead of applied damage.
    pub prayer_from_pending: bool,
    /// The chance `poison` is inflicted (1 when unset).
    pub poison_chance: f64,
    /// Attack, Strength and Defence each lose this fraction of their base level plus `flat`
    /// on a landed hit; `demon` is the fraction against a demon.
    pub weaken: Option<Weaken>,
    /// A hit queued when the special lands for damage.
    pub follow_up: Option<FollowUp>,
    /// Pushes the target one tile away from the attacker.
    pub knockback: bool,
    /// Ticks after a stun ends before the target can be stunned again.
    pub stun_immunity: i64,
    /// Ticks after a stun ends before the target can be bound.
    pub bind_immunity: i64,
    /// A player target bleeds `per_tick` a tick until this share of the hit is dealt.
    pub bleed: Option<Bleed>,
}

/// `bleed`: Phantom Strike's damage over time on a player.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bleed {
    pub per_tick: i64,
    pub fraction: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Weaken {
    pub fraction: f64,
    pub demon: f64,
    pub flat: i64,
}

/// `followUpHit`: a hit `delay` ticks after the special lands, for `min..=max`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FollowUp {
    pub delay: i64,
    pub min: i64,
    pub max: i64,
    pub kind: AttackType,
    /// The target escapes it farther than this from the attacker.
    pub escape: Option<i32>,
    /// Heals the attacker by the damage dealt, up to this fraction of the target's max
    /// hitpoints and the cap (`heal_cap_pvp` on a player).
    pub heal_fraction: f64,
    pub heal_cap: i64,
    pub heal_cap_pvp: i64,
}

impl FollowUp {
    fn from_json(v: &Json) -> Option<Self> {
        v.as_object()?;
        let damage = num(&v["damage"]);
        Some(Self {
            delay: num(&v["delayTicks"]).unwrap_or(0).max(0),
            min: num(&v["minDamage"]).or(damage).unwrap_or(0).max(0),
            max: num(&v["maxDamage"]).or(damage).unwrap_or(0).max(0),
            kind: v["attackType"]
                .as_str()
                .map_or(AttackType::Magic, crate::rules::attack_type),
            escape: num(&v["maxDistance"]).map(|d| d as i32),
            heal_fraction: f(&v["healFraction"]),
            heal_cap: num(&v["healCap"]).unwrap_or(i64::MAX),
            heal_cap_pvp: num(&v["healCapPvp"])
                .or(num(&v["healCap"]))
                .unwrap_or(i64::MAX),
        })
    }
}

/// A hitless special that acts on the bar click (`onSpecialActivated`): Rampage, Sanctuary,
/// Power of Death.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ClickSpecial {
    pub cost: i64,
    pub anim: Option<i64>,
    pub graphic: Option<i64>,
    /// (skill, fraction of the current level) drained from the user.
    pub drains: Vec<(usize, f64)>,
    /// (skill, levels, levels per drained level) added to the current level.
    pub boosts: Vec<(usize, i64, f64)>,
    /// Ticks incoming melee is halved while the weapon stays worn.
    pub melee_halved: u64,
    /// Needs the user poisoned or envenomed: cures it, and the weapon's next landed hit
    /// deals at least the damage the next poison or venom hit would have.
    pub cure_for_next_hit: bool,
    /// Buffs the user and nearby players' next attack (the Soulflame horn's Entice).
    pub buff_nearby: Option<BuffNearby>,
}

/// Other players within `radius` (up to `max`, nearest first, each costing `energy_per`)
/// and the user get `buff` on their next attack of its kind within `buff.ticks`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct BuffNearby {
    pub radius: i32,
    pub max: usize,
    /// The user's varbits that override `radius` and `max`: each holds the setting plus one,
    /// 0 keeps the default.
    pub radius_varbit: Option<u32>,
    pub max_varbit: Option<u32>,
    /// A zone flag where every player qualifies, var checks or not.
    pub open_flag: Option<String>,
    /// Played on each other player buffed.
    pub target_graphic: Option<i64>,
    pub energy_per: i64,
    pub cooldown: u64,
    /// (varp, value) and (varbit, value) every other player must have.
    pub varps: Vec<(u32, i64)>,
    pub varbits: Vec<(u32, i64)>,
    /// Said when no one qualifies; nothing is spent.
    pub alone: String,
    /// Stored as the `NEXT_ATTACK_BUFF` state: `{ until, kind, npcSure, playerAccuracy }`.
    pub buff: Json,
    pub ticks: u64,
}

impl BuffNearby {
    fn from_json(b: &Json) -> Self {
        let pairs = |k: &str| {
            (b[k].as_array().into_iter().flatten())
                .filter_map(|p| Some((num(&p[0])? as u32, num(&p[1])?)))
                .collect()
        };
        Self {
            radius: num(&b["radius"]).unwrap_or(0) as i32,
            max: num(&b["max"]).unwrap_or(1).max(0) as usize,
            radius_varbit: num(&b["radiusVarbit"]).map(|v| v as u32),
            max_varbit: num(&b["maxVarbit"]).map(|v| v as u32),
            open_flag: b["openZoneFlag"].as_str().map(Into::into),
            target_graphic: num(&b["targetGraphicId"]).filter(|&g| g > 0),
            energy_per: num(&b["energyPer"]).unwrap_or(0),
            cooldown: num(&b["cooldownTicks"]).unwrap_or(0).max(0) as u64,
            varps: pairs("targetVarps"),
            varbits: pairs("targetVarbits"),
            alone: b["noTargets"].as_str().unwrap_or("").into(),
            buff: serde_json::json!({ "kind": b["kind"], "npcSure": b["npcSure"],
                "playerAccuracy": b["playerAccuracy"] }),
            ticks: num(&b["ticks"]).unwrap_or(0).max(0) as u64,
        }
    }
}

/// The `state` key holding a pending next-attack buff.
pub(crate) const NEXT_ATTACK_BUFF: &str = "nextAttackBuff";
/// The status a click special's cooldown runs under.
const CLICK_COOLDOWN: &str = "click_special_cooldown";

/// The `state` key holding `{ weapon, damage }` for a pending next-hit minimum.
pub(crate) const NEXT_HIT_MINIMUM: &str = "nextHitMinimum";

impl ClickSpecial {
    pub fn from_json(d: &Json) -> Option<Self> {
        let c = d["click"].as_object()?;
        let skill = |v: &Json| num(v).map(|s| s as usize);
        let list = |k: &str| {
            c.get(k)
                .and_then(Json::as_array)
                .cloned()
                .unwrap_or_default()
        };
        Some(Self {
            cost: num(&d["energyCost"]).unwrap_or(0).clamp(0, 100),
            anim: num(&d["animationId"]).filter(|&a| a > 0),
            graphic: num(&d["graphicId"]).filter(|&g| g > 0),
            drains: list("drain")
                .iter()
                .filter_map(|e| Some((skill(&e["skill"])?, f(&e["fraction"]))))
                .collect(),
            boosts: list("boost")
                .iter()
                .filter_map(|e| {
                    let per = f(&e["perDrained"]);
                    Some((skill(&e["skill"])?, num(&e["amount"]).unwrap_or(0), per))
                })
                .collect(),
            melee_halved: num(&c.get("meleeDamageHalvedTicks").cloned().unwrap_or_default())
                .unwrap_or(0)
                .max(0) as u64,
            cure_for_next_hit: c.get("curePoisonForNextHit") == Some(&Json::Bool(true)),
            buff_nearby: c.get("buffNearby").map(BuffNearby::from_json),
        })
    }
}

/// Runs the worn weapon's click special: `None` when it has none, else whether it ran.
pub(crate) fn click(world: &mut World, id: u32, tick: u64) -> Option<bool> {
    let p = world.players.get(&id)?;
    let weapon = p.record.equipment.worn(world.rules.ids.slots.weapon);
    let s = world.rules.click_specials.get(&weapon)?.clone();
    if p.special_energy < s.cost {
        crate::messages::chat(world, id, "You do not have enough special attack energy.");
        return Some(false);
    }
    let mut cost = s.cost;
    if let Some(b) = &s.buff_nearby {
        let cooling =
            (world.content.players.get(&id)).is_some_and(|c| c.status(CLICK_COOLDOWN, tick));
        if cooling {
            return Some(false);
        }
        let energy = world.players[&id].special_energy;
        let affordable = if b.energy_per > 0 {
            (energy / b.energy_per) as usize
        } else {
            b.max
        };
        let setting = |v: Option<u32>, default: i64| {
            let p = &world.players[&id].record.vars;
            v.map(|v| p.varbit(&world.rules.items, v))
                .filter(|&x| x > 0)
                .map_or(default, |x| x - 1)
        };
        let radius = setting(b.radius_varbit, i64::from(b.radius)) as i32;
        let max = setting(b.max_varbit, b.max as i64).max(0) as usize;
        let others = nearby(world, id, b, radius);
        if others.is_empty() {
            crate::messages::chat(world, id, &b.alone);
            deactivate(world, id);
            return Some(false);
        }
        let others = &others[..others.len().min(max).min(affordable)];
        cost = b.energy_per * others.len() as i64;
        let mut buff = b.buff.clone();
        buff["until"] = (tick + b.ticks).into();
        for &o in others.iter().chain([&id]) {
            (world.content.player(o).state).insert(NEXT_ATTACK_BUFF.into(), buff.clone());
        }
        for &o in others.iter().filter(|_| b.target_graphic.is_some()) {
            let spot = kit_protocol::actor::SpotAnimEvent {
                player_id: Some(i64::from(o)),
                spot_id: b.target_graphic.unwrap_or_default(),
                delay: Some(0),
                ..Default::default()
            };
            world.content.actors.spots.push(spot);
        }
        (world.content.player(id).statuses).insert(CLICK_COOLDOWN.into(), tick + b.cooldown);
    }
    if s.cure_for_next_hit {
        let status = world.combat.players.get(&id).map(|f| f.status.clone());
        let pending = status.map_or(0, |st| {
            (st.venom.map(|v| v.stage))
                .or(st.poison.map(|p| p.potency))
                .unwrap_or(0)
        });
        if pending <= 0 {
            deactivate(world, id);
            return Some(false);
        }
        if let Some(f) = world.combat.players.get_mut(&id) {
            (f.status.poison, f.status.venom) = (None, None);
        }
        let next = serde_json::json!({ "weapon": weapon, "damage": pending });
        world
            .content
            .player(id)
            .state
            .insert(NEXT_HIT_MINIMUM.into(), next);
    }
    let rules = &world.rules.items.skills;
    let p = world.players.get_mut(&id)?;
    p.special_energy -= cost;
    let mut drained = 0;
    let out = &mut world.content.out(id).skills;
    for &(skill, fraction) in &s.drains {
        let level = p.record.skills.current_level(rules, skill);
        let drain = (level as f64 * fraction).floor() as i64;
        p.record.skills.set_boost(rules, skill, level - drain);
        drained += drain;
        out.insert(skill);
    }
    for &(skill, amount, per) in &s.boosts {
        let level = p.record.skills.current_level(rules, skill);
        let gain = amount + (drained as f64 * per).floor() as i64;
        p.record.skills.set_boost(rules, skill, level + gain);
        out.insert(skill);
    }
    if let Some(a) = s.anim {
        p.queue_seq(a, 0, false);
    }
    if let Some(g) = s.graphic {
        world
            .content
            .actors
            .spots
            .push(kit_protocol::actor::SpotAnimEvent {
                player_id: Some(i64::from(id)),
                spot_id: g,
                delay: Some(0),
                ..Default::default()
            });
    }
    if s.melee_halved > 0 {
        let until = tick + s.melee_halved;
        (world.content.player(id).statuses).insert(MELEE_HALVED.into(), until);
    }
    deactivate(world, id);
    Some(true)
}

/// Other living players in `radius` on the user's level who pass its var checks (all of
/// them in an open zone), nearest first, then by id.
fn nearby(world: &World, id: u32, b: &BuffNearby, radius: i32) -> Vec<u32> {
    let me = &world.players[&id].actor;
    let items = &world.rules.items;
    let (x, y, level) = (me.tile_x.into(), me.tile_y.into(), me.level.into());
    let wv = world.content.world_view(id);
    let open =
        (b.open_flag.as_deref()).is_some_and(|f| world.rules.areas.flagged(f, x, y, level, wv));
    let mut out: Vec<(i32, u32)> = (world.players.values())
        .filter(|p| p.id != id && p.connected() && p.actor.level == me.level)
        .filter(|p| p.record.skills.hitpoints > 0)
        .filter(|p| open || b.varps.iter().all(|&(v, x)| p.record.vars.varp(v) == x))
        .filter(|p| {
            open || b
                .varbits
                .iter()
                .all(|&(v, x)| p.record.vars.varbit(items, v) == x)
        })
        .map(|p| {
            let d = (p.actor.tile_x - me.tile_x)
                .abs()
                .max((p.actor.tile_y - me.tile_y).abs());
            (d, p.id)
        })
        .filter(|&(d, _)| d <= radius)
        .collect();
    out.sort_unstable();
    out.into_iter().map(|(_, p)| p).collect()
}

/// A pending next-attack buff on an attack of its kind: a sure first roll on an NPC, or
/// more accuracy on a player. Spent by that attack; gone once expired.
pub(crate) fn next_attack_buff(
    world: &mut World,
    id: u32,
    kind: AttackType,
    target: kit_combat::EntityRef,
    plan: Option<RollPlan>,
) -> Option<RollPlan> {
    let tick = world.tick;
    let Some(c) = world.content.players.get_mut(&id) else {
        return plan;
    };
    let Some(b) = c.state.get(NEXT_ATTACK_BUFF) else {
        return plan;
    };
    if b["until"].as_u64().unwrap_or(0) <= tick {
        c.state.remove(NEXT_ATTACK_BUFF);
        return plan;
    }
    if b["kind"].as_str().map(crate::rules::attack_type) != Some(kind) {
        return plan;
    }
    let mut p = plan.unwrap_or_default();
    match target {
        kit_combat::EntityRef::Npc(_) => p.guaranteed_first_roll |= b["npcSure"] == true,
        kit_combat::EntityRef::Player(_) => {
            p.accuracy_multiplier *= b["playerAccuracy"].as_f64().unwrap_or(1.0);
        }
    }
    c.state.remove(NEXT_ATTACK_BUFF);
    Some(p)
}

/// `combat.queueInstantSpecial`: one bar click queues one instant special, reserving its
/// energy; a weapon without one is not handled.
pub(crate) fn queue_instant(world: &mut World, id: u32, tick: u64) -> Json {
    let weapon = world.players[&id]
        .record
        .equipment
        .worn(world.rules.ids.slots.weapon);
    let Some(s) = world.rules.specials.get(&weapon).filter(|s| s.instant) else {
        return serde_json::json!({ "handled": false, "insufficientEnergy": false });
    };
    let (cost, energy) = (s.cost, world.players[&id].special_energy);
    let lifetime = world.rules.constants.instant_special_ticks;
    let c = world.content.player(id);
    c.instant_specials.retain(|&t| t + lifetime > tick);
    let reserved = c.instant_specials.len() as i64 * cost;
    let short = energy - reserved < cost;
    if !short {
        c.instant_specials.push(tick);
        c.special_activated = true;
    }
    serde_json::json!({ "handled": true, "insufficientEnergy": short })
}

/// Drops clicks older than `instant_special_ticks` (the bar turns off when the last one
/// expires) and returns how many wait, for the worn instant special.
pub(crate) fn prune_instant(world: &mut World, id: u32, weapon: Option<i32>) -> u32 {
    let tick = world.tick;
    let lifetime = world.rules.constants.instant_special_ticks;
    let instant = weapon
        .and_then(|w| world.rules.specials.get(&w))
        .is_some_and(|s| s.instant);
    let Some(c) = world.content.players.get_mut(&id) else {
        return 0;
    };
    if c.instant_specials.is_empty() {
        return 0;
    }
    c.instant_specials
        .retain(|&t| instant && t + lifetime > tick);
    if c.instant_specials.is_empty() {
        deactivate(world, id);
        return 0;
    }
    c.instant_specials.len() as u32
}

/// Instant specials that fired leave the queue.
pub(crate) fn fired_instant(world: &mut World, id: u32) {
    if let Some(c) = world.content.players.get_mut(&id) {
        c.instant_specials.clear();
    }
}

/// Virulence's minimum on the weapon's next landed hit, through the target's protection
/// prayer; another weapon's attack drops it.
pub(crate) fn next_hit_minimum(
    world: &mut World,
    id: u32,
    weapon: Option<i32>,
    kind: AttackType,
    target: &kit_combat::Fighter,
    hits: &mut [kit_combat::HitEvaluation],
) {
    let Some(c) = world.content.players.get_mut(&id) else {
        return;
    };
    let Some(next) = c.state.get(NEXT_HIT_MINIMUM) else {
        return;
    };
    if next["weapon"].as_i64() != weapon.map(i64::from) {
        c.state.remove(NEXT_HIT_MINIMUM);
        return;
    }
    let Some(h) = hits.first_mut().filter(|h| h.landed) else {
        return;
    };
    let min = next["damage"].as_i64().unwrap_or(0).max(0);
    let min = match (target.overhead == Some(kind), &target.stats) {
        (false, _) => min,
        (true, kit_combat::Stats::Npc(_)) => 0,
        (true, _) => min * 6 / 10,
    };
    h.damage = h.damage.max(min).min(h.max_hit);
    c.state.remove(NEXT_HIT_MINIMUM);
}

/// Power of Death: melee on a player wielding a click special that halves it.
pub(crate) fn incoming_melee(world: &World, id: u32, tick: u64, damage: i64) -> i64 {
    let Some(p) = world.players.get(&id) else {
        return damage;
    };
    let weapon = p.record.equipment.worn(world.rules.ids.slots.weapon);
    let on = (world.content.players.get(&id)).is_some_and(|c| c.status(MELEE_HALVED, tick));
    let staff = world
        .rules
        .click_specials
        .get(&weapon)
        .is_some_and(|s| s.melee_halved > 0);
    if staff && on { damage / 2 } else { damage }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Special {
    pub name: String,
    pub cost: i64,
    pub accuracy: f64,
    pub damage: f64,
    pub hits: u32,
    pub kind: Option<AttackType>,
    pub anim: Option<i64>,
    pub graphic: Option<i64>,
    pub target_graphic: Option<i64>,
    pub effects: Effects,
    /// Fires on the bar click without waiting for the attack delay.
    pub instant: bool,
    /// The pack's def, for `resolveAmmoModifiers`.
    pub raw: Json,
}

fn f(v: &Json) -> f64 {
    v.as_f64().unwrap_or(0.0)
}

impl Special {
    /// `None` for a special the engine cannot run as an attack (instant buffs).
    pub fn from_json(d: &Json) -> Option<Self> {
        let e = &d["effects"];
        let effects = Effects {
            freeze: num(&e["freezeTicks"]).unwrap_or(0),
            stun: num(&e["stunTicks"]).unwrap_or(0),
            heal: f(&e["healFraction"]),
            prayer: f(&e["prayerFraction"]),
            drains: [
                f(&e["drainAttack"]),
                f(&e["drainStrength"]),
                f(&e["drainDefence"]),
                f(&e["drainRanged"]),
            ],
            defence_by_damage: f(&e["drainDefenceByDamage"]),
            defence_only_by_damage: f(&e["drainDefenceOnlyByDamage"]),
            magic_by_damage: e["drainMagicByDamage"] == true,
            all_by_damage: e["drainAllCombatByDamage"] == true,
            stat_by_damage: e["drainCombatStatByDamage"] == true,
            run_energy: f(&e["drainRunEnergy"]),
            poison: num(&e["applyPoison"]).unwrap_or(0),
            venom: e["applyVenom"] == true,
            guaranteed_first: e["guaranteedFirstHit"] == true,
            range_boost: num(&e["rangeBoost"]).unwrap_or(0) as i32,
            prayer_by_damage: e["drainPrayerByDamage"] == true,
            ignore_protection: e["ignoreProtectionPrayer"] == true,
            disable_protection: num(&e["disableProtectionPrayerTicks"]).unwrap_or(0),
            heal_min: num(&e["healMinimum"]).unwrap_or(0),
            prayer_min: num(&e["prayerMinimum"]).unwrap_or(0),
            prayer_maximum: num(&e["prayerMaximum"]).filter(|n| *n >= 0),
            prayer_from_pending: e["prayerDamageSource"] == "pending",
            poison_chance: e["poisonChance"].as_f64().unwrap_or(1.0),
            weaken: e["weaken"].as_object().map(|_| {
                let w = &e["weaken"];
                Weaken {
                    fraction: f(&w["fraction"]),
                    demon: w["demonFraction"].as_f64().unwrap_or(f(&w["fraction"])),
                    flat: num(&w["flat"]).unwrap_or(0),
                }
            }),
            follow_up: FollowUp::from_json(&e["followUpHit"]),
            knockback: e["knockback"] == true,
            stun_immunity: num(&e["stunImmunityTicks"]).unwrap_or(0),
            bind_immunity: num(&e["bindImmunityTicks"]).unwrap_or(0),
            bleed: e["bleed"].as_object().map(|_| Bleed {
                per_tick: num(&e["bleed"]["perTick"]).unwrap_or(0).max(1),
                fraction: f(&e["bleed"]["fraction"]),
            }),
        };
        let hits = num(&d["hitCount"]).unwrap_or(1).max(0) as u32;
        // Hitless buffs are click specials (`ClickSpecial`).
        if hits == 0 && effects.stun == 0 {
            return None;
        }
        let kind = d["attackType"].as_str().map(crate::rules::attack_type);
        Some(Self {
            name: d["name"].as_str().unwrap_or("").into(),
            cost: num(&d["energyCost"]).unwrap_or(0).clamp(0, 100),
            accuracy: d["accuracyMultiplier"].as_f64().unwrap_or(1.0),
            damage: d["damageMultiplier"].as_f64().unwrap_or(1.0),
            hits,
            kind,
            anim: num(&d["animationId"]).filter(|&a| a > 0),
            graphic: num(&d["graphicId"]).filter(|&g| g > 0),
            target_graphic: num(&d["targetGraphicId"]).filter(|&g| g > 0),
            effects,
            instant: d["instant"] == true,
            raw: d.clone(),
        })
    }

    /// `resolveAmmoModifiers`: (damage multiplier, min and max per hit) for the worn ammo.
    pub fn ammo(&self, ammo: Option<i32>) -> (f64, Option<i64>, Option<i64>) {
        let mods = &self.raw["ammoModifiers"];
        let m = ammo
            .map(|a| &mods[a.to_string()])
            .filter(|m| m.is_object())
            .or_else(|| Some(&mods["default"]).filter(|m| m.is_object()));
        match m {
            Some(m) => (
                m["damageMultiplier"].as_f64().unwrap_or(self.damage),
                num(&m["minDamagePerHit"]),
                num(&m["maxDamagePerHit"]),
            ),
            None => (
                self.damage,
                num(&self.raw["minDamagePerHit"]),
                num(&self.raw["maxDamagePerHit"]),
            ),
        }
    }

    /// `handleNormalAttack`: the plan `normalRoll` gives the weapon's ordinary attacks.
    pub fn normal_plan(&self, style_slot: i64) -> Option<RollPlan> {
        let r = &self.raw["normalRoll"];
        normal_roll(r, style_slot)
    }

    /// The roll plan of one special (`handleSpecialAttack`'s generic path).
    pub fn plan(&self, ammo: Option<i32>) -> RollPlan {
        let (damage, _, _) = self.ammo(ammo);
        let hitless = self.hits == 0;
        let mut plan = RollPlan {
            hit_count: self.hits.max(1),
            accuracy_multiplier: self.accuracy,
            damage_multiplier: damage,
            roll_attack_type: self.kind,
            damage_type: self.kind,
            guaranteed_first_roll: self.effects.guaranteed_first,
            guaranteed_hit: hitless,
            max_hit_override: hitless.then_some(0),
            ignore_protection: self.effects.ignore_protection,
            ..RollPlan::default()
        };
        apply_roll(&mut plan, &self.raw["roll"]);
        plan
    }
}

/// Data-authored ordinary attacks share the special-attack roll vocabulary.
pub(crate) fn normal_roll(r: &Json, style_slot: i64) -> Option<RollPlan> {
    if !r.is_object() {
        return None;
    }
    let mut plan = RollPlan::default();
    apply_roll(&mut plan, r);
    style_rolls(&mut plan, r, style_slot);
    Some(plan)
}

/// The registry's `roll` overrides (`WeaponSpecialAttackTraitOverrides`) on a plan.
fn apply_roll(plan: &mut RollPlan, r: &Json) {
    if !r.is_object() {
        return;
    }
    let kind = |k: &str| r[k].as_str().map(crate::rules::attack_type);
    let index = |k: &str| num(&r[k]).map(|v| v.clamp(0, 2) as u8);
    let float = |k: &str| r[k].as_f64();
    // Bound content-authored work and reject fractional/negative counts.
    let count = |k: &str| r[k].as_u64().filter(|n| (1..=32).contains(n));
    if let Some(n) = count("hitCount") {
        plan.hit_count = n as u32;
    }
    if let Some(n) = count("maximumHitSplitCount") {
        plan.max_hit_split = n as u32;
    }
    plan.base_cast_xp = float("baseCastXp").filter(|xp| xp.is_finite() && *xp >= 0.0);
    if let Some(m) = index("meleeAttackBonusIndex") {
        plan.melee_attack_index = Some(m);
        plan.melee_defence_index = Some(m);
    }
    plan.melee_defence_index = index("meleeDefenceBonusIndex").or(plan.melee_defence_index);
    plan.roll_attack_type = kind("rollAttackType").or(plan.roll_attack_type);
    plan.defence_roll_attack_type = kind("defenceRollAttackType").or(plan.defence_roll_attack_type);
    plan.damage_type = kind("damageType").or(plan.damage_type);
    if let Some(fallback) = r["accuracyMissFallback"].as_object() {
        let parse = |key: &str| match fallback.get(key)?.as_str()? {
            "melee" => Some(AttackType::Melee),
            "ranged" => Some(AttackType::Ranged),
            "magic" => Some(AttackType::Magic),
            _ => None,
        };
        plan.accuracy_miss_fallback =
            parse("defenceType")
                .zip(parse("damageType"))
                .map(
                    |(defence_type, damage_type)| kit_combat::AccuracyMissFallback {
                        defence_type,
                        damage_type,
                        ignore_protection: fallback
                            .get("ignoreProtectionPrayer")
                            .is_some_and(|v| *v == true),
                    },
                );
    }
    if let Some(stages) = r["damageMultiplierStages"].as_array() {
        plan.damage_stages = stages.iter().map(|v| (f(v), false)).collect();
        plan.damage_multiplier = 1.0;
    } else if r["damageMultiplierRoundsUp"] == true {
        plan.damage_stages = vec![(plan.damage_multiplier, true)];
        plan.damage_multiplier = 1.0;
    }
    plan.shared_accuracy_across_hits |= r["sharedAccuracyRollAcrossHits"] == true;
    plan.accuracy_requires_previous_hit |= r["accuracyRequiresPreviousHit"] == true;
    plan.guaranteed_hit |= r["guaranteedHit"] == true;
    plan.guaranteed_roll_hit =
        num(&r["guaranteedRollHit"]).map_or(plan.guaranteed_roll_hit, |h| h.max(0) as u32);
    plan.physical_damage_stat = match r["physicalDamageStat"].as_str() {
        Some("strength") => Some(PhysicalDamageStat::Strength),
        Some("ranged") => Some(PhysicalDamageStat::Ranged),
        _ => plan.physical_damage_stat,
    };
    plan.max_hit_source = match r["maximumHitSource"].as_str() {
        Some("physical_melee") => Some(MaxHitSource::PhysicalMelee),
        Some("physical_ranged") => Some(MaxHitSource::PhysicalRanged),
        Some("magic") => Some(MaxHitSource::Magic),
        Some("visible_magic") => num(&r["visibleMagicMaximumHit"]).map(MaxHitSource::VisibleMagic),
        _ => plan.max_hit_source,
    };
    plan.min_damage_multiplier =
        float("minimumDamageMultiplier").unwrap_or(plan.min_damage_multiplier);
    plan.max_damage_multiplier =
        float("maximumDamageMultiplier").unwrap_or(plan.max_damage_multiplier);
    plan.accuracy_rolls =
        num(&r["accuracyRollCount"]).map_or(plan.accuracy_rolls, |n| n.max(1) as u32);
    plan.attack_level_multiplier =
        float("attackLevelMultiplier").unwrap_or(plan.attack_level_multiplier);
    plan.strength_level_multiplier =
        float("strengthLevelMultiplier").unwrap_or(plan.strength_level_multiplier);
    if let Some(d) = r["hitDelayTicks"].as_array() {
        plan.hit_delays = d.iter().filter_map(num).collect();
    }
    plan.attack_speed_delta = num(&r["attackSpeedDeltaTicks"]).unwrap_or(0) as i32;
    plan.attack_speed_delta_on_hit = r["attackSpeedDeltaOnHitTicks"]
        .as_i64()
        .and_then(|v| i32::try_from(v).ok())
        .unwrap_or(0);
    if let Some(value) = r.get("currentHealthCost") {
        let count = |key: &str| value[key].as_u64().and_then(|n| u32::try_from(n).ok());
        // Preserve a malformed declaration as invalid, so core refuses it before
        // any payment instead of silently allowing an attack with a free cost.
        plan.current_health_cost = Some(
            count("numerator")
                .zip(count("denominator"))
                .unwrap_or((0, 0)),
        );
    }
}

/// One accuracy roll on the style slots `singleAccuracyRollStyleSlots` names.
fn style_rolls(plan: &mut RollPlan, r: &Json, slot: i64) {
    let single = r["singleAccuracyRollStyleSlots"].as_array();
    if single.is_some_and(|s| s.iter().any(|v| v.as_i64() == Some(slot))) {
        plan.accuracy_rolls = 1;
    }
}

pub(crate) fn style_slot(world: &World, id: u32) -> i64 {
    world.players.get(&id).map_or(0, |p| {
        p.record.vars.varp(world.rules.ids.varps.attack_style)
    })
}

/// Why the special is refused on this target, before its energy is spent: too large to
/// move, or still stunned or immune to a stun.
pub(crate) fn refusal(s: &Special, target: &kit_combat::Fighter, clock: i64) -> Option<String> {
    let r = &s.raw["roll"];
    if let Some(max) = num(&r["maximumTargetSize"])
        && i64::from(target.size.max(1)) > max
    {
        let text = r["targetTooLargeMessage"].as_str().unwrap_or("");
        return Some(text.into());
    }
    let e = &s.effects;
    (e.stun > 0 && e.stun_immunity > 0 && clock < target.stun_until + e.stun_immunity)
        .then(String::new)
}

/// Required gear is checked before any special energy is debited.
pub(crate) fn equipment_refusal(s: &Special, world: &World, id: u32) -> Option<String> {
    let required = s.raw["roll"]["requiredEquipment"].as_array()?;
    let equipment = &world.players.get(&id)?.record.equipment;
    let complete = required.iter().all(|part| {
        let Some(slot) = part["slot"]
            .as_u64()
            .and_then(|slot| usize::try_from(slot).ok())
        else {
            return false;
        };
        equipment.qty.get(slot) == Some(&1)
            && equipment.items.get(slot).is_some_and(|item| {
                part["itemIds"]
                    .as_array()
                    .is_some_and(|ids| ids.iter().any(|id| id.as_i64() == Some(i64::from(*item))))
            })
    });
    (!complete).then(|| {
        s.raw["roll"]["equipmentFailureMessage"]
            .as_str()
            .unwrap_or("You do not have the required equipment.")
            .to_string()
    })
}

/// The parts of a plan that read the fight: missing levels, the visible-Ranged max hit, a
/// large target's extra hit. Area targets are selected from live combat actors by ScriptHooks.
pub(crate) fn situational(
    s: &Special,
    plan: &mut RollPlan,
    world: &World,
    id: u32,
    ammo: Option<i32>,
    target: &kit_combat::Fighter,
) {
    situational_roll(&s.raw["roll"], plan, world, id, ammo, target);
}

/// Live fight inputs are shared by ordinary and special attack roll descriptions.
pub(crate) fn situational_roll(
    r: &Json,
    plan: &mut RollPlan,
    world: &World,
    id: u32,
    ammo: Option<i32>,
    target: &kit_combat::Fighter,
) {
    let Some(p) = world.players.get(&id) else {
        return;
    };
    style_rolls(plan, r, style_slot(world, id));
    let conversion = &r["burnConversion"];
    if let (Some(cap), Some(fraction)) = (
        conversion["maximumBonus"].as_i64().filter(|v| *v >= 0),
        conversion["minimumFraction"]
            .as_f64()
            .filter(|v| v.is_finite() && (0.0..=1.0).contains(v)),
    ) {
        let remaining = target
            .status
            .burn
            .as_ref()
            .map_or(0, |b| b.remaining_damage())
            .min(cap);
        plan.max_damage_bonus = plan.max_damage_bonus.saturating_add(remaining);
        plan.min_damage_bonus = plan
            .min_damage_bonus
            .saturating_add((remaining as f64 * fraction).floor() as i64);
        plan.consume_burn = true;
    }
    let skills = &world.rules.items.skills;
    let m = &r["damagePerMissingLevel"];
    if let (Some(skill), Some(per)) = (num(&m["skill"]), m["perLevel"].as_f64()) {
        let skill = skill as usize;
        let base = p.record.skills.skills.get(skill).map_or(0, |k| k.base);
        let missing = (base - p.record.skills.current_level(skills, skill)).max(0);
        plan.damage_multiplier *= 1.0 + missing as f64 * per;
    }
    if r["maximumHitSource"] == "visible_ranged" {
        // The visible level, a flat style bonus and only the ammo's ranged strength.
        let level = p
            .record
            .skills
            .current_level(skills, world.rules.ids.skills.ranged);
        let strength = ammo
            .and_then(|a| world.rules.worn.get(&a))
            .map_or(0, |w| w.bonuses[kit_core::bonus::RANGED_STRENGTH]);
        let bonus = num(&r["visibleRangedStyleBonus"]).unwrap_or(0);
        plan.max_hit_override = Some(kit_combat::ranged_max_hit(
            level.max(0) + bonus,
            i64::from(strength),
        ));
    }
    let large = &r["largeTargetExtraHit"];
    if let Some(min) = num(&large["minimumSize"])
        && i64::from(target.size) >= min
    {
        plan.hit_count = 2;
        plan.hit_accuracy = vec![1.0, large["accuracyMultiplier"].as_f64().unwrap_or(1.0)];
    }
}

/// Turns the special attack bar off (`resource.setActivated(false)` and its varp).
pub(crate) fn deactivate(world: &mut World, id: u32) {
    world.content.player(id).special_activated = false;
    let varp = world.rules.ids.varps.special_attack;
    if let Some(p) = world.players.get_mut(&id) {
        p.record.vars.set_varp(&world.rules.items, varp, 0);
    }
    world.content.out(id).vars.push(ServerMessage::Varp {
        varp_id: i64::from(varp),
        value: 0,
    });
    crate::services::send_combat_state(world, id);
}

/// The special the player could use now: its weapon has one and the energy covers it.
pub(crate) fn ready(world: &World, id: u32, weapon: Option<i32>) -> Option<&Special> {
    let p = world.players.get(&id)?;
    let s = world.rules.specials.get(&weapon?)?;
    let on = world
        .content
        .players
        .get(&id)
        .is_some_and(|c| c.special_activated);
    (on && p.special_energy >= s.cost).then_some(s)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn health_cost_parser_preserves_invalid_declarations_for_core_refusal() {
        let p=normal_roll(&json!({"currentHealthCost":{"numerator":1,"denominator":4},"attackSpeedDeltaOnHitTicks":-1}),0).unwrap();
        assert_eq!(p.current_health_cost, Some((1, 4)));
        assert_eq!(p.attack_speed_delta_on_hit, -1);
        for value in [
            Json::Null,
            json!(0),
            json!({}),
            json!({"numerator":-1,"denominator":4}),
            json!({"numerator":1.5,"denominator":4}),
            json!({"numerator":1,"denominator":"4"}),
        ] {
            assert_eq!(
                normal_roll(&json!({"currentHealthCost":value}), 0)
                    .unwrap()
                    .current_health_cost,
                Some((0, 0))
            );
        }
        assert_eq!(
            normal_roll(&json!({}), 0).unwrap().current_health_cost,
            None
        );
    }

    #[test]
    fn normal_roll_parses_only_complete_known_accuracy_fallback_categories() {
        let p = normal_roll(
            &serde_json::json!({"accuracyMissFallback":{
                "defenceType":"magic", "damageType":"ranged", "ignoreProtectionPrayer":true
            }}),
            0,
        )
        .unwrap();
        assert_eq!(
            p.accuracy_miss_fallback,
            Some(kit_combat::AccuracyMissFallback {
                defence_type: AttackType::Magic,
                damage_type: AttackType::Ranged,
                ignore_protection: true,
            })
        );
        for invalid in [
            serde_json::json!(null),
            serde_json::json!(true),
            serde_json::json!({"defenceType":"magic"}),
            serde_json::json!({"defenceType":"unknown", "damageType":"magic"}),
            serde_json::json!({"defenceType":"magic", "damageType":4}),
        ] {
            assert_eq!(
                normal_roll(&serde_json::json!({"accuracyMissFallback":invalid}), 0)
                    .unwrap()
                    .accuracy_miss_fallback,
                None
            );
        }
    }

    #[test]
    fn ordinary_rolls_accept_bounded_hit_counts_and_maximum_splits() {
        assert!(normal_roll(&Json::Null, 0).is_none());
        assert_eq!(normal_roll(&json!({}), 0), Some(RollPlan::default()));
        let r = json!({"hitCount":2,"maximumHitSplitCount":2,"hitDelayTicks":[0,1],"accuracyRequiresPreviousHit":true});
        let p = normal_roll(&r, 0).unwrap();
        assert_eq!((p.hit_count, p.max_hit_split), (2, 2));
        assert_eq!(p.hit_delays, vec![0, 1]);
        assert!(!p.shared_accuracy_across_hits);
        assert!(p.accuracy_requires_previous_hit);
        let s = Special::from_json(&json!({"hitCount":1,"normalRoll":r})).unwrap();
        assert_eq!(s.normal_plan(0), Some(p));
        for n in [
            json!(0),
            json!(-1),
            json!(1.5),
            json!(33),
            json!("2"),
            Json::Null,
        ] {
            let p = normal_roll(&json!({"hitCount":n,"maximumHitSplitCount":n}), 0).unwrap();
            assert_eq!((p.hit_count, p.max_hit_split), (1, 1));
        }
        for flag in [json!(false), json!(1), json!("true"), Json::Null] {
            assert!(
                !normal_roll(&json!({"accuracyRequiresPreviousHit":flag}), 0)
                    .unwrap()
                    .accuracy_requires_previous_hit
            );
        }
    }

    #[test]
    fn physical_damage_stat_overrides_are_explicit_and_invalid_values_preserve_the_plan() {
        let mut plan = RollPlan::default();
        apply_roll(&mut plan, &json!({"physicalDamageStat":"strength"}));
        assert_eq!(
            plan.physical_damage_stat,
            Some(PhysicalDamageStat::Strength)
        );
        apply_roll(&mut plan, &json!({"physicalDamageStat":"invalid"}));
        assert_eq!(
            plan.physical_damage_stat,
            Some(PhysicalDamageStat::Strength)
        );
        apply_roll(&mut plan, &json!({"physicalDamageStat":"ranged"}));
        assert_eq!(plan.physical_damage_stat, Some(PhysicalDamageStat::Ranged));
    }

    #[test]
    fn hitless_buffs_are_not_attacks_but_shove_is() {
        let buff = json!({ "name": "Rampage", "energyCost": 100, "hitCount": 0, "effects": {} });
        assert!(Special::from_json(&buff).is_none());
        let shove = json!({ "name": "Shove", "energyCost": 25, "hitCount": 0, "effects": { "stunTicks": 5 } });
        let p = Special::from_json(&shove).unwrap().plan(None);
        assert_eq!(
            (p.hit_count, p.max_hit_override, p.guaranteed_hit),
            (1, Some(0), true)
        );
    }
}
