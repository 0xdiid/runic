//! `cast`: a spell on an NPC, player, loc, ground item or inventory item
//! (`SpellActionHandler.processSpellCastRequest`). Item spells are content's.

use kit_content::Host;
use kit_core::TickContext;
use kit_protocol::wire::Target;
use serde_json::{Value as Json, json};

use super::{KitContent, slot_item};
use crate::content::Content;
use crate::dispatch::player_ref;
use crate::host::{Arrive, Interaction, LocSpell, Reach};
use crate::magic;
use crate::providers::{self as pv, gamemode_hook, member};
use crate::world::World;

impl KitContent {
    /// Spell data, base XP, projectile params, rune sources and powered staves from the
    /// pack's providers.
    pub(super) fn load_spells(&mut self, world: &mut World, ctx: &mut TickContext) {
        let Some(all) = member(world, pv::SPELLS_ALL) else {
            return;
        };
        if let Some(f) = member(world, pv::SPELLS_INIT) {
            self.call(world, ctx, f, &[]);
        }
        let mut spells = self.call(world, ctx, all, &[]);
        let xp = member(world, pv::SPELLS_BASE_XP);
        let params = member(world, pv::PROJECTILES_PARAMS);
        for s in spells.as_array_mut().into_iter().flatten() {
            if let Some(f) = xp
                && s["experienceGained"].is_null()
            {
                s["experienceGained"] = self.call(world, ctx, f, &[s["id"].clone()]);
            }
            if let Some(f) = params
                && let Some(p) = s["projectileId"].as_i64()
            {
                s["projectileParams"] = self.call(world, ctx, f, &[json!(p)]);
            }
        }
        let mut runes = |p: pv::Provider| match member(world, p) {
            Some(f) => self.call(world, ctx, f, &[]),
            None => Json::Null,
        };
        let mut rules = magic::RuneRules::from_json(
            &runes(pv::RUNES_SUBSTITUTIONS),
            &runes(pv::RUNES_COMBINATIONS),
        );
        // Charged tomes stand in for their element like a staff.
        for t in runes(pv::RUNES_EXTRA_SOURCES)
            .as_array()
            .into_iter()
            .flatten()
        {
            if let (Some(item), Some(rune)) = (t["itemId"].as_i64(), t["runeId"].as_i64()) {
                rules.staves.push((vec![item as i32], rune as i32));
            }
        }
        let powered = match member(world, pv::SPELLS_POWERED_STAVES) {
            Some(f) => self.call(world, ctx, f, &[]),
            None => Json::Null,
        };
        let bonuses = match member(world, pv::SPELLS_AREA_BONUSES) {
            Some(f) => self.call(world, ctx, f, &[]),
            None => Json::Null,
        };
        magic::install(world, &spells, rules, &powered, &bonuses);
    }

    /// `getSpellSupplies` and `getStaffNegatedRunes(filterSpellEquipment(..))`.
    pub(super) fn rune_sources(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
    ) -> Option<magic::Sources> {
        let supplies = member(world, pv::RUNES_SUPPLIES);
        let negate = member(world, pv::RUNES_NEGATED);
        if supplies.is_none() && negate.is_none() {
            return None;
        }
        let origin = magic::CastOrigin::capture(world, player)?;
        let mut src = magic::sources(world, player);
        let me = player_ref(player);
        if let Some(f) = supplies {
            let v = self.call(world, ctx, f, std::slice::from_ref(&me));
            src.supplies = (v.as_array().into_iter().flatten())
                .filter_map(|e| Some((e["itemId"].as_i64()? as i32, e["quantity"].as_i64()?)))
                .filter(|&(i, q)| i > 0 && q > 0)
                .collect();
        }
        if let Some(f) = negate {
            let mut worn: Json = json!(
                (world.players[&player].record.equipment.items.iter())
                    .filter(|&&i| i > 0)
                    .collect::<Vec<_>>()
            );
            if let Some(filter) = member(world, pv::RUNES_FILTER_WORN) {
                worn = self.call(world, ctx, filter, &[me.clone(), worn]);
                if !origin.valid(world) {
                    return Some(Default::default());
                }
            }
            let v = self.call(world, ctx, f, &[worn]);
            src.negated = (v.as_array().into_iter().flatten())
                .filter_map(|r| r.as_i64().map(|r| r as i32))
                .collect();
        }
        Some(src)
    }

    pub(super) fn declared_payment(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        provider: pv::Provider,
        request: Json,
        validate: &mut dyn FnMut(&mut World) -> bool,
    ) -> Option<bool> {
        let planner = member(world, provider)?;
        let Some(snapshot) = crate::payment::snapshot(world, player) else {
            return Some(false);
        };
        let Some(origin) = magic::CastOrigin::capture(world, player) else {
            return Some(false);
        };
        // A planner returns data, never a live Player or a sequence of writes.
        // Even a caught forbidden host call invalidates the whole plan.
        struct PlanningHost {
            denied: bool,
        }
        impl kit_content::Host for PlanningHost {
            fn authorize(&mut self, method: &str) -> Result<(), String> {
                self.denied = true;
                Err(format!("payment planning cannot call {method}"))
            }
            fn call(&mut self, method: &str, _args: &[Json]) -> Result<Json, String> {
                self.authorize(method).map(|()| Json::Null)
            }
            fn drain_jobs_on_error(&self) -> bool {
                true
            }
            fn log(&mut self, _level: &str, _text: &str) {}
        }
        let result = self.run(world, ctx, |sandbox, _host, tick| {
            let mut host = PlanningHost { denied: false };
            let value = sandbox.callback(planner, &[snapshot, request], &mut host, tick)?;
            Ok((value, host.denied))
        });
        let value = match result {
            Some((kit_content::Outcome::Value(value), false)) => value,
            Some((kit_content::Outcome::Script(script), _)) => {
                self.sandbox.drop_script(script);
                return Some(false);
            }
            _ => return Some(false),
        };
        let Ok(plan) = serde_json::from_value::<crate::payment::Plan>(value) else {
            return Some(false);
        };
        if !origin.valid(world) || !validate(world) {
            return Some(false);
        }
        Some(crate::payment::apply(world, player, plan))
    }

    /// Declared costs only. Packs without a rune provider use native inventory payment.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn pay_runes(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        spell: i32,
        against_player: bool,
        bill: &[(i32, i64)],
        details: Json,
        validate: &mut dyn FnMut(&mut World) -> bool,
    ) -> Option<bool> {
        if member(world, pv::RUNES_PLAN_PAYMENT).is_some() {
            let mut request = json!({"spellId":spell,"againstPlayer":against_player,
                "bill":bill.iter().map(|&(r,q)|json!({"runeId":r,"quantity":q})).collect::<Vec<_>>()});
            if let Some(fields) = details.as_object() {
                for (key, value) in fields {
                    request[key] = value.clone();
                }
            }
            return self.declared_payment(
                world,
                ctx,
                player,
                pv::RUNES_PLAN_PAYMENT,
                request,
                validate,
            );
        }
        // A registered provider owns its external resources and equipment costs.
        // Missing a planner cannot silently fall back to inventory-only payment.
        world
            .content
            .hooks
            .get("provider.runes")
            .is_some_and(|provider| !provider.is_null())
            .then_some(false)
    }

    /// `client.queueSpellResult` with the cast's outcome.
    fn spell_result(&mut self, world: &mut World, ctx: &TickContext, player: u32, r: Json) {
        let _ = self
            .host(world, ctx)
            .call("client.queueSpellResult", &[json!(player), r]);
    }

    /// A refusal: its game message, if any, and the failure result.
    #[allow(clippy::too_many_arguments)]
    fn refuse(
        &mut self,
        world: &mut World,
        ctx: &TickContext,
        player: u32,
        spell: i32,
        target: &str,
        text: Option<&str>,
        reason: &str,
    ) -> Result<(), String> {
        if let Some(text) = text {
            crate::messages::chat(world, player, text);
        }
        let r = json!({ "spellId": spell, "outcome": "failure", "reason": reason, "targetType": target });
        self.spell_result(world, ctx, player, r);
        Ok(())
    }

    fn success(
        &mut self,
        world: &mut World,
        ctx: &TickContext,
        player: u32,
        spell: i32,
        target: &str,
        bill: &[(i32, i64)],
    ) {
        let r = json!({ "spellId": spell, "outcome": "success", "targetType": target,
            "runesConsumed": magic::bill_json(bill) });
        self.spell_result(world, ctx, player, r);
    }

    /// The cast's animation, graphic on the caster and sound.
    fn cast_effects(
        &mut self,
        world: &mut World,
        ctx: &TickContext,
        player: u32,
        anim: Option<i64>,
        spot: Option<(i64, i64)>,
        sound: Option<i64>,
    ) {
        if let Some(anim) = anim {
            world
                .players
                .get_mut(&player)
                .unwrap()
                .queue_seq(anim, 0, false);
        }
        let mut host = self.host(world, ctx);
        if let Some((spot, height)) = spot {
            let fx = json!({ "tick": ctx.tick, "playerId": player, "spotId": spot, "delay": 0, "height": height });
            let _ = host.call("animation.spotAnimation", &[fx]);
        }
        if let Some(sound) = sound.filter(|&s| s > 0) {
            let _ = host.call("sound.play", &[player_ref(player), json!(sound)]);
        }
    }

    fn add_xp(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        skill: i64,
        xp: f64,
    ) {
        let Ok(index) = usize::try_from(skill) else {
            return;
        };
        let xp = self.skill_xp_award(world, ctx, player, index, xp, "skill");
        if xp > 0.0 {
            let _ = self.host(world, ctx).call(
                "skills.addXp",
                &[player_ref(player), json!(skill), json!(xp)],
            );
        }
    }

    pub(super) fn cast(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        spell: i64,
        on: &Target,
    ) -> Result<(), String> {
        let id = magic::resolve(world, spell).ok_or_else(|| format!("no spell {spell}"))?;
        self.on_interrupt(world, ctx, player);
        let level = world.players[&player].actor.level;
        let target = match *on {
            Target::Item { slot, id: item } => {
                if slot_item(world, player, i64::from(slot)) != Some(item) {
                    return Err("the item is not in that slot".into());
                }
                json!({ "type": "item", "slot": slot, "itemId": item })
            }
            Target::Slot { .. } => return Err("a spell on an item names an item target".into()),
            Target::Npc { id } => json!({ "type": "npc", "npcId": id }),
            Target::Player { id } => json!({ "type": "player", "playerId": id }),
            Target::Loc {
                id,
                x,
                y,
                ref source_key,
            } => {
                self.capture_location(
                    world,
                    ctx,
                    player,
                    id,
                    (x, y, level),
                    source_key.as_deref(),
                    None,
                )?;
                let mut target = json!({ "type": "loc", "locId": id, "tile": { "x": x, "y": y, "plane": level } });
                if let Some(key) = source_key {
                    target["sourceKey"] = json!(key);
                }
                target
            }
            Target::Obj { id, x, y } => {
                json!({ "type": "obj", "objId": id, "tile": { "x": x, "y": y, "plane": level } })
            }
        };
        // Content spells (item spells, Telekinetic Grab, Vengeance Other, ...) answer first;
        // `true` is handled with no result yet.
        if let Some(f) = gamemode_hook(world, "tryCastSupportSpell") {
            let request =
                json!({ "spellId": id, "target": target, "modifiers": { "castMode": "manual" } });
            let r = self.call(
                world,
                ctx,
                f,
                &[player_ref(player), request, json!(ctx.tick)],
            );
            if r.is_object() {
                self.spell_result(world, ctx, player, r);
                return Ok(());
            }
            if r == json!(true) {
                return Ok(());
            }
        }
        let s = &world.rules.spells[&id];
        let (combat, conversion) = (s.combat, s.raw["locConversion"].is_object());
        let utility = crate::combat_rules(&*world.ruleset).player_utility_spell(&s.raw);
        match *on {
            Target::Npc { id: npc } if combat => self.cast_on_npc(world, ctx, player, id, npc),
            Target::Player { id: other } if combat || utility => {
                self.cast_on_player(world, ctx, player, id, other)
            }
            Target::Loc {
                id: loc,
                x,
                y,
                ref source_key,
            } if conversion => self.cast_on_loc(
                world,
                ctx,
                player,
                id,
                loc,
                (x, y, level),
                source_key.as_deref(),
            ),
            _ => {
                let kind = target["type"].as_str().unwrap_or("").to_string();
                let text = Some("Nothing interesting happens.");
                self.refuse(world, ctx, player, id, &kind, text, "invalid_target")
            }
        }
    }

    /// A combat spell on an NPC: the combat flow walks into range, then checks, pays and
    /// casts it once.
    fn cast_on_npc(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        spell: i32,
        npc: u32,
    ) -> Result<(), String> {
        if !world.npcs.contains_key(&npc) {
            return Err(format!("no npc {npc}"));
        }
        if let Some(text) = self.player_npc_attack_failure(
            world,
            ctx,
            player,
            npc,
            kit_core::AttackType::Magic,
            Some(spell),
        ) {
            if !text.is_empty() {
                crate::messages::chat(world, player, &text);
            }
            return Ok(());
        }
        let Some(f) = world.combat.players.get_mut(&player) else {
            return Err("the player is not in combat yet".into());
        };
        f.manual_spell = Some(spell);
        let p = &world.players[&player];
        let run = p.resolve_run(p.wants_to_run());
        if crate::combat::start_npc_attack(world, player, npc, run) {
            world
                .players
                .get_mut(&player)
                .unwrap()
                .set_interaction(i64::from(npc));
            Ok(())
        } else {
            world.combat.players.get_mut(&player).unwrap().manual_spell = None;
            Err(format!("no route to npc {npc}"))
        }
    }

    /// A combat spell on a player: the PvP checks, then the combat flow casts it once.
    fn cast_on_player(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        spell: i32,
        target: u32,
    ) -> Result<(), String> {
        if !world.players.get(&target).is_some_and(|t| t.connected()) {
            return Err(format!("no player {target}"));
        }
        if let Some(why) = crate::pvp::refusal(world, ctx, self, player, target, true) {
            if why.is_empty() {
                return Err("that player cannot be attacked".into());
            }
            return self.refuse(
                world,
                ctx,
                player,
                spell,
                "player",
                Some(&why),
                "invalid_target",
            );
        }
        let Some(f) = world.combat.players.get_mut(&player) else {
            return Err("the player is not in combat yet".into());
        };
        f.manual_spell = Some(spell);
        let p = &world.players[&player];
        let run = p.resolve_run(p.wants_to_run());
        if crate::combat::start_attack(world, player, kit_core::EntityRef::Player(target), run) {
            Ok(())
        } else {
            world.combat.players.get_mut(&player).unwrap().manual_spell = None;
            Err(format!("no route to player {target}"))
        }
    }

    /// The spell's checks with the content's rune sources.
    fn precheck(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        spell: i32,
    ) -> Result<(), magic::Refusal> {
        let origin = magic::CastOrigin::capture(world, player).ok_or(magic::Refusal::Target)?;
        let mut s = world.rules.spells[&spell].clone();
        let src = self
            .rune_sources(world, ctx, player)
            .unwrap_or_else(|| magic::sources(world, player));
        if !origin.valid(world) {
            return Err(magic::Refusal::Target);
        }
        s.runes = <Self as crate::content::Content>::spell_costs(
            self, world, ctx, spell, &s.runes, &src,
        )?;
        if !origin.valid(world) {
            return Err(magic::Refusal::Target);
        }
        magic::check(world, player, &s, magic::On::Nothing, &src).map(|_| ())
    }

    /// `locConversion` (charge orb): checked here, cast on arrival beside the loc.
    #[allow(clippy::too_many_arguments)]
    fn cast_on_loc(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        spell: i32,
        loc: i64,
        tile: (i32, i32, i32),
        source_key: Option<&str>,
    ) -> Result<(), String> {
        let (guard, route, face) =
            self.capture_location(world, ctx, player, loc, tile, source_key, None)?;
        let named_loc = Some(guard);
        if let Err((reason, text)) =
            self.loc_spell_check(world, ctx, player, spell, loc, tile, named_loc.as_ref())
        {
            return self.refuse(world, ctx, player, spell, "loc", text.as_deref(), reason);
        }
        let p = &world.players[&player];
        let it = Interaction {
            named_loc,
            scope: None,
            target: Reach::Fixed {
                route,
                level: tile.2,
                face,
            },
            run: p.resolve_run(p.wants_to_run()),
            source: None,
            inventory_input: None,
            arrive: Arrive::LocSpell { spell, loc, tile },
            routed: None,
            queued: None,
        };
        self.interact(world, ctx, player, it)
    }

    /// `LocationSpellService.cast` without the adjacency and cooldown: the obelisk, the map
    /// placement, an unpowered orb and the spell's own checks.
    #[allow(clippy::too_many_arguments)]
    fn loc_spell_check(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        spell: i32,
        loc: i64,
        tile: (i32, i32, i32),
        named_loc: Option<&crate::host::LocationTarget>,
    ) -> Result<(), (&'static str, Option<String>)> {
        let recipe = world.rules.spells[&spell].raw["locConversion"].clone();
        if recipe["locId"].as_i64() != Some(loc) {
            let text = "You can only charge this orb at the Obelisk of the correct element.";
            return Err(("charge_orb_wrong_obelisk", Some(text.into())));
        }
        // Validate the exact mapped scene placement, including private/shared instances.
        let level = world.players[&player].actor.level;
        if tile.2 != level
            || match named_loc {
                Some(target) => !self.location_target_valid(world, player, target, ctx.tick),
                None => self
                    .data
                    .placement_in_view(world, player, loc, tile)
                    .is_none(),
            }
        {
            return Err(("invalid_target", None));
        }
        let input = recipe["inputItemId"].as_i64().unwrap_or(-1) as i32;
        if !held_single(world, player, input) {
            return Err((
                "charge_orb_missing_orb",
                Some("You need an unpowered orb to cast this spell.".into()),
            ));
        }
        self.precheck(world, ctx, player, spell).map_err(|r| {
            let text = match r {
                magic::Refusal::Level(_) => {
                    "Your Magic level is too low to cast this spell.".into()
                }
                _ => r.message(),
            };
            (r.reason(), Some(text))
        })
    }

    /// Arrived beside the obelisk: charge every unpowered orb held, one per cast.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn arrive_loc_spell(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        spell: i32,
        loc: i64,
        tile: (i32, i32, i32),
        named_loc: Option<crate::host::LocationTarget>,
    ) {
        let scope = Some(world.content.interaction_scope(player, None));
        let input = world.rules.spells[&spell].raw["locConversion"]["inputItemId"]
            .as_i64()
            .unwrap_or(-1) as i32;
        let left = world.players[&player]
            .record
            .inventory
            .slots
            .iter()
            .filter(|s| s.item == input && s.qty == 1)
            .count();
        // `openSkillMulti`: the gamemode asks how many, and the batch waits for
        // `magic.beginLocSpell`. Without the hook every orb held is charged.
        let output = world.rules.spells[&spell].raw["locConversion"]["outputItemId"].clone();
        let max = left.max(1) as i64;
        let asked = match gamemode_hook(world, "promptSpellQuantity") {
            Some(f) => {
                let req = json!({ "spellId": spell, "itemId": output, "max": max });
                self.call(world, ctx, f, &[player_ref(player), req]) == json!(true)
            }
            None => false,
        };
        let next = world.content.player(player).loc_spell_ready.max(ctx.tick);
        world.content.player(player).loc_spell = Some(LocSpell {
            named_loc,
            scope,
            spell,
            loc,
            tile,
            left: max,
            next: if asked { u64::MAX } else { next },
        });
        self.drain(world, ctx);
        if !asked {
            self.loc_spell_step(world, ctx, player);
        }
    }

    fn loc_spell_reachable(
        &mut self,
        world: &mut World,
        player: u32,
        batch: &LocSpell,
        tick: u64,
    ) -> bool {
        let Some(target) = &batch.named_loc else {
            // A batch without a named loc has no proof of which source accepted the cast.
            return false;
        };
        if !world.content.interaction_scope_valid(player, batch.scope)
            || !self.location_target_valid(world, player, target, tick)
        {
            return false;
        }
        let route = target.route;
        crate::entities::with_view(world, player, |w| {
            w.players.get(&player).is_some_and(|p| {
                p.connected()
                    && p.actor.level == batch.tile.2
                    && route.has_arrived(
                        p.actor.tile_x,
                        p.actor.tile_y,
                        1,
                        &w.collision,
                        p.actor.level,
                    )
            })
        })
    }

    /// One conversion of the batch when it is due, then the next six ticks later.
    pub(super) fn loc_spell_step(&mut self, world: &mut World, ctx: &mut TickContext, player: u32) {
        let Some(mut batch) = world.content.player(player).loc_spell.clone() else {
            return;
        };
        if !self.loc_spell_reachable(world, player, &batch, ctx.tick) {
            world.content.player(player).loc_spell = None;
            return;
        }
        if ctx.tick < batch.next {
            return;
        }
        world.content.player(player).loc_spell = None;
        let LocSpell {
            spell, loc, tile, ..
        } = batch;
        if let Err((reason, text)) = self.loc_spell_check(
            world,
            ctx,
            player,
            spell,
            loc,
            tile,
            batch.named_loc.as_ref(),
        ) {
            let _ = self.refuse(world, ctx, player, spell, "loc", text.as_deref(), reason);
            return;
        }
        if !self.loc_spell_reachable(world, player, &batch, ctx.tick) {
            return;
        }
        let recipe = world.rules.spells[&spell].raw["locConversion"].clone();
        let input = recipe["inputItemId"].as_i64().unwrap_or(-1) as i32;
        let output = recipe["outputItemId"].as_i64().unwrap_or(-1);
        let slots = &world.players[&player].record.inventory.slots;
        let Some(slot) = slots.iter().position(|s| s.item == input && s.qty == 1) else {
            return;
        };
        // The bill includes the orb itself, which frees its slot for the charged one.
        let Some(target) = &batch.named_loc else {
            return;
        };
        let route = target.route;
        let bill = match magic::cast(
            world,
            ctx,
            self,
            player,
            spell,
            magic::On::Nothing,
            Some(route),
            None,
        ) {
            Ok(b) => b,
            Err(r) => {
                let _ = self.refuse(
                    world,
                    ctx,
                    player,
                    spell,
                    "loc",
                    Some(&r.message()),
                    r.reason(),
                );
                return;
            }
        };
        let items = world.rules.items.clone();
        let inv = &mut world.players.get_mut(&player).unwrap().record.inventory;
        if inv.slots[slot].item <= 0 {
            let _ = inv.set(slot as i64, output, 1, None);
        } else {
            let _ = inv.add(&items, output, 1, true, None);
        }
        world.content.out(player).inventory = true;
        let delay = recipe["delayTicks"].as_u64().unwrap_or(3);
        world.content.player(player).loc_spell_ready = ctx.tick + delay;
        let s = world.rules.spells[&spell].clone();
        let xp = s.raw["experienceGained"].as_f64().unwrap_or(0.0);
        let sound = s.raw["castSoundId"].as_i64();
        let spot = s
            .cast_spot
            .map(|(g, _)| (g, s.raw["castSpotAnimHeight"].as_i64().unwrap_or(100)));
        self.cast_effects(world, ctx, player, s.cast_anim, spot, sound);
        let magic = world.rules.ids.skills.magic as i64;
        self.add_xp(world, ctx, player, magic, xp);
        self.success(world, ctx, player, spell, "loc", &bill);
        batch.left -= 1;
        if batch.left > 0 {
            batch.next = ctx.tick + 6;
            world.content.player(player).loc_spell = Some(batch);
        }
    }
}

fn held_single(world: &World, player: u32, item: i32) -> bool {
    (world.players[&player].record.inventory.slots.iter()).any(|s| s.item == item && s.qty == 1)
}
