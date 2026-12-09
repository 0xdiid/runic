//! The built-in Wield (`InventoryMessageService`'s equip fallback, `EquipmentHandler.equipItem`):
//! an unbound wear op on a wearable checks the levels and the gamemode, then wears it.

use kit_content::Host;
use kit_core::TickContext;
use serde_json::{Value as Json, json};

use super::KitContent;
use crate::dispatch::{num, player_ref};
use crate::providers::gamemode_hook;
use crate::world::World;

/// `ammoData.getAmmoTable()`: weapons' ammo rules, recovery with and without Ava's devices,
/// and projectiles.
pub(crate) fn load_ammo(world: &mut World, v: &Json) {
    let rules = &mut world.rules;
    for w in v["weapons"].as_array().into_iter().flatten() {
        let Some(id) = num(&w["weaponId"]) else {
            continue;
        };
        let ammo = serde_json::from_value(w.clone()).ok();
        let weapon = crate::rules::WeaponJson {
            id: id as i32,
            ranged_class: w["rangedClass"].as_str().map(Into::into),
            ammo,
        };
        rules.ammo_weapons.insert(id as i32, weapon);
    }
    let recovery = |d: &Json| kit_combat::AmmoRecovery {
        save: d["save"].as_f64().unwrap_or(0.0),
        drop: d["drop"].as_f64().unwrap_or(0.0),
    };
    rules.ammo_unequipped = recovery(&v["unequipped"]);
    for d in v["devices"].as_array().into_iter().flatten() {
        let r = recovery(d);
        for id in d["itemIds"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(num)
        {
            rules.ammo_devices.insert(id as i32, r);
        }
    }
    let boost = &v["chanceBoost"];
    rules.ammo_chance_boost =
        (boost["varbit"].as_u64()).map(|b| (b as u32, boost["multiplier"].as_f64().unwrap_or(1.0)));
    for e in v["effects"].as_array().into_iter().flatten() {
        let effect = crate::rules::AmmoEffect::from_json(e);
        for id in e["itemIds"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(num)
        {
            rules.ammo_effects.insert(id as i32, effect.clone());
        }
    }
    for p in v["projectiles"].as_array().into_iter().flatten() {
        let (Some(id), Some(projectile)) = (num(&p["itemId"]), num(&p["projectileId"])) else {
            continue;
        };
        let f = |k: &str| num(&p[k]).unwrap_or(0);
        let flight = crate::magic::Flight {
            start_height: f("startHeight"),
            end_height: f("endHeight"),
            slope: f("slope"),
            steepness: f("steepness"),
            start_delay: None,
            delay_frames: f("delayFrames") as f64,
            travel: None,
            release_delay: 0.0,
            life: Some((f("lifePerTile"), f("lifeMin"), f("lifeBase"))),
        };
        let visual = crate::rules::AmmoVisual {
            projectile,
            launch: num(&p["launchGraphic"]).unwrap_or(-1),
            flight,
        };
        rules.ammo_projectiles.insert(id as i32, visual);
    }
}

impl KitContent {
    /// Weapon combat profiles, prayers and special attacks from the pack's `weaponData`,
    /// `prayers` and `specialAttack` providers.
    pub(super) fn load_combat(&mut self, world: &mut World, ctx: &mut TickContext) {
        if let Some(f) = crate::providers::member(world, crate::providers::WEAPONS_PROFILES) {
            let v = self.call(world, ctx, f, &[]);
            for e in v.as_array().into_iter().flatten() {
                if let Some(id) = e["itemId"].as_i64() {
                    let w = crate::equip::Weapon::from_json(e);
                    world.rules.weapon_profiles.insert(id as i32, w);
                }
            }
        }
        if let Some(f) = crate::providers::member(world, crate::providers::AMMO_TABLE) {
            let v = self.call(world, ctx, f, &[]);
            load_ammo(world, &v);
        }
        if let Some(f) = crate::providers::member(world, crate::providers::PRAYERS_ALL) {
            let v = self.call(world, ctx, f, &[]);
            for e in v.as_array().into_iter().flatten() {
                if let Some(name) = e["name"].as_str() {
                    let p = crate::combat::Prayer::from_json(e);
                    world.rules.prayers.insert(name.into(), p);
                }
            }
        }
        if let Some(f) = crate::providers::member(world, crate::providers::PRAYERS_BONUS_SETS) {
            let v = self.call(world, ctx, f, &[]);
            let ids = |v: &Json| -> Vec<i32> {
                (v.as_array().into_iter().flatten())
                    .filter_map(|i| Some(i.as_i64()? as i32))
                    .collect()
            };
            for e in v.as_array().into_iter().flatten() {
                let pieces = (e["pieces"].as_array().into_iter().flatten())
                    .filter_map(|p| Some((p["slot"].as_u64()? as usize, ids(&p["items"]))))
                    .collect();
                let bonus = e["bonus"].as_i64().unwrap_or(0) as i32;
                world.rules.prayer_sets.push((pieces, bonus));
            }
        }
        if let Some(f) = crate::providers::member(world, crate::providers::SPECIALS_ALL) {
            let v = self.call(world, ctx, f, &[]);
            for d in v.as_array().into_iter().flatten() {
                if let Some(c) = crate::special::ClickSpecial::from_json(d) {
                    for w in d["weaponIds"].as_array().into_iter().flatten() {
                        if let Some(w) = w.as_i64() {
                            world.rules.click_specials.insert(w as i32, c.clone());
                        }
                    }
                    continue;
                }
                let Some(s) = crate::special::Special::from_json(d) else {
                    continue;
                };
                for w in d["weaponIds"].as_array().into_iter().flatten() {
                    if let Some(w) = w.as_i64() {
                        world.rules.specials.insert(w as i32, s.clone());
                    }
                }
            }
        }
    }

    /// Wears the item in `slot` when `option` is an unbound wear op; `None` when it is not one.
    pub(super) fn wield(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        (slot, item): (i64, i64),
        option: Option<&str>,
    ) -> Option<Result<(), String>> {
        let option = option?.trim().to_lowercase();
        let item = i32::try_from(item).ok()?;
        let equip_slot = world.rules.items.items.get(&item)?.equip_slot?;
        if !world.rules.ids.wear_ops.contains(&option) {
            return None;
        }
        let p = &world.players[&player];
        let short = world.rules.worn.get(&item).and_then(|w| {
            w.requirements
                .iter()
                .find(|&&(s, l)| p.record.skills.skills.get(s).is_some_and(|k| k.base < l))
                .copied()
        });
        if let Some((skill, level)) = short {
            let names = &world.rules.ids.skills.names;
            let name = names.get(skill).map_or("skill", String::as_str);
            let text = format!("You need {name} level {level} to equip this item.");
            crate::messages::chat(world, player, &text);
            return Some(Ok(()));
        }
        if let Some(f) = gamemode_hook(world, "getEquipmentUnlockFailure") {
            let r = self.call(world, ctx, f, &[player_ref(player), json!(item)]);
            if let Some(text) = r.as_str().filter(|t| !t.is_empty()) {
                crate::messages::chat(world, player, text);
                return Some(Ok(()));
            }
        }
        // The equipment stats screen stays open for live comparison.
        if !world.content.is_open(player, 84) {
            let _ = self
                .host(world, ctx)
                .call("dialog.closeInterruptible", &[json!(player)]);
        }
        let equip_slot = usize::from(equip_slot);
        let p = world.players.get_mut(&player).expect("live player");
        let previous = p.record.equipment.items[equip_slot];
        let r = &mut p.record;
        if !r.equipment.equip(
            &mut r.inventory,
            &world.rules.items,
            slot as usize,
            item,
            equip_slot,
        ) {
            crate::messages::chat(
                world,
                player,
                "You don't have enough free inventory space to do that.",
            );
            return Some(Ok(()));
        }
        p.appearance_changed = true;
        let (x, y, level) = (p.actor.tile_x, p.actor.tile_y, p.actor.level);
        let name = self.data.obj(i64::from(item))["name"]
            .as_str()
            .unwrap_or("")
            .to_string();
        let sound = world.rules.equip_sounds.pick(equip_slot, &name);
        let mut host = self.host(world, ctx);
        host.inv_dirty(player);
        if let Some(sound) = sound {
            let at = json!({ "soundId": sound, "tile": { "x": x, "y": y }, "level": level });
            let _ = host.call("sound.loc", &[at]);
        }
        crate::equip::refresh(world, player);
        if equip_slot == world.rules.ids.slots.weapon {
            let _ = self
                .host(world, ctx)
                .call("equipment.refreshWeapon", &[json!(player)]);
        }
        let payload = json!({ "player": player_ref(player), "itemId": item, "slot": equip_slot,
            "previousItemId": previous });
        self.emit(world, ctx, "equipment:equip", payload);
        Some(Ok(()))
    }
}
