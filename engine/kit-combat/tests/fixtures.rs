//! Differential tests against `fixtures/combat.json`, dumped from the TypeScript combat code
//! by `fixtures/generate-combat.ts`.

mod support;

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::OnceLock;

use kit_combat::*;
use kit_core::Mulberry32;
use serde_json::Value;

fn data() -> &'static Value {
    static DATA: OnceLock<Value> = OnceLock::new();
    DATA.get_or_init(|| {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../fixtures/combat.json");
        serde_json::from_slice(&std::fs::read(path).expect("run fixtures/generate-combat.ts"))
            .unwrap()
    })
}

fn int(v: &Value) -> i64 {
    v.as_i64().unwrap_or_else(|| panic!("not an integer: {v}"))
}

fn kind(v: &Value) -> AttackType {
    match v.as_str().unwrap() {
        "melee" => AttackType::Melee,
        "ranged" => AttackType::Ranged,
        "magic" => AttackType::Magic,
        k => panic!("attack type {k}"),
    }
}

fn style(v: &Value) -> Option<Style> {
    Some(match v.as_str()? {
        "accurate" => Style::Accurate,
        "aggressive" => Style::Aggressive,
        "controlled" => Style::Controlled,
        "defensive" => Style::Defensive,
        "rapid" => Style::Rapid,
        "longrange" => Style::Longrange,
        _ => return None,
    })
}

fn skill_id(s: CombatSkill) -> i64 {
    match s {
        CombatSkill::Attack => 0,
        CombatSkill::Defence => 1,
        CombatSkill::Strength => 2,
        CombatSkill::Hitpoints => 3,
        CombatSkill::Ranged => 4,
        CombatSkill::Magic => 6,
    }
}

fn prayer(name: &str) -> PrayerBonus {
    let p = &data()["prayers"][name];
    let f = |k: &str| p[k].as_f64().unwrap_or(0.0);
    PrayerBonus {
        attack: f("attack"),
        strength: f("strength"),
        defence: f("defence"),
        ranged: f("ranged"),
        ranged_strength: f("ranged_strength"),
        magic: f("magic"),
        magic_damage: f("magic_damage"),
    }
}

fn player(v: &Value, defence_style: Option<Style>) -> PlayerCombat {
    let lv = |k: &str| v["levels"][k].as_i64().unwrap_or(1) as i32;
    let mut bonuses = [0; 14];
    for (i, b) in v["bonuses"].as_array().unwrap().iter().enumerate() {
        bonuses[i] = int(b) as i32;
    }
    PlayerCombat {
        attack: lv("attack"),
        strength: lv("strength"),
        defence: lv("defence"),
        ranged: lv("ranged"),
        magic: lv("magic"),
        prayers: v["prayers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| prayer(p.as_str().unwrap()))
            .collect(),
        bonuses,
        bonus_milli: [0; 14],
        melee_bonus_index: v["meleeBonusIndex"].as_u64().map(|i| i as u8),
        defence_style,
        defence_attack_type: Some(AttackType::Melee),
    }
}

/// An NPC profile over `DEFAULT_NPC_COMBAT_PROFILE`.
fn npc(v: &Value) -> NpcCombatDef {
    let g = |k: &str, d: i64| v.get(k).and_then(Value::as_i64).unwrap_or(d) as i32;
    NpcCombatDef {
        attack_level: g("attackLevel", 1),
        strength_level: g("strengthLevel", 1),
        defence_level: g("defenceLevel", 1),
        magic_level: g("magicLevel", 1),
        ranged_level: g("rangedLevel", 1),
        attack_bonus: g("attackBonus", 0),
        strength_bonus: g("strengthBonus", 0),
        magic_bonus: g("magicBonus", 0),
        ranged_bonus: g("rangedBonus", 0),
        defence_stab: g("defenceStab", 0),
        defence_slash: g("defenceSlash", 0),
        defence_crush: g("defenceCrush", 0),
        defence_magic: g("defenceMagic", 0),
        defence_ranged: g("defenceRanged", 0),
        defence_ranged_light: v
            .get("defenceRangedLight")
            .and_then(Value::as_i64)
            .map(|x| x as i32),
        defence_ranged_standard: v
            .get("defenceRangedStandard")
            .and_then(Value::as_i64)
            .map(|x| x as i32),
        defence_ranged_heavy: v
            .get("defenceRangedHeavy")
            .and_then(Value::as_i64)
            .map(|x| x as i32),
        max_hit: g("maxHit", 1),
        attack_speed: g("attackSpeed", 4),
        attack_style: match v.get("attackStyle").and_then(Value::as_str) {
            Some("stab") => Some(0),
            Some("slash") => Some(1),
            Some("crush") => Some(2),
            _ => None,
        },
        flat_armour: g("flatArmour", 0),
    }
}

fn hitsplat_ids() -> HitsplatIds {
    let h = &data()["hitsplatIds"];
    let g = |k: &str| int(&h[k]) as i32;
    HitsplatIds {
        block: g("block"),
        damage: g("damage"),
        damage_max: g("damageMax"),
        poison: g("poison"),
        poison_max: g("poisonMax"),
        venom: g("venom"),
        burn: 0,
    }
}

#[test]
fn formula_tables() {
    let d = data();
    for row in d["hitChance"].as_array().unwrap() {
        assert_eq!(
            hit_chance(int(&row[0]), int(&row[1])),
            int(&row[2]),
            "{row}"
        );
    }
    for row in d["maxHits"].as_array().unwrap() {
        assert_eq!(
            melee_max_hit(int(&row[0]), int(&row[1])),
            int(&row[2]),
            "{row}"
        );
        assert_eq!(
            ranged_max_hit(int(&row[0]), int(&row[1])),
            int(&row[3]),
            "{row}"
        );
    }

    for row in d["xp"].as_array().unwrap() {
        let got: Vec<(i64, f64)> = combat_xp(
            int(&row["damage"]),
            kind(&row["type"]),
            style(&row["style"]),
            row["spellXp"].as_f64().unwrap(),
            &support::constants().xp,
        )
        .into_iter()
        .map(|(s, xp)| (skill_id(s), xp))
        .collect();
        let want: Vec<(i64, f64)> = row["awards"]
            .as_array()
            .unwrap()
            .iter()
            .map(|a| (int(&a[0]), a[1].as_f64().unwrap()))
            .collect();
        assert_eq!(got, want, "{row}");
    }
}

#[test]
fn roll_profile_grid() {
    let d = data();
    let shared = &d["gridShared"];
    let p1_def = style(&shared["player1DefenceStyle"]);
    let p2_def = style(&shared["player2"]["defenceStyle"]);
    let rows = d["grid"].as_array().unwrap();
    let key = |row: &Value| {
        let mut fields = row.as_object().unwrap().clone();
        fields.remove("out");
        fields.remove("style");
        serde_json::to_string(&fields).unwrap()
    };
    let rapid: BTreeMap<_, _> = rows
        .iter()
        .filter(|r| r["type"] == "ranged" && r["style"] == "rapid")
        .map(|r| (key(r), &r["out"]))
        .collect();
    let mut corrected = 0;
    for row in rows {
        let p1 = player(&row["player"], p1_def);
        let mut p2 = player(&shared["player2"], p2_def);
        if row["p2Steel"].as_bool().unwrap() {
            p2.prayers = vec![prayer("steel_skin")];
        }
        let n = npc(&shared["npcs"][int(&row["npc"]) as usize]);
        let at = |s: Stats| Fighter::new(s, 3200, 3200, 0, 50);
        let (attacker, target) = match row["dir"].as_str().unwrap() {
            "pvn" => (at(Stats::Player(p1)), at(Stats::Npc(n))),
            "nvp" => (at(Stats::Npc(n)), at(Stats::Player(p1))),
            _ => (at(Stats::Player(p1)), at(Stats::Player(p2))),
        };
        let npc_attacker = !attacker.is_player();
        let mut traits = Traits::new(
            kind(&row["type"]),
            if npc_attacker {
                None
            } else {
                style(&row["style"])
            },
            1,
            4,
        );
        let mut rules = support::rules();
        if traits.kind == AttackType::Magic {
            traits.spell = Some(3273);
            let base = row["spellBaseMaxHit"].as_i64().unwrap();
            rules.spells.insert(
                3273,
                SpellDef {
                    base_max_hit: base,
                    base_xp: 0.0,
                },
            );
        }
        let plan = RollPlan::default();
        let ctx = RollCtx {
            traits: &traits,
            attack_clock: 10,
            attacker: &attacker,
            target: &target,
            target_ref: if target.is_player() {
                EntityRef::Player(2)
            } else {
                EntityRef::Npc(2)
            },
            plan: &plan,
        };
        let r = roll_profile(&ctx, &rules, &mut NoHooks);
        let chance = hit_chance(
            attack_roll(r.effective_attack, r.attack_bonus),
            defence_roll(r.effective_defence, r.defence_bonus),
        );
        let got = [
            r.effective_attack,
            r.attack_bonus,
            r.effective_defence,
            r.defence_bonus,
            r.max_hit,
            chance,
        ];
        // The historical TS dump gave ranged Longrange the powered-magic +1.
        // Its otherwise-identical Rapid row is the independent, unboosted oracle.
        let expected = if row["type"] == "ranged" && row["style"] == "longrange" && !npc_attacker {
            corrected += 1;
            let rapid = rapid[&key(row)];
            assert_eq!(int(&row["out"][0]), int(&rapid[0]) + 1);
            rapid
        } else {
            &row["out"]
        };
        let want: Vec<i64> = expected.as_array().unwrap().iter().map(int).collect();
        assert_eq!(got.as_slice(), want.as_slice(), "{row}");
    }
    assert_eq!(corrected, 459);
    assert!(rows.len() > 5000);
}

#[test]
fn poison_venom_timeline() {
    let d = data();
    let log = d["poison"].as_array().unwrap();
    let setup = &log[0];
    let ids = hitsplat_ids();
    let mut npcs: BTreeMap<i64, (StatusEffects, i32, i32, bool)> = BTreeMap::new();
    for (i, hp) in setup["hp"]["npc"].as_array().unwrap().iter().enumerate() {
        // NPC 3 is the venom-resistant Kalphite Queen form.
        npcs.insert(
            i as i64 + 1,
            (
                StatusEffects::default(),
                int(hp) as i32,
                int(hp) as i32,
                i == 2,
            ),
        );
    }
    let player_max = int(&setup["hp"]["player"]) as i32;
    let (mut player, mut player_hp) = (StatusEffects::default(), player_max);
    let expected: BTreeMap<i64, &Value> = log[1..]
        .iter()
        .map(|t| (int(&t["tick"]), &t["events"]))
        .collect();
    let ops = setup["ops"].as_array().unwrap();
    let mut checked = 0;
    for t in 0..=700i64 {
        for op in ops.iter().filter(|o| int(&o[0]) == t) {
            let (who, arg) = (int(&op[2]), int(&op[3]));
            match op[1].as_str().unwrap() {
                "npcPoison" => npcs
                    .get_mut(&who)
                    .unwrap()
                    .0
                    .inflict_poison(arg, t, 30, 0, false),
                "npcVenom" => {
                    let n = npcs.get_mut(&who).unwrap();
                    let imm = if n.3 {
                        VenomImmunity::ConvertToPoison
                    } else {
                        VenomImmunity::None
                    };
                    n.0.inflict_venom(arg, t, &support::constants().poison, 2, 20, imm);
                }
                "playerPoison" => player.inflict_poison(arg, t, 30, 0, false),
                "playerVenom" => player.inflict_venom(
                    arg,
                    t,
                    &support::constants().poison,
                    2,
                    20,
                    VenomImmunity::None,
                ),
                "playerAntipoison" => player.antipoison(t, arg, 30),
                o => panic!("{o}"),
            }
        }
        let mut events = Vec::new();
        for (&id, (s, hp, max, _)) in &mut npcs {
            for h in s.tick(t, hp, |d| d).into_iter().flatten() {
                events.push(("npc", id, h, *max));
            }
        }
        for h in player.tick(t, &mut player_hp, |d| d).into_iter().flatten() {
            events.push(("player", 1, h, player_max));
        }
        let want = expected
            .get(&t)
            .map_or(&[][..], |e| e.as_array().unwrap().as_slice());
        assert_eq!(events.len(), want.len(), "tick {t}");
        for ((who, id, h, max), w) in events.iter().zip(want) {
            assert_eq!(int(&w[*who]), *id, "tick {t}");
            let style = ids.status(h.kind);
            assert_eq!(
                (i64::from(style), h.amount, i64::from(h.hp), i64::from(*max)),
                (
                    int(&w["style"]),
                    int(&w["amount"]),
                    int(&w["hpCurrent"]),
                    int(&w["hpMax"])
                ),
                "tick {t}"
            );
            checked += 1;
        }
    }
    assert!(checked > 80);
}

#[test]
fn aggression() {
    let d = data();
    let cases = d["aggression"].as_array().unwrap();
    let mut targets = 0;
    for c in cases.iter().filter(|c| c.get("npc").is_some()) {
        let n = &c["npc"];
        let (x, y) = (int(&n["x"]) as i32, int(&n["y"]) as i32);
        let npc = AggroNpc {
            x,
            y,
            level: 0,
            spawn: (x, y),
            combat_level: int(&n["combatLevel"]) as i32,
            radius: int(&n["radius"]) as i32,
            tolerance_ticks: int(&n["tolerance"]) as i32,
            pvp: false,
            multi: false,
        };
        let players: Vec<AggroCandidate> = c["players"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| AggroCandidate {
                id: int(&p["id"]) as u32,
                x: int(&p["x"]) as i32,
                y: int(&p["y"]) as i32,
                level: int(&p["level"]) as i32,
                combat_level: int(&p["combatLevel"]) as i32,
                in_combat: p["inCombat"].as_bool().unwrap(),
                entry_tick: int(&p["entryTick"]),
                visible: true,
            })
            .collect();
        let mut rng = Mulberry32::new(int(&c["before"]) as u32);
        let got = select_aggression_target(&npc, &players, 1500, &mut rng, &support::constants());
        assert_eq!(got.map(i64::from), c["target"].as_i64(), "{c}");
        assert_eq!(i64::from(rng.state()), int(&c["after"]), "{c}");
        targets += usize::from(got.is_some());
    }
    assert!(targets > 10);
    let trace = cases.iter().find_map(|c| c.get("tolerance")).unwrap();
    let mut s = AggressionState::new(0, 3200, 3200);
    for row in trace.as_array().unwrap() {
        let r: Vec<i64> = row
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_i64().unwrap_or(i64::from(v.as_bool() == Some(true))))
            .collect();
        s = update_aggression_state(
            s,
            r[0],
            r[1] as i32,
            r[2] as i32,
            &support::constants().aggression,
        );
        let got = [
            s.entry_tick,
            i64::from(s.expired),
            s.tile1.0.into(),
            s.tile1.1.into(),
            s.tile2.0.into(),
            s.tile2.1.into(),
        ];
        assert_eq!(&got[..], &r[3..], "{row}");
    }
    let safe = cases.iter().find_map(|c| c.get("safe")).unwrap();
    for row in safe.as_array().unwrap() {
        assert_eq!(
            is_safe_from_aggression(
                int(&row[0]) as i32,
                int(&row[1]) as i32,
                &support::constants().aggression
            ),
            int(&row[2]) == 1
        );
    }
}

/// Open terrain: no walls, clear projectiles, nothing routable (the fixture's PathService stub).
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

/// Rune payment for autocasts, as `SpellCaster` does it.
struct Runes {
    held: BTreeMap<(u32, i64), i64>,
    cost: Vec<(i64, i64)>,
}
impl CombatHooks for Runes {
    fn cast_spell(
        &mut self,
        ctx: &AttackCtx,
        _spell: i32,
        _rng: &mut Mulberry32,
    ) -> Result<(), u32> {
        let EntityRef::Player(id) = ctx.attack.attacker else {
            return Ok(());
        };
        if self
            .cost
            .iter()
            .any(|&(rune, n)| self.held.get(&(id, rune)).copied().unwrap_or(0) < n)
        {
            return Err(1);
        }
        for &(rune, n) in &self.cost {
            *self.held.get_mut(&(id, rune)).unwrap() -= n;
        }
        Ok(())
    }
}

fn entity(kind: &str, id: i64) -> EntityRef {
    if kind == "player" {
        EntityRef::Player(id as u32)
    } else {
        EntityRef::Npc(id as u32)
    }
}

fn entity_str(r: Option<EntityRef>) -> Value {
    match r {
        Some(EntityRef::Player(id)) => format!("player:{id}").into(),
        Some(EntityRef::Npc(id)) => format!("npc:{id}").into(),
        None => Value::Null,
    }
}

fn status_name(s: Status) -> &'static str {
    match s {
        Status::Ready => "ready",
        Status::Moving => "moving",
        Status::Unreachable => "unreachable",
        Status::Ended => "ended",
        Status::Unavailable => "unavailable",
        Status::Waiting => "waiting",
    }
}

#[test]
fn fights() {
    let d = data();
    let mut ticks = 0;
    for f in d["fights"].as_array().unwrap() {
        let name = f["name"].as_str().unwrap();
        let mut world = CombatWorld {
            rules: Rules {
                hitsplats: hitsplat_ids(),
                ..support::rules()
            },
            ..support::world()
        };
        let spell = &f["spells"]["3273"];
        world.rules.spells.insert(
            3273,
            SpellDef {
                base_max_hit: int(&spell["baseMaxHit"]),
                base_xp: spell["baseXp"].as_f64().unwrap(),
            },
        );
        let mut runes = Runes {
            held: BTreeMap::new(),
            cost: spell["runes"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| (int(&r[0]), int(&r[1])))
                .collect(),
        };
        let mut overheads = Vec::new();
        for s in f["fighters"].as_array().unwrap() {
            let id = int(&s["id"]) as u32;
            let (x, y) = (int(&s["x"]) as i32, int(&s["y"]) as i32);
            let t = &s["traits"];
            let mut traits = Traits::new(
                kind(&t["type"]),
                style(&t["style"]),
                int(&t["rangeTiles"]) as i32,
                int(&t["speedTicks"]) as i32,
            );
            traits.weapon = t.get("weaponId").and_then(Value::as_i64).map(|w| w as i32);
            let mut fighter = if s["kind"] == "player" {
                let mut p = player(
                    &serde_json::json!({ "levels": s["levels"], "prayers": s.get("prayers").cloned().unwrap_or(serde_json::json!([])), "bonuses": s["bonuses"], "meleeBonusIndex": s.get("meleeBonusIndex") }),
                    style(&s["defenceStyle"]),
                );
                p.defence_attack_type = Some(AttackType::Melee);
                let hp = s["levels"]["hitpoints"].as_i64().unwrap_or(10) as i32;
                let mut fighter = Fighter::new(Stats::Player(p), x, y, 0, hp);
                fighter.pid = id;
                fighter.autocast = s
                    .get("autocast")
                    .and_then(Value::as_i64)
                    .map(|sp| (sp as i32, false));
                fighter.ammo = s
                    .get("ammo")
                    .map(|a| (int(&a[0]) as i32, int(&a[1]) as i32));
                fighter.ammo_recovery = support::UNEQUIPPED_AMMO;
                fighter.auto_retaliate = s
                    .get("autoRetaliate")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                for r in s
                    .get("runes")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    runes.held.insert((id, int(&r[0])), int(&r[1]));
                }
                for o in s
                    .get("overheadAt")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    let prayer = match o[1].as_str().unwrap() {
                        "none" => None,
                        k => Some(kind(&k.into())),
                    };
                    overheads.push((int(&o[0]), id, prayer));
                }
                if let (Some(w), Some(def)) = (traits.weapon, s.get("weaponDef")) {
                    let ranged_class = match def["rangedClass"].as_str() {
                        Some("light") => Some(RangedClass::Light),
                        Some("heavy") => Some(RangedClass::Heavy),
                        _ => Some(RangedClass::Standard),
                    };
                    let ammo = (def["ammoType"] != "none").then(|| AmmoRule {
                        thrown: def["thrown"].as_bool().unwrap(),
                        compatible: def["ammo"]
                            .as_array()
                            .filter(|a| a[1] == true)
                            .map(|a| vec![int(&a[0]) as i32])
                            .unwrap_or_default(),
                        per_shot: 1,
                        per_special_shot: 1,
                        break_without_roll: vec![],
                        charge_keep: None,
                    });
                    world
                        .rules
                        .weapons
                        .insert(w, WeaponDef { ranged_class, ammo });
                }
                fighter
            } else {
                Fighter::new(Stats::Npc(npc(&s["def"])), x, y, 0, int(&s["hp"]) as i32)
            };
            fighter.traits = Some(traits);
            if let Some(target) = s.get("target") {
                fighter.target = Some(entity(target[0].as_str().unwrap(), int(&target[1])));
            }
            if s["kind"] == "player" {
                world.players.insert(id, fighter);
            } else {
                world.npcs.insert(id, fighter);
            }
        }
        let mut rng = Mulberry32::new(int(&f["seed"]) as u32);
        for log in f["log"].as_array().unwrap() {
            let t = int(&log["tick"]);
            for &(at, id, prayer) in &overheads {
                if at == t {
                    world.players.get_mut(&id).unwrap().overhead = prayer;
                }
            }
            let out = world.tick(t, &mut rng, &mut runes, &mut Open);
            let at = format!("{name} tick {t}");
            assert_eq!(
                out.launched.len(),
                out.processed as usize,
                "{at}: one launch per accepted attack, including misses"
            );
            assert_eq!(
                i64::from(rng.state()),
                int(&log["rng"]),
                "{at}: random stream"
            );
            let prepared: Vec<Value> = out
                .prepared
                .iter()
                .map(|a| {
                    let (ak, ai) = match a.attacker {
                        EntityRef::Player(i) => ("player", i),
                        EntityRef::Npc(i) => ("npc", i),
                    };
                    let (tk, ti) = match a.target {
                        EntityRef::Player(i) => ("player", i),
                        EntityRef::Npc(i) => ("npc", i),
                    };
                    let k = match a.traits.kind {
                        AttackType::Melee => "melee",
                        AttackType::Ranged => "ranged",
                        AttackType::Magic => "magic",
                    };
                    serde_json::json!([
                        ak,
                        ai,
                        tk,
                        ti,
                        k,
                        a.traits.speed,
                        a.traits.range,
                        a.traits.spell
                    ])
                })
                .collect();
            assert_eq!(Value::from(prepared), log["prepared"], "{at}: prepared");
            let statuses: serde_json::Map<String, Value> = out
                .statuses
                .iter()
                .map(|(s, n)| (status_name(*s).into(), (*n).into()))
                .collect();
            let mut want_statuses = log["statuses"].as_object().unwrap().clone();
            want_statuses.sort_keys();
            let mut statuses = statuses;
            statuses.sort_keys();
            assert_eq!(statuses, want_statuses, "{at}: statuses");
            assert_eq!(
                serde_json::json!([out.processed, out.queued, out.rejected]),
                log["processed"],
                "{at}: processed"
            );
            let hits: Vec<Value> = out
                .hitsplats
                .iter()
                .map(|h| {
                    let (tk, ti) = match h.target {
                        EntityRef::Player(i) => ("player", i),
                        EntityRef::Npc(i) => ("npc", i),
                    };
                    let sk = if matches!(h.source, EntityRef::Player(_)) {
                        "player"
                    } else {
                        "npc"
                    };
                    serde_json::json!([tk, ti, h.damage, h.style, sk, h.hp, h.hp_max])
                })
                .collect();
            assert_eq!(Value::from(hits), log["hitsplats"], "{at}: hitsplats");
            let xp: Vec<(i64, i64, f64)> = out
                .xp
                .iter()
                .map(|x| (i64::from(x.player), skill_id(x.skill), x.xp))
                .collect();
            let want: Vec<(i64, i64, f64)> = log["xp"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| (int(&x[0]), int(&x[1]), x[2].as_f64().unwrap()))
                .collect();
            assert_eq!(xp, want, "{at}: xp");
            let deaths: Vec<Value> = out
                .deaths
                .iter()
                .map(|e| match e.target {
                    EntityRef::Npc(id) => {
                        let killer = match e.killer {
                            Some(EntityRef::Player(p)) => i64::from(p),
                            _ => -1,
                        };
                        serde_json::json!(["npc", id, killer, e.at])
                    }
                    EntityRef::Player(id) => {
                        let killer = match e.killer {
                            Some(EntityRef::Player(p)) => i64::from(p),
                            _ => -1,
                        };
                        serde_json::json!(["player", id, killer, -1])
                    }
                })
                .collect();
            assert_eq!(Value::from(deaths), log["deaths"], "{at}: deaths");
            let drops: Vec<Value> = out
                .ammo_drops
                .iter()
                .map(|a| serde_json::json!([a.item, a.quantity, a.x, a.y]))
                .collect();
            assert_eq!(Value::from(drops), log["drops"], "{at}: ammo drops");
            assert_eq!(
                world.queue.len() as i64,
                int(&log["pending"]),
                "{at}: pending hits"
            );
            let messages: Vec<Value> = out
                .rejections
                .iter()
                .map(|(_, r)| match r {
                    Rejection::NoAmmo => "There is no ammo left in your quiver.".into(),
                    Rejection::IncompatibleAmmo => {
                        "You can't use that ammunition with your weapon.".into()
                    }
                    Rejection::Spell(_) => "spell:out_of_runes".into(),
                    Rejection::NoSpecial => "no special".into(),
                    Rejection::InvalidPlan => "invalid plan".into(),
                    Rejection::Policy => "policy".into(),
                    Rejection::NoCharges => "no charges".into(),
                })
                .collect();
            assert_eq!(Value::from(messages), log["messages"], "{at}: rejections");
            for (group, map) in [("players", &world.players), ("npcs", &world.npcs)] {
                for (id, fighter) in map {
                    let ammo = fighter.ammo.map_or(0, |a| a.1);
                    let got = serde_json::json!([
                        fighter.hp,
                        fighter.attack_delay,
                        entity_str(fighter.target),
                        ammo
                    ]);
                    assert_eq!(got, log[group][id.to_string()], "{at}: {group} {id}");
                }
            }
            ticks += 1;
        }
    }
    assert!(ticks > 200);
}

fn plan(v: &Value) -> RollPlan {
    let mut p = RollPlan::default();
    let f = |k: &str| v.get(k).and_then(Value::as_f64);
    let i = |k: &str| v.get(k).and_then(Value::as_i64);
    let b = |k: &str| v.get(k).and_then(Value::as_bool).unwrap_or(false);
    let floats = |k: &str| {
        v.get(k)
            .and_then(Value::as_array)
            .map(|a| a.iter().map(|x| x.as_f64().unwrap()).collect::<Vec<_>>())
    };
    p.hit_count = i("hitCount").unwrap_or(1) as u32;
    p.accuracy_multiplier = f("accuracyMultiplier").unwrap_or(1.0);
    p.damage_multiplier = f("damageMultiplier").unwrap_or(1.0);
    p.accuracy_stages = floats("accuracyMultiplierStages").unwrap_or_default();
    let rounding = v
        .get("damageMultiplierStageRounding")
        .and_then(Value::as_array);
    p.damage_stages = floats("damageMultiplierStages")
        .unwrap_or_default()
        .into_iter()
        .enumerate()
        .map(|(n, m)| (m, rounding.is_some_and(|r| r[n] == "ceil")))
        .collect();
    p.defence_roll_multiplier = f("defenceRollMultiplier").unwrap_or(1.0);
    p.roll_attack_type = v.get("rollAttackType").map(kind);
    p.defence_roll_attack_type = v.get("defenceRollAttackType").map(kind);
    p.damage_type = v.get("damageType").map(kind);
    p.melee_attack_index = i("meleeAttackBonusIndex").map(|x| x as u8);
    p.melee_defence_index = i("meleeDefenceBonusIndex").map(|x| x as u8);
    p.attack_level_multiplier = f("attackLevelMultiplier").unwrap_or(1.0);
    p.strength_level_multiplier = f("strengthLevelMultiplier").unwrap_or(1.0);
    p.max_hit_source = match v.get("maximumHitSource").and_then(Value::as_str) {
        Some("physical_melee") => Some(MaxHitSource::PhysicalMelee),
        Some("magic") => Some(MaxHitSource::Magic),
        Some("visible_magic") => Some(MaxHitSource::VisibleMagic(
            i("visibleMagicMaximumHit").unwrap_or(0),
        )),
        _ => None,
    };
    p.max_hit_override = i("maxHitOverride");
    p.max_hit_split = i("maximumHitSplitCount").unwrap_or(1) as u32;
    p.fixed_accuracy_at_or_below_max =
        f("fixedAccuracyRollMultiplierWhenTargetAtOrBelowMaximumDamage");
    p.guaranteed_hit = b("guaranteedHit");
    p.guaranteed_first_roll = b("guaranteedFirstAccuracyRoll");
    p.accuracy_rolls = i("accuracyRollCount").unwrap_or(1) as u32;
    p.shared_accuracy_across_hits = b("sharedAccuracyRollAcrossHits");
    p.damage_ranges = v
        .get("damageRangeBySuccessfulAccuracyRolls")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .map(|r| {
                    (
                        r["minimumDamageMultiplier"].as_f64().unwrap(),
                        r["maximumDamageMultiplier"].as_f64().unwrap(),
                    )
                })
                .collect()
        })
        .unwrap_or_default();
    p.min_damage_multiplier = f("minimumDamageMultiplier").unwrap_or(0.0);
    p.max_damage_multiplier = f("maximumDamageMultiplier").unwrap_or(1.0);
    p.min_damage_bonus = i("minimumDamageBonus").unwrap_or(0);
    p.max_damage_bonus = i("maximumDamageBonus").unwrap_or(0);
    p.max_damage_cap = i("maximumDamageCap");
    p.full_accuracy_max_reduction = i("maximumHitReductionOnFullAccuracyRolls").unwrap_or(0);
    p.ignore_protection = b("ignoreProtectionPrayer");
    p.hit_delays = v
        .get("hitDelayTicks")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(int).collect())
        .unwrap_or_default();
    p
}

#[test]
fn seeded_rolls_with_plans() {
    let d = data();
    let shared = &d["gridShared"];
    let r = &shared["rolls"];
    let plans = r["plans"].as_array().unwrap();
    let combat = |levels: &Value, bonuses: &Value, prayers: Value| {
        player(
            &serde_json::json!({ "levels": levels, "bonuses": bonuses, "prayers": prayers, "meleeBonusIndex": null }),
            Some(Style::Accurate),
        )
    };
    for case in d["rolls"].as_array().unwrap() {
        let p = combat(&r["p"], &r["bonusP"], case["prayers"].clone());
        let q = combat(&r["q"], &r["bonusQ"], serde_json::json!([]));
        let hp = int(&case["targetHp"]) as i32;
        let n = npc(&shared["npcs"][int(&case["npc"]) as usize]);
        let (attacker, mut target) = match case["dir"].as_str().unwrap() {
            "pvn" => (
                Fighter::new(Stats::Player(p), 0, 0, 0, 90),
                Fighter::new(Stats::Npc(n), 1, 0, 0, hp),
            ),
            "nvp" => (
                Fighter::new(Stats::Npc(n), 0, 0, 0, 120),
                Fighter::new(Stats::Player(p), 1, 0, 0, 90),
            ),
            _ => (
                Fighter::new(Stats::Player(p), 0, 0, 0, 90),
                Fighter::new(Stats::Player(q), 1, 0, 0, hp.min(70)),
            ),
        };
        target.overhead = match case["overhead"].as_str().unwrap() {
            "none" => None,
            k => Some(kind(&k.into())),
        };
        let mut traits = Traits::new(kind(&case["type"]), style(&case["style"]), 1, 4);
        let mut rules = support::rules();
        if traits.kind == AttackType::Magic {
            traits.spell = Some(3273);
            rules.spells.insert(
                3273,
                SpellDef {
                    base_max_hit: int(&case["spellBaseMaxHit"]),
                    base_xp: 0.0,
                },
            );
        }
        let index = int(&case["plan"]) as usize;
        let roll_plan = if plans[index].is_null() {
            RollPlan::default()
        } else {
            plan(&plans[index])
        };
        let ctx = RollCtx {
            traits: &traits,
            attack_clock: 10,
            attacker: &attacker,
            target: &target,
            target_ref: if target.is_player() {
                EntityRef::Player(2)
            } else {
                EntityRef::Npc(2)
            },
            plan: &roll_plan,
        };
        let mut rng = Mulberry32::new(int(&case["before"]) as u32);
        let hits = if plans[index].is_null() {
            vec![evaluate(&ctx, &rules, &mut rng, &mut NoHooks)]
        } else {
            evaluate_plan(&ctx, &rules, &mut rng, &mut NoHooks)
        };
        let got: Vec<Vec<i64>> = hits
            .iter()
            .map(|h| {
                vec![
                    h.attack_roll,
                    h.defence_roll,
                    h.hit_chance,
                    h.max_hit,
                    i64::from(h.landed),
                    h.successful_rolls.into(),
                    h.pre_protection,
                    h.damage,
                ]
            })
            .collect();
        let want: Vec<Vec<i64>> = case["hits"]
            .as_array()
            .unwrap()
            .iter()
            .map(|h| h.as_array().unwrap().iter().map(int).collect())
            .collect();
        assert_eq!(got, want, "{case}");
        assert_eq!(i64::from(rng.state()), int(&case["after"]), "{case}");
    }
}

/// PAR-08: a powered staff's style adds to the Magic attack roll (Accurate +3, Longrange +1);
/// a spell rolls without a stance.
#[test]
fn powered_staff_styles_add_to_the_magic_attack_roll() {
    let p = PlayerCombat {
        magic: 80,
        ..PlayerCombat::default()
    };
    let attacker = Fighter::new(Stats::Player(p), 3200, 3200, 0, 50);
    let target = Fighter::new(Stats::Npc(NpcCombatDef::default()), 3201, 3200, 0, 50);
    let mut rules = support::rules();
    rules.spells.insert(
        3273,
        SpellDef {
            base_max_hit: 10,
            base_xp: 0.0,
        },
    );
    let effective = |style, spell| {
        let mut traits = Traits::new(AttackType::Magic, style, 7, 4);
        traits.spell = spell;
        let plan = RollPlan::default();
        let ctx = RollCtx {
            traits: &traits,
            attack_clock: 10,
            attacker: &attacker,
            target: &target,
            target_ref: if target.is_player() {
                EntityRef::Player(2)
            } else {
                EntityRef::Npc(2)
            },
            plan: &plan,
        };
        roll_profile(&ctx, &rules, &mut NoHooks).effective_attack
    };
    let plain = effective(None, None);
    assert_eq!(effective(Some(Style::Accurate), None), plain + 3);
    assert_eq!(effective(Some(Style::Longrange), None), plain + 1);
    assert_eq!(
        effective(Some(Style::Accurate), Some(3273)),
        plain,
        "a spell"
    );
}

#[test]
fn final_hit_policy_receives_each_primary_and_sweep_target_before_delivery() {
    struct Policy(Vec<EntityRef>);
    impl CombatHooks for Policy {
        fn normal_attack(&mut self, _: &AttackCtx) -> Option<RollPlan> {
            Some(RollPlan {
                guaranteed_hit: true,
                max_hit_override: Some(10),
                extra_targets: vec![EntityRef::Npc(3)],
                ..Default::default()
            })
        }
        fn capture_launch_data(&mut self, _: &AttackCtx) -> Vec<u8> {
            vec![7, 11, 13]
        }
        fn finalize_hits(&mut self, ctx: &AttackCtx, hits: &mut [HitEvaluation]) {
            self.0.push(ctx.attack.target);
            let EntityRef::Npc(id) = ctx.attack.target else {
                panic!("NPC target")
            };
            for hit in hits {
                hit.damage = i64::from(id) + 10;
                hit.max_hit = hit.damage;
            }
        }
    }
    let mut world = support::world();
    let mut player = Fighter::new(Stats::Player(PlayerCombat::default()), 3200, 3200, 0, 50);
    player.target = Some(EntityRef::Npc(2));
    player.traits = Some(Traits::new(AttackType::Melee, Some(Style::Accurate), 1, 4));
    world.players.insert(1, player);
    for (id, x) in [(2, 3201), (3, 3199)] {
        world.npcs.insert(
            id,
            Fighter::new(Stats::Npc(NpcCombatDef::default()), x, 3200, 0, 50),
        );
    }
    let mut policy = Policy(vec![]);
    world.tick(1, &mut Mulberry32::new(5), &mut policy, &mut Open);
    assert_eq!(policy.0, vec![EntityRef::Npc(2), EntityRef::Npc(3)]);
    let queued: Vec<_> = world.queue.iter().cloned().collect();
    assert_eq!(queued.len(), 2);
    assert!(
        queued
            .iter()
            .all(|hit| hit.attack.launch_data == [7, 11, 13])
    );
    let follow =
        world
            .queue
            .enqueue_follow_up(queued[0].attack.clone(), 1, AttackType::Melee, 10, None);
    assert_eq!(
        world
            .queue
            .iter()
            .find(|hit| hit.id == follow)
            .unwrap()
            .attack
            .launch_data,
        [7, 11, 13]
    );
    #[cfg(feature = "serde")]
    {
        let mut saved = serde_json::to_value(&queued[0]).unwrap();
        let restored: PendingHit = serde_json::from_value(saved.clone()).unwrap();
        assert_eq!(restored.attack.launch_data, [7, 11, 13]);
        saved["attack"]
            .as_object_mut()
            .unwrap()
            .remove("launch_data");
        let legacy: PendingHit = serde_json::from_value(saved).unwrap();
        assert!(legacy.attack.launch_data.is_empty());
    }
    world.tick(2, &mut Mulberry32::new(6), &mut policy, &mut Open);
    assert_eq!(world.npcs[&2].hp, 38);
    assert_eq!(world.npcs[&3].hp, 37);
}

#[test]
fn xp_context_separates_cast_and_damage_and_survives_target_removal() {
    struct Effects {
        removed: bool,
    }
    impl CombatHooks for Effects {
        fn actor_type(&self, who: EntityRef) -> Option<i64> {
            (who == EntityRef::Npc(2) && !self.removed).then_some(111)
        }
        fn normal_attack(&mut self, _: &AttackCtx) -> Option<RollPlan> {
            Some(RollPlan {
                guaranteed_hit: true,
                max_hit_override: Some(10),
                min_damage_multiplier: 1.0,
                ..Default::default()
            })
        }
        fn hit_effects(
            &mut self,
            world: &mut CombatWorld,
            _: &mut Mulberry32,
            _: &AppliedHit,
            _: &mut TickOutput,
        ) {
            self.removed = true;
            world.npcs.remove(&2);
        }
    }
    let mut world = support::world();
    world.rules.hitsplats = hitsplat_ids();
    world.rules.spells.insert(
        100,
        SpellDef {
            base_max_hit: 10,
            base_xp: 5.5,
        },
    );
    let mut player = Fighter::new(Stats::Player(PlayerCombat::default()), 3200, 3200, 0, 50);
    player.target = Some(EntityRef::Npc(2));
    let mut traits = Traits::new(AttackType::Magic, Some(Style::Accurate), 7, 4);
    traits.spell = Some(100);
    player.traits = Some(traits);
    world.players.insert(1, player);
    world.npcs.insert(
        2,
        Fighter::new(Stats::Npc(NpcCombatDef::default()), 3201, 3200, 0, 50),
    );
    let mut effects = Effects { removed: false };
    let mut rng = Mulberry32::new(5);
    let launch = world.tick(1, &mut rng, &mut effects, &mut Open);
    assert_eq!(launch.xp.len(), 1);
    assert_eq!(launch.xp[0].xp, 5.5);
    assert_eq!(launch.xp[0].context.phase, XpPhase::Cast);
    let impact = world.tick(2, &mut rng, &mut effects, &mut Open);
    assert!(effects.removed);
    assert!(!impact.xp.is_empty());
    for xp in impact.xp {
        assert_eq!(xp.context.phase, XpPhase::Damage);
        assert_eq!(xp.context.target, EntityRef::Npc(2));
        assert_eq!(xp.context.target_type, Some(111));
        assert_eq!((xp.context.launch_tick, xp.context.tick), (1, 2));
    }
}

#[test]
fn roll_context_keeps_each_primary_and_secondary_opponent_identity_and_status() {
    #[derive(Default)]
    struct Observe(Vec<(EntityRef, i32, i64)>);
    impl CombatHooks for Observe {
        fn normal_attack(&mut self, _: &AttackCtx) -> Option<RollPlan> {
            Some(RollPlan {
                extra_targets: vec![EntityRef::Npc(2)],
                ..Default::default()
            })
        }
        fn additional_targets(&mut self, _: &AttackCtx, combat: &CombatWorld) -> Vec<EntityRef> {
            assert_eq!(combat.get(EntityRef::Player(2)).unwrap().hp, 80);
            // Existing plan targets and targets selected from live state merge once.
            vec![EntityRef::Npc(2), EntityRef::Player(2)]
        }
        fn attack_roll(&mut self, ctx: &RollCtx, roll: i64) -> i64 {
            self.0
                .push((ctx.target_ref, ctx.target.hp, ctx.target.freeze_until));
            roll
        }
    }
    let mut world = support::world();
    let mut attacker = Fighter::new(
        Stats::Player(PlayerCombat {
            attack: 99,
            strength: 99,
            ..Default::default()
        }),
        0,
        0,
        0,
        99,
    );
    attacker.traits = Some(Traits::new(AttackType::Melee, None, 1, 4));
    attacker.target = Some(EntityRef::Npc(1));
    world.players.insert(1, attacker);
    for (id, hp, until) in [(1, 100, 50), (2, 200, 0)] {
        let mut target = Fighter::new(Stats::Npc(NpcCombatDef::default()), 1, 0, 0, hp);
        target.freeze_until = until;
        target.auto_retaliate = false;
        world.npcs.insert(id, target);
    }
    world.players.insert(
        2,
        Fighter::new(Stats::Player(PlayerCombat::default()), 1, 0, 0, 80),
    );
    let mut hooks = Observe::default();
    let out = world.tick(10, &mut Mulberry32::new(1), &mut hooks, &mut Open);
    assert_eq!(out.processed, 1);
    assert_eq!(out.queued, 3);
    assert_eq!(
        out.launched.iter().map(|a| a.target).collect::<Vec<_>>(),
        vec![EntityRef::Npc(1), EntityRef::Npc(2), EntityRef::Player(2)]
    );
    assert_eq!(
        hooks.0,
        vec![
            (EntityRef::Npc(1), 100, 50),
            (EntityRef::Npc(2), 200, 0),
            (EntityRef::Player(2), 80, 0)
        ]
    );
}

#[test]
fn fractional_damage_bonuses_floor_once_and_old_players_default_to_zero_fractions() {
    struct Extra(f64);
    impl CombatHooks for Extra {
        fn magic_damage_bonus_percent(&mut self, _: &RollCtx, _: i64) -> f64 {
            self.0
        }
    }
    let mut rules = support::rules();
    rules.spells.insert(
        1,
        SpellDef {
            base_max_hit: 200,
            base_xp: 0.0,
        },
    );
    let mut traits = Traits::new(AttackType::Magic, None, 7, 4);
    traits.spell = Some(1);
    let target = Fighter::new(Stats::Npc(NpcCombatDef::default()), 1, 0, 0, 500);
    let plan = RollPlan::default();
    for (whole, fraction, prayer, extra, expected) in [
        (0, 500, 1.0, 0.0, 201),
        (1, 500, 1.0, 0.0, 203),
        (1, -500, 1.0, 0.0, 201),
        (0, -500, 1.0, 0.0, 200),
        (0, 500, 1.02, 0.0, 205),
        (0, 500, 1.02, 15.5, 236),
        (0, 500, 1.0, 20.0, 241),
    ] {
        let mut p = PlayerCombat {
            magic: 99,
            ..Default::default()
        };
        p.bonuses[bonus::MAGIC_DAMAGE] = whole;
        p.bonus_milli[bonus::MAGIC_DAMAGE] = fraction;
        p.prayers.push(PrayerBonus {
            magic_damage: prayer,
            ..Default::default()
        });
        let attacker = Fighter::new(Stats::Player(p), 0, 0, 0, 99);
        let ctx = RollCtx {
            traits: &traits,
            attack_clock: 1,
            attacker: &attacker,
            target: &target,
            target_ref: EntityRef::Npc(1),
            plan: &plan,
        };
        let hit = evaluate(&ctx, &rules, &mut Mulberry32::new(1), &mut Extra(extra));
        assert_eq!(
            hit.max_hit, expected,
            "whole={whole} fraction={fraction} prayer={prayer} extra={extra}"
        );
    }
    #[cfg(feature = "serde")]
    {
        let legacy = serde_json::to_value(PlayerCombat::default()).unwrap();
        assert!(
            legacy.get("bonus_milli").is_none(),
            "zero fractions preserve the legacy serialized shape"
        );
        let restored: PlayerCombat = serde_json::from_value(legacy).unwrap();
        assert_eq!(restored.bonus_milli, [0; 14]);
        let mut fractional = restored;
        fractional.bonus_milli[bonus::MAGIC_DAMAGE] = 500;
        let saved = serde_json::to_value(&fractional).unwrap();
        assert_eq!(
            serde_json::from_value::<PlayerCombat>(saved).unwrap(),
            fractional
        );
    }
}

#[test]
fn integer_bonus_columns_floor_the_combined_fraction_before_clamping() {
    let mut p = PlayerCombat {
        ranged: 99,
        ..Default::default()
    };
    p.bonuses[bonus::RANGED_ATTACK] = 1;
    p.bonus_milli[bonus::RANGED_ATTACK] = -500;
    let attacker = Fighter::new(Stats::Player(p), 0, 0, 0, 99);
    let target = Fighter::new(Stats::Npc(NpcCombatDef::default()), 1, 0, 0, 500);
    let traits = Traits::new(AttackType::Ranged, None, 7, 4);
    let plan = RollPlan::default();
    let ctx = RollCtx {
        traits: &traits,
        attack_clock: 1,
        attacker: &attacker,
        target: &target,
        target_ref: EntityRef::Npc(1),
        plan: &plan,
    };
    assert_eq!(
        roll_profile(&ctx, &support::rules(), &mut NoHooks).attack_bonus,
        0
    );
}

#[test]
fn damage_range_changes_rng_support_before_protection_without_extra_draws() {
    #[derive(Default)]
    struct Bounds(Vec<(i64, i64, i64)>);
    impl CombatHooks for Bounds {
        fn damage_range(&mut self, _: &RollCtx, base: i64, min: i64, max: i64) -> (i64, i64) {
            self.0.push((base, min, max));
            (2, max)
        }
    }
    let mut rules = support::rules();
    rules.spells.insert(
        1,
        SpellDef {
            base_max_hit: 20,
            base_xp: 0.0,
        },
    );
    let mut traits = Traits::new(AttackType::Magic, None, 7, 4);
    traits.spell = Some(1);
    let attacker = Fighter::new(Stats::Player(PlayerCombat::default()), 0, 0, 0, 99);
    let plan = RollPlan {
        guaranteed_hit: true,
        max_hit_override: Some(22),
        ..Default::default()
    };
    let mut differs_from_clamping = false;
    let mut support = std::collections::BTreeSet::new();
    for protected in [false, true] {
        let mut target = Fighter::new(Stats::Player(PlayerCombat::default()), 1, 0, 0, 99);
        target.overhead = protected.then_some(AttackType::Magic);
        for seed in 0..128 {
            let ctx = RollCtx {
                traits: &traits,
                attack_clock: 1,
                attacker: &attacker,
                target: &target,
                target_ref: EntityRef::Player(2),
                plan: &plan,
            };
            let mut oracle = Mulberry32::new(seed);
            let fraction = oracle.random();
            let expected = 2 + (fraction * 21.0).floor() as i64;
            let mut rng = Mulberry32::new(seed);
            let mut hooks = Bounds::default();
            let hit = evaluate(&ctx, &rules, &mut rng, &mut hooks);
            assert_eq!(hooks.0, vec![(20, 0, 22)]);
            assert_eq!(hit.pre_protection, expected);
            assert_eq!(hit.max_hit, 22);
            assert!(hit.landed);
            assert_eq!(
                hit.damage,
                if protected {
                    (expected as f64 * 0.6).floor() as i64
                } else {
                    expected
                }
            );
            assert_eq!(
                rng.state(),
                oracle.state(),
                "exactly the original one damage draw"
            );
            differs_from_clamping |= expected != ((fraction * 23.0).floor() as i64).max(2);
            support.insert(expected);
        }
    }
    assert!(
        differs_from_clamping,
        "a post-roll floor is a different distribution"
    );
    assert_eq!(support, (2..=22).collect());
}

#[test]
fn defence_level_policy_precedes_prayer_stance_and_magic_blending_without_mutating_stats() {
    struct Policy(Vec<(EntityRef, i32)>);
    impl CombatHooks for Policy {
        fn defence_level(&mut self, ctx: &RollCtx, level: i32) -> i32 {
            self.0.push((ctx.target_ref, level));
            level + 5
        }
    }
    let attacker = Fighter::new(Stats::Npc(NpcCombatDef::default()), 10, 10, 0, 50);
    for npc in [false, true] {
        let stats = if npc {
            Stats::Npc(NpcCombatDef {
                defence_level: 40,
                magic_level: 70,
                ..Default::default()
            })
        } else {
            Stats::Player(PlayerCombat {
                defence: 40,
                magic: 70,
                defence_style: Some(Style::Defensive),
                prayers: vec![PrayerBonus {
                    defence: 1.2,
                    ..Default::default()
                }],
                ..Default::default()
            })
        };
        let target = Fighter::new(stats.clone(), 11, 10, 0, 50);
        for kind in [AttackType::Melee, AttackType::Ranged, AttackType::Magic] {
            let traits = Traits::new(kind, None, 1, 4);
            let plan = RollPlan::default();
            let target_ref = if npc {
                EntityRef::Npc(9)
            } else {
                EntityRef::Player(2)
            };
            let ctx = RollCtx {
                traits: &traits,
                attack_clock: 1,
                attacker: &attacker,
                target: &target,
                target_ref,
                plan: &plan,
            };
            let mut policy = Policy(vec![]);
            let result = roll_profile(&ctx, &support::rules(), &mut policy);
            let expected = if npc {
                if kind == AttackType::Magic { 71 } else { 54 }
            } else if kind == AttackType::Magic {
                74
            } else {
                65
            };
            assert_eq!(
                result.effective_defence, expected,
                "npc={npc}, kind={kind:?}"
            );
            assert_eq!(policy.0, vec![(target_ref, 40)]);
            assert_eq!(target.stats, stats);
        }
    }
}

#[test]
fn defence_level_policy_receives_each_actual_secondary_target() {
    struct Policy(Vec<(EntityRef, i32)>);
    impl CombatHooks for Policy {
        fn normal_attack(&mut self, _: &AttackCtx) -> Option<RollPlan> {
            Some(RollPlan {
                extra_targets: vec![EntityRef::Npc(3)],
                ..Default::default()
            })
        }
        fn defence_level(&mut self, ctx: &RollCtx, level: i32) -> i32 {
            self.0.push((ctx.target_ref, level));
            level
        }
    }
    let mut world = support::world();
    let mut player = Fighter::new(Stats::Player(PlayerCombat::default()), 10, 10, 0, 50);
    player.target = Some(EntityRef::Npc(2));
    player.traits = Some(Traits::new(AttackType::Melee, Some(Style::Accurate), 1, 4));
    world.players.insert(1, player);
    for (id, x, defence) in [(2, 11, 10), (3, 9, 20)] {
        world.npcs.insert(
            id,
            Fighter::new(
                Stats::Npc(NpcCombatDef {
                    defence_level: defence,
                    ..Default::default()
                }),
                x,
                10,
                0,
                50,
            ),
        );
    }
    let mut policy = Policy(vec![]);
    world.tick(1, &mut Mulberry32::new(7), &mut policy, &mut Open);
    assert_eq!(
        policy.0,
        vec![(EntityRef::Npc(2), 10), (EntityRef::Npc(3), 20)]
    );
}

/// Ranged Longrange trades speed/XP allocation for reach and defence, not offence.
#[test]
fn ranged_longrange_has_no_offensive_stance_bonus() {
    let rules = support::rules();
    let target = Fighter::new(Stats::Npc(NpcCombatDef::default()), 3201, 3200, 0, 50);
    for level in 1..=99 {
        for strength_bonus in [-64, 0, 49, 113] {
            for prayer in [1.0, 1.23] {
                let mut p = PlayerCombat {
                    ranged: level,
                    ..PlayerCombat::default()
                };
                p.bonuses[bonus::RANGED_ATTACK] = 67;
                p.bonuses[bonus::RANGED_STRENGTH] = strength_bonus;
                p.prayers.push(PrayerBonus {
                    ranged: prayer,
                    ranged_strength: prayer,
                    ..PrayerBonus::default()
                });
                let attacker = Fighter::new(Stats::Player(p), 3200, 3200, 0, 50);
                let profile = |style| {
                    let traits = Traits::new(AttackType::Ranged, Some(style), 7, 4);
                    let plan = RollPlan::default();
                    roll_profile(
                        &RollCtx {
                            traits: &traits,
                            attack_clock: 10,
                            attacker: &attacker,
                            target: &target,
                            target_ref: EntityRef::Npc(2),
                            plan: &plan,
                        },
                        &rules,
                        &mut NoHooks,
                    )
                };
                let rapid = profile(Style::Rapid);
                let long = profile(Style::Longrange);
                let accurate = profile(Style::Accurate);
                let base = (f64::from(level) * prayer).floor() as i64 + 8;
                let maximum = |effective| (effective * i64::from(strength_bonus + 64) + 320) / 640;
                assert_eq!(
                    long.effective_attack, base,
                    "level={level}, bonus={strength_bonus}"
                );
                assert_eq!(long.max_hit, maximum(base));
                assert_eq!(long, rapid, "offensive profiles match");
                assert_eq!(accurate.effective_attack, base + 3);
                assert_eq!(accurate.max_hit, maximum(base + 3));
            }
        }
    }
    let attacker = Fighter::new(Stats::Npc(NpcCombatDef::default()), 3200, 3200, 0, 50);
    let defender = Fighter::new(
        Stats::Player(PlayerCombat {
            defence: 51,
            defence_style: Some(Style::Longrange),
            defence_attack_type: Some(AttackType::Ranged),
            ..PlayerCombat::default()
        }),
        3201,
        3200,
        0,
        50,
    );
    let traits = Traits::new(AttackType::Melee, None, 1, 4);
    let plan = RollPlan::default();
    let profile = roll_profile(
        &RollCtx {
            traits: &traits,
            attack_clock: 10,
            attacker: &attacker,
            target: &defender,
            target_ref: EntityRef::Player(2),
            plan: &plan,
        },
        &rules,
        &mut NoHooks,
    );
    assert_eq!(profile.effective_defence, 51 + 8 + 3);
}

#[test]
fn burn_consumption_waits_for_successful_payment_and_only_changes_the_primary() {
    struct Policy(bool, Vec<EntityRef>);
    impl CombatHooks for Policy {
        fn normal_attack(&mut self, _: &AttackCtx) -> Option<RollPlan> {
            Some(RollPlan {
                consume_burn: true,
                hit_count: 3,
                extra_targets: vec![EntityRef::Npc(3)],
                guaranteed_hit: true,
                max_hit_override: Some(0),
                ..RollPlan::default()
            })
        }
        fn on_attack_committed(&mut self, attack: &Attack) {
            self.1.push(attack.target);
        }
        fn cast_spell(&mut self, _: &AttackCtx, _: i32, _: &mut Mulberry32) -> Result<(), u32> {
            if self.0 { Ok(()) } else { Err(1) }
        }
    }
    for paid in [false, true] {
        let mut world = support::world();
        let mut player = Fighter::new(Stats::Player(PlayerCombat::default()), 3200, 3200, 0, 50);
        player.target = Some(EntityRef::Npc(2));
        let mut traits = Traits::new(AttackType::Magic, None, 7, 4);
        traits.spell = Some(1);
        player.traits = Some(traits);
        world.players.insert(1, player);
        world.rules.spells.insert(
            1,
            SpellDef {
                base_max_hit: 0,
                base_xp: 0.0,
            },
        );
        for id in [2, 3] {
            let mut target = Fighter::new(Stats::Npc(NpcCombatDef::default()), 3201, 3200, 0, 50);
            target.status.inflict_burn(0, &support::constants().burn);
            world.npcs.insert(id, target);
        }
        let mut policy = Policy(paid, vec![]);
        world.tick(1, &mut Mulberry32::new(7), &mut policy, &mut Open);
        assert_eq!(
            policy.1,
            if paid {
                vec![EntityRef::Npc(2)]
            } else {
                vec![]
            }
        );
        assert_eq!(world.npcs[&2].status.burn.is_none(), paid);
        assert!(world.npcs[&3].status.burn.is_some());
    }
}

/// Cast XP belongs to the accepted primary launch, not its hits or swept opponents.
#[test]
fn declared_cast_xp_is_paid_once_after_payment_and_keeps_spell_defaults() {
    struct Policy {
        paid: bool,
        xp: Option<f64>,
    }
    impl CombatHooks for Policy {
        fn normal_attack(&mut self, _: &AttackCtx) -> Option<RollPlan> {
            Some(RollPlan {
                base_cast_xp: self.xp,
                hit_count: 3,
                extra_targets: vec![EntityRef::Npc(3)],
                guaranteed_hit: true,
                max_hit_override: Some(0),
                ..RollPlan::default()
            })
        }
        fn cast_spell(&mut self, _: &AttackCtx, _: i32, _: &mut Mulberry32) -> Result<(), u32> {
            if self.paid { Ok(()) } else { Err(1) }
        }
    }
    for paid in [false, true] {
        for spell in [None, Some(1)] {
            for xp in [
                None,
                Some(10.0),
                Some(0.0),
                Some(-1.0),
                Some(f64::NAN),
                Some(f64::INFINITY),
            ] {
                let mut world = support::world();
                world.rules.hitsplats = hitsplat_ids();
                world.rules.spells.insert(
                    1,
                    SpellDef {
                        base_max_hit: 0,
                        base_xp: 5.5,
                    },
                );
                let mut player =
                    Fighter::new(Stats::Player(PlayerCombat::default()), 3200, 3200, 0, 50);
                player.target = Some(EntityRef::Npc(2));
                let mut traits = Traits::new(AttackType::Magic, None, 7, 4);
                traits.spell = spell;
                player.traits = Some(traits);
                world.players.insert(1, player);
                for id in [2, 3] {
                    world.npcs.insert(
                        id,
                        Fighter::new(Stats::Npc(NpcCombatDef::default()), 3201, 3200, 0, 50),
                    );
                }
                let mut policy = Policy { paid, xp };
                let mut rng = Mulberry32::new(7);
                let launch = world.tick(1, &mut rng, &mut policy, &mut Open);
                let expected = if paid {
                    xp.filter(|n| n.is_finite() && *n >= 0.0)
                        .unwrap_or(if spell.is_some() { 5.5 } else { 0.0 })
                } else {
                    0.0
                };
                assert_eq!(launch.xp.len(), usize::from(expected > 0.0));
                if expected > 0.0 {
                    let award = launch.xp[0];
                    assert_eq!(
                        (award.player, award.skill, award.xp),
                        (1, CombatSkill::Magic, expected)
                    );
                    assert_eq!(award.context.phase, XpPhase::Cast);
                    assert_eq!(award.context.target, EntityRef::Npc(2));
                    assert_eq!(award.context.spell, spell);
                }
                world.players.get_mut(&1).unwrap().target = None;
                assert!(
                    world
                        .tick(2, &mut rng, &mut policy, &mut Open)
                        .xp
                        .is_empty(),
                    "zero-damage flight cannot repeat cast XP"
                );
                assert_eq!(launch.queued > 0, paid);
            }
        }
    }
}

#[test]
fn autocast_cycle_override_never_changes_manual_or_ordinary_weapon_speed() {
    struct Policy;
    impl CombatHooks for Policy {}
    for cadence in [None, Some(4), Some(0), Some(-1)] {
        for mode in ["normal", "auto", "defensive", "manual", "manual-with-auto"] {
            let mut world = support::world();
            world.rules.hitsplats = hitsplat_ids();
            world.rules.spells.insert(
                100,
                SpellDef {
                    base_max_hit: 0,
                    base_xp: 0.0,
                },
            );
            let mut player =
                Fighter::new(Stats::Player(PlayerCombat::default()), 3200, 3200, 0, 50);
            player.target = Some(EntityRef::Npc(2));
            player.traits = Some(Traits::new(AttackType::Melee, None, 1, 6));
            player.autocast_speed = cadence;
            if matches!(mode, "auto" | "defensive" | "manual-with-auto") {
                player.autocast = Some((100, mode == "defensive"));
            }
            if mode.starts_with("manual") {
                player.manual_spell = Some(100);
            }
            world.players.insert(1, player);
            world.npcs.insert(
                2,
                Fighter::new(Stats::Npc(NpcCombatDef::default()), 3201, 3200, 0, 50),
            );
            let out = world.tick(1, &mut Mulberry32::new(7), &mut Policy, &mut Open);
            let attack = out
                .launched
                .iter()
                .find(|a| a.attacker == EntityRef::Player(1))
                .unwrap();
            let auto = matches!(mode, "auto" | "defensive");
            let expected = if mode == "normal" {
                6
            } else if auto {
                cadence.filter(|n| *n > 0).unwrap_or(5)
            } else {
                5
            };
            assert_eq!(
                (attack.traits.speed, attack.traits.autocast),
                (expected, auto),
                "{mode}, {cadence:?}"
            );
            assert_eq!(world.players[&1].attack_delay, 1 + i64::from(expected));
        }
    }
}

#[cfg(feature = "serde")]
#[test]
fn autocast_cycle_snapshot_defaults_and_override_round_trip() {
    let mut f = Fighter::new(Stats::Player(PlayerCombat::default()), 3200, 3200, 0, 50);
    let mut legacy = serde_json::to_value(&f).unwrap();
    assert!(
        legacy.get("autocast_speed").is_none(),
        "default preserves legacy snapshot shape"
    );
    legacy.as_object_mut().unwrap().remove("autocast_speed");
    assert_eq!(
        serde_json::from_value::<Fighter>(legacy)
            .unwrap()
            .autocast_speed,
        None
    );
    f.autocast_speed = Some(4);
    let encoded = serde_json::to_vec(&f).unwrap();
    assert_eq!(serde_json::from_slice::<Fighter>(&encoded).unwrap(), f);
}
