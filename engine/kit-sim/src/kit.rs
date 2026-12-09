//! [`KitContent`]: the pipeline's [`Content`] hooks running a `@runic/kit` pack in a
//! kit-content [`Sandbox`] over a [`WorldHost`].

use std::collections::{BTreeMap, BTreeSet};

use kit_content::{BindingId, Error, FnId, Host, Limits, Manifest, Outcome, Sandbox, Step};
use kit_core::TickContext;
use kit_protocol::wire::{Intent, ResumeValue, Target, UI_TEXT_MAX_CHARS};
use kit_tasks::{
    Action, ActionHost, ActionScheduler, Done, Owner, PromptKind, QueueHost, QueueTaskSet,
    TaskPriority, Wait,
};
use serde_json::{Value as Json, json};

use crate::content::{Content, MAX_PLAN_MESSAGE_UNITS};
use crate::dispatch::{Data, WorldHost, player_ref};
use crate::host::{
    Approach, ApproachTarget, Arrive, Interaction, InvokeGuard, Job, QueuedInteraction, Reach,
    Resumed,
};
use crate::interact::beside;
use crate::providers::gamemode_hook;
use crate::world::{PLAYER_INDEX_OFFSET, World};

struct LocationApproachRange {
    range: i32,
    surface: bool,
}

mod cast;
mod fns;
mod ground;
mod intents;
mod inventory;
mod triggers;
mod wield;

pub struct KitContent {
    pub sandbox: Sandbox,
    pub data: Data,
    zones: triggers::ZoneIndex,
    intents: intents::IntentSchemas,
    /// The pack's client-owned settings (`preferences.json`): varp to the bits the client owns.
    prefs: BTreeMap<u32, Option<i64>>,
    fns: fns::FnSweep,
    /// Ticks between releases of the function handles nothing holds.
    pub sweep_ticks: u64,
}

impl KitContent {
    fn evaluate_xp_award(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        skill: usize,
        base: f64,
        facts: Json,
    ) -> f64 {
        let Some(f) = gamemode_hook(world, "getSkillXpAward") else {
            return base;
        };
        let value = self.read_policy(
            world,
            ctx,
            f,
            &[player_ref(player), json!(skill), json!(base), facts],
        );
        if let Some(xp) = value.as_ref().and_then(Json::as_f64).filter(|n| {
            n.is_finite() && *n >= 0.0 && *n * 10.0 <= kit_core::MAX_SAFE_INTEGER as f64
        }) {
            xp
        } else {
            world.content.logs.push((
                "error".into(),
                "Invalid or effectful XP award policy; refusing XP".into(),
            ));
            0.0
        }
    }
    fn emit_combat_event(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        attack: &kit_combat::Attack,
        attempt: Option<bool>,
        applied: Option<(&kit_combat::AppliedHit, Json)>,
    ) {
        // Earlier listeners may remove/reuse a participant's ID. Never hydrate
        // a notification as a replacement actor, even within the same combat phase.
        let current = |who| match who {
            kit_core::EntityRef::Player(id) => world.players.contains_key(&id),
            kit_core::EntityRef::Npc(id) => world.npcs.contains_key(&id),
        };
        let epochs = [attack.attacker, attack.target]
            .map(|who| *world.content.combat_lifetimes.get(&who).unwrap_or(&0));
        if !current(attack.attacker)
            || !current(attack.target)
            || epochs.contains(&u64::MAX)
            || attack.lifetimes != Some(epochs)
        {
            return;
        }
        let entity = |who| match who {
            kit_core::EntityRef::Player(id) => json!({"kind":"player", "player":player_ref(id)}),
            kit_core::EntityRef::Npc(id) => {
                json!({"kind":"npc", "npc":crate::dispatch::npc_ref(id)})
            }
        };
        let mut event = json!({
            "attacker": entity(attack.attacker), "target": entity(attack.target),
            "attackType": match attack.traits.kind {
                kit_core::AttackType::Melee => "melee",
                kit_core::AttackType::Ranged => "ranged",
                kit_core::AttackType::Magic => "magic",
            },
            "tick": attack.clock,
        });
        if let Some(spell) = attack.traits.spell.filter(|s| *s > 0) {
            event["spellId"] = json!(spell);
        }
        let name = if let Some((hit, equipment)) = applied {
            event["damage"] = json!(hit.amount);
            event["landed"] = json!(hit.pending.landed);
            event["hitpointsAfter"] = json!(hit.hp);
            event["appliedTick"] = json!(hit.clock);
            event["targetEquipment"] = equipment;
            "combat:hit"
        } else if let Some(manual) = attempt {
            event["manualSpell"] = json!(manual);
            event["autocast"] = json!(attack.traits.autocast);
            "combat:attempt"
        } else {
            "combat:attack"
        };
        self.emit(world, ctx, name, event);
    }

    /// Verifies and loads the pack, running its `register(kit)` against `world`.
    pub fn load(
        bundle: &str,
        manifest: &Manifest,
        data: Data,
        world: &mut World,
        ctx: &mut TickContext,
    ) -> Result<Self, Error> {
        if let Some(v) = manifest.engine_providers
            && v != crate::providers::VERSION
        {
            return Err(Error::Manifest(format!(
                "engineProviders {v}, the engine reads version {}: rebuild the pack",
                crate::providers::VERSION
            )));
        }
        let mut kit = Self {
            // A player mounts a vanilla tree only while their state's probe needs it (KIT-17 to
            // 19): under 0.1 MB of heap at login, plus about 0.05 MB a tree they are mid-quest in
            // or last talked to (3.4 MB with every tree). QuickJS only collects once the heap
            // grows half again past its last collection: 2 GB holds about 1,500 players 15 trees
            // deep, over 10,000 at login.
            sandbox: Sandbox::new(Limits {
                memory: 2 << 30,
                ..Limits::default()
            })?,
            intents: intents::schemas(&data)?,
            prefs: preferences(&data)?,
            data,
            zones: triggers::ZoneIndex::default(),
            fns: fns::FnSweep::default(),
            sweep_ticks: fns::SWEEP_TICKS,
        };
        (world.load_ruleset(&kit.data.files)).map_err(Error::Manifest)?;
        kit.data.load_files()?;
        if let Some(areas) = kit.data.files.get("areas.json") {
            let areas = crate::pvp::Areas::parse(areas)
                .map_err(|e| Error::Manifest(format!("areas.json: {e}")))?;
            world.rules.areas = areas.on_world(world.rules.world());
        }
        // The pack's gameframe is the one copy of the root per display mode.
        if let Some(layout) = kit.data.files.get("client-layout.json") {
            let v: Json = serde_json::from_str(layout)
                .map_err(|e| Error::Manifest(format!("client-layout.json: {e}")))?;
            let roots: Vec<(i64, i64)> = (v["roots"].as_array().into_iter().flatten())
                .filter_map(|r| Some((r["displayMode"].as_i64()?, r["group"].as_i64()?)))
                .collect();
            if !roots.is_empty() {
                world.rules.ids.gameframe.roots = roots;
                world.sync_rules();
            }
        }
        // The client decodes chat with its cache's table; the server codes with the same one.
        if let Some(Ok(Some(bits))) = kit.data.defs.as_ref().map(|d| d.source().binary("huffman")) {
            let table = kit_protocol::huffman::Huffman::new(&bits);
            world.chat_huffman = Some(std::sync::Arc::new(table));
        }
        if let Some(defs) = kit.data.defs.clone() {
            // Cache-backed packed fields must share the same backing words as
            // client scripts; without these definitions, a read of a field whose
            // word was written returns zero and writes live in a separate map.
            for (&id, field) in defs.varbits() {
                world.rules.items.varbits.insert(
                    id,
                    kit_items::VarbitDef {
                        base: u32::from(field.base_var),
                        lsb: field.start_bit,
                        msb: field.end_bit,
                    },
                );
            }
            // Existing worlds may predate packed-field loading. Preserve their
            // explicit values while binding them to the now-authoritative words;
            // do not run save-load migrations or discard live session fields.
            for player in world.players.values_mut() {
                for (id, value) in player.record.vars.varbits.clone() {
                    player.record.vars.set_varbit(&world.rules.items, id, value);
                }
            }
            if !defs.npcs().is_empty() {
                world.rules.npc_ops = defs
                    .npcs()
                    .iter()
                    .map(|(&id, t)| (i64::from(id), t.clone()))
                    .collect();
            }
            for (id, obj) in defs.objs() {
                let def = item_def(&world.rules.ids.slots, obj);
                if def.equip_slot.is_some() {
                    let params = &world.rules.ids.params;
                    let worn = crate::equip::Worn::from_params(params, &obj.params);
                    world.rules.worn.insert(*id as i32, worn);
                }
                world.rules.items.items.insert(*id as i32, def);
            }
        }
        for (&id, rule) in &world.rules.item_rules {
            if let Some(worn) = world.rules.worn.get_mut(&id) {
                for (column, points) in rule.worn_bonus_overrides.iter().enumerate() {
                    if let Some(points) = points {
                        worn.bonuses[column] = *points;
                        worn.bonus_milli[column] = 0;
                    }
                }
            }
            if rule.bank_state_stackable {
                world
                    .rules
                    .items
                    .items
                    .entry(id)
                    .or_insert_with(|| kit_items::ItemDef {
                        stackable: rule.ground.stackable,
                        note_link: -1,
                        ..Default::default()
                    })
                    .bank_state_stackable = true;
            }
        }
        let mut host = WorldHost {
            world,
            data: &mut kit.data,
            tick: ctx.tick,
            cycling: None,
        };
        host.load_static_locations().map_err(Error::Manifest)?;
        kit.sandbox.load(bundle, manifest, &mut host, ctx)?;
        kit.drain(world, ctx);
        kit.load_spells(world, ctx);
        kit.load_combat(world, ctx);
        Ok(kit)
    }

    /// One sandbox call with the world as host. A content error is logged, not fatal.
    fn run<R>(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        f: impl FnOnce(&mut Sandbox, &mut WorldHost, &mut TickContext) -> Result<R, Error>,
    ) -> Option<R> {
        let mut host = WorldHost {
            world,
            data: &mut self.data,
            tick: ctx.tick,
            cycling: None,
        };
        match f(&mut self.sandbox, &mut host, ctx) {
            Ok(r) => Some(r),
            Err(e) => {
                world.content.logs.push(("error".into(), e.to_string()));
                None
            }
        }
    }

    /// Runs a handler; a returned script goes on the player's queue at standard priority.
    fn invoke(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: Option<u32>,
        binding: BindingId,
        event: &Json,
    ) {
        let out = self.run(world, ctx, |sb, h, t| sb.invoke(binding, event, h, t));
        if let Some(Outcome::Script(s)) = out {
            match player.filter(|p| world.players.contains_key(p)) {
                Some(p) => world
                    .content
                    .player(p)
                    .queue
                    .queue(TaskPriority::Standard, u64::from(s)),
                None => self.sandbox.drop_script(s),
            }
        }
        self.drain(world, ctx);
    }

    /// Releases the function handles nothing in the world holds any more.
    fn sweep_fns(&mut self, world: &World) {
        let next = FnId::try_from(self.sandbox.counters()[1]).unwrap_or(FnId::MAX);
        let Some(held) = fns::held(&world.content, &self.sandbox.registry()) else {
            return;
        };
        for f in self.fns.unheld(next, &held) {
            self.sandbox.drop_fn(f);
        }
    }

    /// Deferred callbacks and terminated scripts, until none are left.
    fn drain(&mut self, world: &mut World, ctx: &mut TickContext) {
        loop {
            let mut ended = Vec::new();
            for p in world.content.players.values_mut() {
                ended.append(&mut p.queue.terminated);
            }
            for s in ended {
                if let Some(f) = world.content.on_terminate.remove(&s) {
                    world.content.deferred.push((f, vec![]));
                }
                self.sandbox.drop_script(s as u32);
            }
            for (player, slot, item, label) in std::mem::take(&mut world.content.equipment_ops) {
                self.equipment_op(world, ctx, player, (slot, item), &label);
            }
            if world.content.deferred.is_empty() {
                if world.content.snapshots.is_empty() {
                    return;
                }
                self.encode_snapshots(world, ctx);
                continue;
            }
            for (f, args) in std::mem::take(&mut world.content.deferred) {
                if let Some(Outcome::Script(s)) =
                    self.run(world, ctx, |sb, h, t| sb.callback(f, &args, h, t))
                {
                    self.sandbox.drop_script(s);
                }
            }
        }
    }

    /// `performEquipmentAction` past Remove: the item's equipment binding, else Check's
    /// examine line.
    fn equipment_op(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        (slot, item): (i64, i64),
        label: &str,
    ) {
        if !world.players.contains_key(&player) {
            return;
        }
        let option = label.trim().to_lowercase();
        let binding = self
            .sandbox
            .registry()
            .find_equipment_action(item, Some(&option));
        if let Some(b) = binding {
            let fields =
                json!({ "slot": slot, "itemId": item, "option": option, "rawOption": label });
            let event = Self::event(ctx, player, fields);
            self.schedule(world, ctx, player, b, event);
        } else if option == "check" {
            let obj = self.data.obj(item);
            let name = obj["name"]
                .as_str()
                .filter(|n| !n.is_empty())
                .unwrap_or("item");
            let examine = obj["examine"].as_str().filter(|e| !e.is_empty());
            let text = format!(
                "You check the {}. {}",
                name.to_lowercase(),
                examine.unwrap_or("It looks ordinary.")
            );
            self.host(world, ctx).chat(player, "game", &text);
        }
    }

    /// Queue an ordinary player callback (UI, inventory or triggers) for the scripts phase.
    fn schedule(
        &mut self,
        world: &mut World,
        ctx: &TickContext,
        player: u32,
        binding: BindingId,
        event: Json,
    ) {
        self.schedule_guarded(
            world,
            ctx,
            player,
            binding,
            event,
            InvokeGuard::Unrestricted,
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn schedule_guarded(
        &mut self,
        world: &mut World,
        ctx: &TickContext,
        player: u32,
        binding: BindingId,
        event: Json,
        guard: InvokeGuard,
    ) -> u64 {
        let c = &mut world.content;
        let job = c.job(Job::Invoke {
            player: Some(player),
            binding,
            event,
            guard,
        });
        c.scheduler
            .schedule_at(ctx.tick as i64, job, None, Some(Owner::Player(player)));
        job
    }

    /// `scriptScheduler.process(tick)`: due jobs in (tick, id) order.
    fn process(&mut self, world: &mut World, ctx: &mut TickContext) {
        let mut due = Vec::new();
        world
            .content
            .scheduler
            .process(ctx.tick as i64, &mut |_, _, job, _| due.push(job));
        for job in due {
            let Some(j) = world.content.jobs.get(&job).cloned() else {
                continue;
            };
            match j {
                Job::Invoke {
                    player,
                    binding,
                    event,
                    guard,
                } => {
                    world.content.jobs.remove(&job);
                    // A queued NPC delivery still belongs to its original click.
                    // New input clears/replaces this receipt through on_interrupt.
                    let pending = player.and_then(|p| {
                        let c = world.content.player(p);
                        if c.interaction
                            .as_ref()
                            .and_then(|it| it.queued.as_ref())
                            .is_some_and(|q| q.job == job)
                        {
                            c.interaction.take()
                        } else {
                            None
                        }
                    });
                    let queued_guard = match &guard {
                        InvokeGuard::Interaction(it) => it.queued.as_ref(),
                        _ => None,
                    };
                    let owns_pending = queued_guard
                        .zip(pending.as_ref())
                        .is_some_and(|(q, it)| it.queued.as_ref() == Some(q));
                    if (queued_guard.is_some() || pending.is_some()) && !owns_pending {
                        continue;
                    }
                    let valid = match &guard {
                        InvokeGuard::Unrestricted => {
                            player.is_none()
                                || !self.sandbox.registry().is_inventory_input_binding(binding)
                        }
                        InvokeGuard::Legacy => player.is_none(),
                        InvokeGuard::Interaction(it) => player.is_some_and(|p| {
                            self.interaction_ready(world, p, it, &event, ctx.tick)
                        }),
                        InvokeGuard::Inventory(input) => {
                            player.is_some_and(|p| Self::inventory_input_matches(world, p, input))
                        }
                    };
                    if !valid {
                        if owns_pending {
                            let mut it = pending.unwrap();
                            let origin = it.queued.take().unwrap().origin;
                            let p = player.unwrap();
                            // Only lost reach is recoverable. A changed player,
                            // target lifetime/scope, source item or binding retires it.
                            let unchanged = world.players.get(&p).is_some_and(|player| {
                                player.connected()
                                    && (
                                        player.actor.tile_x,
                                        player.actor.tile_y,
                                        player.actor.level,
                                    ) == origin
                            });
                            if unchanged
                                && self.interaction_context_valid(world, p, &it, ctx.tick)
                                && Self::interaction_target(world, &it)
                                    .is_some_and(|target| target.1 == origin.2)
                                && self.sandbox.registry().handler(binding).is_some()
                            {
                                it.routed = None;
                                world.content.player(p).interaction = Some(it);
                            }
                        }
                        continue;
                    }
                    // Earlier jobs can unmount a reactive interface and unregister its
                    // handlers. A queued action belongs to that old binding, never to
                    // the replacement mounted at the same widget address.
                    let still_registered = self.sandbox.registry().handler(binding).is_some();
                    if still_registered && player.is_none_or(|p| world.players.contains_key(&p)) {
                        let allowed = match (&guard, player) {
                            (InvokeGuard::Inventory(input), Some(p)) => {
                                self.inventory_input_allowed(world, ctx, p, input)
                            }
                            (InvokeGuard::Interaction(it), Some(p)) => {
                                it.inventory_input.as_ref().is_none_or(|input| {
                                    self.inventory_input_allowed(world, ctx, p, input)
                                }) && self.interaction_ready(world, p, it, &event, ctx.tick)
                            }
                            _ => true,
                        };
                        if allowed && self.sandbox.registry().handler(binding).is_some() {
                            self.invoke(world, ctx, player, binding, &event);
                        }
                    }
                }
                Job::InventoryOption {
                    player,
                    scope,
                    input,
                } => {
                    world.content.jobs.remove(&job);
                    if !world.content.interaction_scope_valid(player, Some(scope))
                        || world
                            .players
                            .get(&player)
                            .is_none_or(|p| !p.connected() || p.locked)
                        || !self.inventory_input_allowed(world, ctx, player, &input)
                        || !world.content.interaction_scope_valid(player, Some(scope))
                        || world
                            .players
                            .get(&player)
                            .is_none_or(|p| !p.connected() || p.locked)
                    {
                        continue;
                    }
                    let Some(item) = input["source"]["itemId"].as_i64() else {
                        continue;
                    };
                    let Some(option) = input["option"].as_str() else {
                        continue;
                    };
                    // Resolve at dispatch, as this request names an option rather
                    // than retaining a callback from the requesting sandbox call.
                    if !self.data.obj(item)["iops"].as_array().is_some_and(|ops| {
                        ops.iter().any(|op| {
                            op.as_str()
                                .is_some_and(|op| op.eq_ignore_ascii_case(option))
                        })
                    }) {
                        continue;
                    }
                    let binding = self.sandbox.registry().find_item_action(item, Some(option));
                    let Some(binding) = binding else {
                        if let Some(slot) = input["source"]["slot"].as_i64() {
                            let _ = self.wield(world, ctx, player, (slot, item), Some(option));
                        }
                        continue;
                    };
                    let selected = json!({"slot":input["source"]["slot"],"itemId":item});
                    let event = Self::event(
                        ctx,
                        player,
                        json!({
                            "source":selected,"target":selected,"option":option
                        }),
                    );
                    self.invoke(world, ctx, Some(player), binding, &event);
                }
                Job::Callback(f) => {
                    let args = [json!(ctx.tick)];
                    self.run(world, ctx, |sb, h, t| sb.callback(f, &args, h, t));
                    self.drain(world, ctx);
                }
            }
        }
    }

    fn event(ctx: &TickContext, player: u32, fields: Json) -> Json {
        let mut e = json!({ "$event": 1, "tick": ctx.tick, "player": { "$player": player } });
        if let Json::Object(o) = fields {
            for (k, v) in o {
                e[k] = v;
            }
        }
        e
    }

    fn emit(&mut self, world: &mut World, ctx: &mut TickContext, event: &str, payload: Json) {
        let mut host = WorldHost {
            world,
            data: &mut self.data,
            tick: ctx.tick,
            cycling: None,
        };
        host.emit(event, payload);
        self.drain(world, ctx);
    }

    /// A content callback's return value.
    fn call(&mut self, world: &mut World, ctx: &mut TickContext, f: u32, args: &[Json]) -> Json {
        match self.run(world, ctx, |sb, h, t| sb.callback(f, args, h, t)) {
            Some(Outcome::Value(v)) => v,
            Some(Outcome::Script(s)) => {
                self.sandbox.drop_script(s);
                Json::Null
            }
            None => Json::Null,
        }
    }

    /// Policies may inspect stable player facts, but never change gameplay,
    /// registrations, scheduling or the deterministic random stream. A caught
    /// rejected call still invalidates the result.
    fn read_policy(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        f: u32,
        args: &[Json],
    ) -> Option<Json> {
        struct ReadPolicy<'a> {
            host: &'a mut dyn Host,
            denied: bool,
        }
        impl Host for ReadPolicy<'_> {
            fn drain_jobs_on_error(&self) -> bool {
                true
            }
            fn authorize(&mut self, method: &str) -> Result<(), String> {
                if kit_content::policy_read_allowed(method) {
                    Ok(())
                } else {
                    self.denied = true;
                    Err(format!("read-only policy cannot call {method}"))
                }
            }
            fn call(&mut self, method: &str, args: &[Json]) -> Result<Json, String> {
                self.authorize(method)?;
                let method = if matches!(method, "player.skills.get" | "skills.get") {
                    "skills.projected"
                } else {
                    method
                };
                self.host.call(method, args)
            }
            fn log(&mut self, level: &str, text: &str) {
                self.host.log(level, text);
            }
        }
        let result = self.run(world, ctx, |sandbox, host, tick| {
            let mut host = ReadPolicy {
                host,
                denied: false,
            };
            let value = sandbox.callback(f, args, &mut host, tick)?;
            Ok((value, host.denied))
        });
        match result {
            Some((Outcome::Value(value), false)) => Some(value),
            Some((Outcome::Script(script), _)) => {
                self.sandbox.drop_script(script);
                None
            }
            _ => None,
        }
    }

    /// A gamemode approach-range hook for an NPC type; 0 (adjacent) unless it names more than 1.
    fn approach_range(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        hook: &str,
        type_id: i64,
        arg: Json,
    ) -> i32 {
        let Some(f) = gamemode_hook(world, hook) else {
            return 0;
        };
        let r = self.call(world, ctx, f, &[json!(type_id), arg]);
        r.as_f64()
            .filter(|r| r.is_finite() && *r > 1.0)
            .map_or(0, |r| r.trunc() as i32)
    }

    /// `queueGamemodeSnapshot`: each payload through its encoder, sent as the message it returns.
    fn encode_snapshots(&mut self, world: &mut World, ctx: &mut TickContext) {
        for (key, player, payload) in std::mem::take(&mut world.content.snapshots) {
            let Some(&(encoder, on_sent)) = world.content.encoders.get(&key) else {
                continue;
            };
            let args = [json!(player), payload.clone()];
            let out = self.call(world, ctx, encoder, &args);
            if out.is_null() {
                continue;
            }
            let message = &out["message"];
            let msg = if message["type"] == "custom" {
                let p = &message["payload"];
                (self.data).custom_message(p["name"].as_str().unwrap_or_default(), &p["fields"])
            } else {
                serde_json::from_value(message.clone()).map_err(|e| e.to_string())
            };
            match msg {
                Ok(msg) => {
                    world
                        .content
                        .out(player)
                        .misc
                        .push(("gamemode_snapshot", msg));
                    if let Some(f) = on_sent {
                        world.content.defer(f, args.to_vec());
                    }
                }
                Err(e) => world
                    .content
                    .logs
                    .push(("error".into(), format!("snapshot {key}: {e}"))),
            }
        }
    }

    fn host<'a>(&'a mut self, world: &'a mut World, ctx: &TickContext) -> WorldHost<'a, 'a> {
        WorldHost {
            world,
            data: &mut self.data,
            tick: ctx.tick,
            cycling: None,
        }
    }

    /// Re-read live actors after user callbacks; range-only support still requires
    /// both endpoints to exist in an instanced scene.
    fn approach_reachable(&mut self, world: &mut World, id: u32, ap: &Approach, tick: u64) -> bool {
        if !world.content.interaction_scope_valid(id, ap.scope) {
            return false;
        }
        if let ApproachTarget::Loc(target) = &ap.target {
            if !self.location_target_valid(world, id, target, tick) {
                return false;
            }
            let Some(p) = world.players.get(&id).filter(|p| p.connected()) else {
                return false;
            };
            let (x, y, level) = (p.actor.tile_x, p.actor.tile_y, p.actor.level);
            return crate::entities::with_view(world, id, |w| {
                target.route.has_arrived(x, y, 1, &w.collision, level)
            });
        }
        let Some(p) = world.players.get(&id).filter(|p| p.connected()) else {
            return false;
        };
        let (px, py, pl) = (p.actor.tile_x, p.actor.tile_y, p.actor.level);
        let target = match ap.target {
            ApproachTarget::Player(t) => world
                .players
                .get(&t)
                .filter(|t| t.connected())
                .map(|t| (t.actor.tile_x, t.actor.tile_y, t.actor.level)),
            ApproachTarget::Tile(x, y, level) => Some((x, y, level)),
            ApproachTarget::Loc(..) => unreachable!(),
        };
        let Some((x, y, level)) = target else {
            return false;
        };
        if pl != level
            || (i64::from(px) - i64::from(x))
                .abs()
                .max((i64::from(py) - i64::from(y)).abs())
                > ap.range
        {
            return false;
        }
        crate::entities::with_view(world, id, |w| {
            !(w.collision.scope_view.is_some_and(|v| v != -1) || w.collision.view.is_some())
                || [(px, py), (x, y)]
                    .into_iter()
                    .all(|(x, y)| w.collision.flag_at(x, y, pl).is_some_and(|f| f != -1))
        })
    }

    /// `startPlayerSupport` / `startTileSpell` each tick: walk on, or validate and arrive.
    fn approaches(&mut self, world: &mut World, ctx: &mut TickContext) {
        let ids: Vec<u32> = world
            .content
            .players
            .iter()
            .filter(|(_, p)| p.approach.is_some())
            .map(|(&id, _)| id)
            .collect();
        for id in ids {
            let Some(ap) = world.content.player(id).approach.clone() else {
                continue;
            };
            if !world.content.interaction_scope_valid(id, ap.scope) {
                world.content.player(id).approach = None;
                if let Some(p) = world.players.get_mut(&id) {
                    p.actor.clear_path();
                    p.clear_interaction_target();
                }
                continue;
            }
            if let ApproachTarget::Loc(target) = &ap.target
                && !self.location_target_valid(world, id, target, ctx.tick)
            {
                world.content.player(id).approach = None;
                if let Some(p) = world.players.get_mut(&id) {
                    p.actor.clear_path();
                    p.clear_interaction_target();
                }
                continue;
            }
            if !world.players.contains_key(&id) {
                continue;
            }
            let (_tx, _ty, _tl, target) = match &ap.target {
                ApproachTarget::Player(t) => match world.players.get(t).filter(|p| p.connected()) {
                    Some(o) => (
                        o.actor.tile_x,
                        o.actor.tile_y,
                        o.actor.level,
                        json!({ "$player": t }),
                    ),
                    None => {
                        world.content.player(id).approach = None;
                        let p = world.players.get_mut(&id).unwrap();
                        p.actor.clear_path();
                        p.clear_interaction_target();
                        continue;
                    }
                },
                ApproachTarget::Tile(x, y, l) => (*x, *y, *l, json!(ctx.tick)),
                ApproachTarget::Loc(t) => (t.x, t.y, t.level, json!(ctx.tick)),
            };
            let me = json!({ "$player": id });
            if self.approach_reachable(world, id, &ap, ctx.tick) {
                // Existing callers validate after stopping. Only the additional
                // arrival condition opts into retaining a route while in range.
                if ap.can_arrive.is_none()
                    && let Some(p) = world.players.get_mut(&id)
                {
                    p.actor.clear_path();
                }
                let valid = self.call(world, ctx, ap.validate, &[me.clone(), target.clone()])
                    == json!(true);
                if world
                    .content
                    .players
                    .get(&id)
                    .and_then(|p| p.approach.as_ref())
                    != Some(&ap)
                {
                    continue;
                }
                if !valid || !self.approach_reachable(world, id, &ap, ctx.tick) {
                    world.content.player(id).approach = None;
                    if let Some(p) = world.players.get_mut(&id) {
                        p.actor.clear_path();
                    }
                    continue;
                }
                let ready = ap.can_arrive.is_none_or(|callback| {
                    self.call(world, ctx, callback, &[me.clone(), target.clone()]) == json!(true)
                });
                // Either callback may cancel or replace the continuation or change its
                // actor/scene lifetime. Preserve a replacement and never deliver the old one.
                if world
                    .content
                    .players
                    .get(&id)
                    .and_then(|p| p.approach.as_ref())
                    != Some(&ap)
                {
                    continue;
                }
                if !self.approach_reachable(world, id, &ap, ctx.tick) {
                    world.content.player(id).approach = None;
                    if let Some(p) = world.players.get_mut(&id) {
                        p.actor.clear_path();
                    }
                    continue;
                }
                if ready {
                    if let Some(p) = world.players.get_mut(&id) {
                        p.actor.clear_path();
                    }
                    world.content.player(id).approach = None;
                    let args = match ap.target {
                        ApproachTarget::Player(_) => vec![me, target, json!(ctx.tick)],
                        ApproachTarget::Tile(..) | ApproachTarget::Loc(..) => {
                            vec![me, json!(ctx.tick)]
                        }
                    };
                    self.call(world, ctx, ap.on_arrive, &args);
                    continue;
                }
                // A false arrival predicate keeps the route alive. Read positions again:
                // callbacks can move actors without retiring their lifetime.
            }
            let Some(p) = world.players.get(&id) else {
                continue;
            };
            let (px, py, pl) = (p.actor.tile_x, p.actor.tile_y, p.actor.level);
            let (tx, ty) = match &ap.target {
                ApproachTarget::Player(t) => {
                    let Some(t) = world.players.get(t).filter(|t| t.connected()) else {
                        continue;
                    };
                    (t.actor.tile_x, t.actor.tile_y)
                }
                ApproachTarget::Tile(x, y, _) => (*x, *y),
                ApproachTarget::Loc(t) => (t.x, t.y),
            };
            if !world.players[&id].actor.has_path() {
                let req = kit_world::PathRequest {
                    from_x: px,
                    from_y: py,
                    plane: pl,
                    to_x: tx,
                    to_y: ty,
                    size: 1,
                };
                let run = world.players[&id].wants_to_run();
                let route = match &ap.target {
                    ApproachTarget::Loc(target) => Some(target.route),
                    _ => None,
                };
                let path = crate::entities::with_view(world, id, |w| {
                    (w.paths).find_path_steps(
                        &w.collision,
                        &req,
                        kit_world::DEFAULT_MAX_STEPS,
                        route,
                    )
                });
                match path {
                    Ok(s) if !s.steps.is_empty() => world
                        .players
                        .get_mut(&id)
                        .unwrap()
                        .actor
                        .set_path(&s.steps, run),
                    _ => world.content.player(id).approach = None,
                }
            }
        }
        self.drain(world, ctx);
    }

    /// Range hooks cannot bypass scene identity. Surface mode ignores only
    /// the endpoint object mask; ordinary numeric ranges retain strict rays.
    /// Invalid/asynchronous hooks fail closed for both click kinds.
    fn location_approach_range(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        hook: &str,
        args: &[Json],
    ) -> Result<Option<LocationApproachRange>, String> {
        let Some(f) = gamemode_hook(world, hook) else {
            return Ok(None);
        };
        let value = match self.run(world, ctx, |sb, h, t| sb.callback(f, args, h, t)) {
            Some(Outcome::Value(value)) => value,
            Some(Outcome::Script(script)) => {
                self.sandbox.drop_script(script);
                return Err("location approach range must be synchronous".into());
            }
            None => return Err("location approach range callback failed".into()),
        };
        if value.is_null() {
            return Ok(None);
        }
        let (range, surface) = if let Some(object) = value.as_object() {
            if object.len() != 2
                || object.get("lineOfSight").and_then(Json::as_str) != Some("surface")
            {
                return Err("invalid location approach range".into());
            }
            (&value["range"], true)
        } else {
            (&value, false)
        };
        range
            .as_i64()
            .filter(|n| (1..=32).contains(n))
            .map(|n| {
                Some(LocationApproachRange {
                    range: n as i32,
                    surface,
                })
            })
            .ok_or_else(|| "invalid location approach range".into())
    }

    fn location_range_route(
        route: kit_world::RouteStrategy,
        range: Option<LocationApproachRange>,
    ) -> kit_world::RouteStrategy {
        let Some(range) = range.filter(|range| range.range > 1 || range.surface) else {
            return route;
        };
        let (x, y) = route.approx_dest();
        let (width, height) = route.dest_size();
        if range.surface {
            kit_world::RouteStrategy::RectSurfaceLineOfSight {
                x,
                y,
                width,
                height,
                range: range.range,
            }
        } else {
            kit_world::RouteStrategy::RectLineOfSight {
                x,
                y,
                width,
                height,
                range: range.range,
            }
        }
    }

    #[allow(clippy::too_many_arguments, clippy::type_complexity)]
    fn capture_location(
        &mut self,
        world: &mut World,
        _ctx: &TickContext,
        player: u32,
        id: i64,
        tile: (i32, i32, i32),
        source_key: Option<&str>,
        action: Option<&str>,
    ) -> Result<
        (
            crate::host::LocationTarget,
            kit_world::RouteStrategy,
            (i32, i32),
        ),
        String,
    > {
        crate::locations::capture_target(
            world,
            &mut self.data,
            player,
            id,
            tile,
            source_key,
            action,
        )
    }

    fn location_valid(
        &mut self,
        world: &mut World,
        player: u32,
        it: &Interaction,
        tick: u64,
    ) -> bool {
        match &it.named_loc {
            Some(target) => self.location_target_valid(world, player, target, tick),
            // Older snapshots did not bind ordinary location clicks to a source.
            // A fixed non-ground interaction cannot safely resume without that proof.
            None => {
                !matches!(it.target, Reach::Fixed { .. })
                    || matches!(it.arrive, Arrive::Ground { .. })
            }
        }
    }

    fn location_target_valid(
        &mut self,
        world: &mut World,
        player: u32,
        target: &crate::host::LocationTarget,
        _tick: u64,
    ) -> bool {
        let Some(actor) = world.players.get(&player) else {
            return false;
        };
        if actor.actor.level != target.level {
            let view = world.content.world_view(player);
            if actor.actor.level + 1 != target.level
                || !(world.collision.bridge_at(target.x, target.y, view)
                    || world
                        .collision
                        .bridge_at(actor.actor.tile_x, actor.actor.tile_y, view))
            {
                return false;
            }
        }
        let level = actor.actor.level;
        let live = crate::locations::LocationReader {
            world,
            data: &mut self.data,
        }
        .interaction_placement(
            player,
            (i64::from(target.x), i64::from(target.y), i64::from(level)),
            target.id,
            target.source_key.as_deref(),
        );
        live["identity"].as_str() == Some(target.identity.as_str())
    }

    /// Replaces the player's interaction with `it` and starts walking to it (a new click
    /// interrupts weak scripts, interruptible actions, walks and combat).
    fn interact(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        mut it: Interaction,
    ) -> Result<(), String> {
        let target = match it.target {
            Reach::Npc { id, .. } => Some(kit_core::EntityRef::Npc(id)),
            Reach::Player(id) => Some(kit_core::EntityRef::Player(id)),
            Reach::Fixed { .. } => None,
        };
        it.scope = Some(world.content.interaction_scope(player, target));
        self.on_interrupt(world, ctx, player);
        let p = world.players.get_mut(&player).ok_or("no player")?;
        p.pending_walk = None;
        p.walk_destination = None;
        p.actor.clear_path();
        p.npc_combat = None;
        match it.target {
            Reach::Npc { id, .. } => p.set_interaction(i64::from(id)),
            Reach::Player(o) => p.set_interaction(PLAYER_INDEX_OFFSET + i64::from(o)),
            Reach::Fixed { .. } => p.clear_interaction_target(),
        }
        if let Some(f) = world.combat.players.get_mut(&player) {
            f.target = None;
        }
        world.content.player(player).interaction = Some(it);
        self.reach(world, ctx, player);
        Ok(())
    }

    /// The clicks waiting on a walk: arrive, or route on toward the target.
    fn interactions(&mut self, world: &mut World, ctx: &mut TickContext) {
        let ids: Vec<u32> = world
            .content
            .players
            .iter()
            .filter(|(_, p)| p.interaction.is_some())
            .map(|(&id, _)| id)
            .collect();
        for id in ids {
            self.reach(world, ctx, id);
        }
    }

    fn reach(&mut self, world: &mut World, ctx: &mut TickContext, id: u32) {
        crate::entities::with_view(world, id, |w| self.reach_in_view(w, ctx, id));
    }

    #[allow(clippy::type_complexity)]
    fn interaction_target(
        world: &World,
        it: &Interaction,
    ) -> Option<(kit_world::RouteStrategy, i32, Option<(i32, i32)>)> {
        match it.target {
            Reach::Fixed { route, level, face } => Some((route, level, Some(face))),
            Reach::Npc {
                id: npc,
                generation,
                range,
            } => world
                .npc_world
                .npcs
                .get(&npc)
                .filter(|_| {
                    !crate::npcs::is_dying(world, npc)
                        && world.content.npcs.get(&npc).map_or(0, |c| c.generation) == generation
                })
                .map(|n| {
                    let size = world.npcs.get(&npc).map_or(1, |m| m.spawn.size).max(1);
                    let (x, y) = (n.actor.tile_x, n.actor.tile_y);
                    // `createPassiveNpcStrategy`: a gamemode range reaches across counters.
                    let route = if range > 1 {
                        kit_world::RouteStrategy::RectLineOfSight {
                            x,
                            y,
                            width: size,
                            height: size,
                            range,
                        }
                    } else {
                        beside(x, y, size)
                    };
                    (route, n.actor.level, None)
                }),
            Reach::Player(o) => world.players.get(&o).filter(|o| o.connected()).map(|o| {
                (
                    beside(o.actor.tile_x, o.actor.tile_y, 1),
                    o.actor.level,
                    None,
                )
            }),
        }
    }

    fn interaction_context_valid(
        &mut self,
        world: &mut World,
        player: u32,
        it: &Interaction,
        tick: u64,
    ) -> bool {
        let stale = !self.location_valid(world, player, it, tick)
            || !world.content.interaction_scope_valid(player, it.scope)
            || (it.source.is_some() && it.inventory_input.is_none())
            || it
                .inventory_input
                .as_ref()
                .is_some_and(|input| !Self::inventory_input_matches(world, player, input))
            || it.source.is_some_and(|(slot, item)| {
                slot_item(world, player, i64::from(slot)) != Some(item)
            });
        !stale
    }

    fn interaction_ready(
        &mut self,
        world: &mut World,
        player: u32,
        it: &Interaction,
        event: &Json,
        tick: u64,
    ) -> bool {
        if !self.interaction_context_valid(world, player, it, tick) {
            return false;
        }
        let Some(p) = world.players.get(&player).filter(|p| p.connected()) else {
            return false;
        };
        let (x, y, level) = (p.actor.tile_x, p.actor.tile_y, p.actor.level);
        let Some((mut route, target_level, _)) =
            Self::interaction_target(world, it).filter(|t| t.1 == level)
        else {
            return false;
        };
        if let Arrive::Ground {
            item, stack, tile, ..
        } = it.arrive
        {
            let visible = world
                .ground
                .query(
                    kit_ground::Tile {
                        x: tile.0,
                        y: tile.1,
                        level: tile.2,
                    },
                    0,
                    tick as i64,
                    Some(i64::from(player)),
                    world.content.world_view(player) as i32,
                )
                .into_iter()
                .any(|s| {
                    s.id == stack
                        && i64::from(s.item_id) == item
                        && crate::services::ground_json(s) == event["target"]
                });
            if !visible {
                return false;
            }
            route = crate::interact::ground_route(world, player, tile);
        }
        crate::entities::with_view(world, player, |w| {
            route.has_arrived(x, y, 1, &w.collision, target_level)
        })
    }

    fn reach_in_view(&mut self, world: &mut World, ctx: &mut TickContext, id: u32) {
        let Some(it) = world.content.player(id).interaction.clone() else {
            return;
        };
        if !world.content.interaction_scope_valid(id, it.scope)
            || !self.location_valid(world, id, &it, ctx.tick)
        {
            world.content.player(id).interaction = None;
            if let Some(p) = world.players.get_mut(&id) {
                p.actor.clear_path();
                p.clear_interaction_target();
            }
            return;
        }
        let Some(p) = world.players.get(&id) else {
            return;
        };
        let (px, py, pl) = (p.actor.tile_x, p.actor.tile_y, p.actor.level);
        if it.queued.is_some() {
            return;
        }
        let target = Self::interaction_target(world, &it);
        let Some((route, _, face)) = target.filter(|t| t.1 == pl) else {
            world.content.player(id).interaction = None;
            let p = world.players.get_mut(&id).unwrap();
            p.actor.clear_path();
            p.clear_interaction_target();
            return;
        };
        if route.has_arrived(px, py, 1, &world.collision, pl) {
            world.content.player(id).interaction = None;
            let p = world.players.get_mut(&id).unwrap();
            p.actor.clear_path();
            if let Some(f) = face.filter(|&f| f != (px, py)) {
                let rot = crate::views::face_angle((p.actor.sub_x(), p.actor.sub_y()), f);
                p.face(rot);
            }
            self.arrive(world, ctx, id, it);
            return;
        }
        let dest = route.approx_dest();
        let moved = !matches!(it.target, Reach::Fixed { .. }) && it.routed != Some(dest);
        if world.players[&id].actor.has_path() && !moved {
            return;
        }
        let req = kit_world::PathRequest {
            from_x: px,
            from_y: py,
            plane: pl,
            to_x: dest.0,
            to_y: dest.1,
            size: 1,
        };
        let path = world.paths.find_path_steps(
            &world.collision,
            &req,
            kit_world::DEFAULT_MAX_STEPS,
            Some(route),
        );
        match path {
            Ok(s) if !s.steps.is_empty() => {
                let p = world.players.get_mut(&id).unwrap();
                let run = p.resolve_run(it.run);
                p.actor.set_path(&s.steps, run);
                if let Some(i) = world.content.player(id).interaction.as_mut() {
                    i.routed = Some(dest);
                }
            }
            // No route, or the closest reachable tile is not there.
            _ => {
                world.content.player(id).interaction = None;
                self.host(world, ctx)
                    .chat(id, "game", "I can't reach that!");
            }
        }
    }

    /// The walk is over: what the click asked for runs.
    fn arrive(&mut self, world: &mut World, ctx: &mut TickContext, player: u32, it: Interaction) {
        if it.source.is_some() && it.inventory_input.is_none() {
            return;
        }
        if let Some((slot, item)) = it.source
            && slot_item(world, player, i64::from(slot)) != Some(item)
        {
            return;
        }
        if it
            .inventory_input
            .as_ref()
            .is_some_and(|input| !self.inventory_input_allowed(world, ctx, player, input))
        {
            return;
        }
        let retained = matches!(it.target, Reach::Npc { .. }).then(|| it.clone());
        let guard = InvokeGuard::Interaction(Box::new(it.clone()));
        let source = it
            .source
            .map(|(slot, item)| json!({ "slot": slot, "itemId": item }));
        match it.arrive {
            Arrive::Invoke(binding, event) => {
                let job = self.schedule_guarded(world, ctx, player, binding, event, guard);
                if let Some(mut it) = retained {
                    let p = &world.players[&player];
                    let queued = QueuedInteraction {
                        job,
                        origin: (p.actor.tile_x, p.actor.tile_y, p.actor.level),
                    };
                    if let Some(Job::Invoke {
                        guard: InvokeGuard::Interaction(captured),
                        ..
                    }) = world.content.jobs.get_mut(&job)
                    {
                        captured.queued = Some(queued.clone());
                    }
                    it.queued = Some(queued);
                    world.content.player(player).interaction = Some(it);
                }
            }
            Arrive::Message(text) => self.host(world, ctx).chat(player, "game", &text),
            Arrive::LocSpell { spell, loc, tile } => {
                self.arrive_loc_spell(world, ctx, player, spell, loc, tile, it.named_loc)
            }
            Arrive::Ground {
                item,
                stack,
                tile,
                option,
                op,
            } => {
                let found = world
                    .ground
                    .get(stack)
                    .filter(|s| s.item_id == item as i32)
                    .map(crate::services::ground_json);
                let take = (option.as_deref())
                    .is_some_and(|o| crate::ids::has_op(&world.rules.ids.take_ops, o));
                let Some(target) = found else {
                    let text = if source.is_none() && take {
                        "Too late - it's gone!"
                    } else {
                        "There is nothing interesting there."
                    };
                    self.host(world, ctx).chat(player, "game", text);
                    return;
                };
                let reg = self.sandbox.registry();
                let (binding, fields) = match &source {
                    Some(s) => (
                        reg.find_item_on_ground(s["itemId"].as_i64().unwrap_or(-1), item, None),
                        json!({ "source": s, "target": target }),
                    ),
                    None => (
                        reg.find_ground_item_interaction(item, option.as_deref()),
                        json!({ "target": target, "option": option, "opNum": op }),
                    ),
                };
                drop(reg);
                match binding {
                    Some(b) => {
                        let event = Self::event(ctx, player, fields);
                        self.schedule_guarded(world, ctx, player, b, event, guard);
                    }
                    None if source.is_none() && take => {
                        self.take_ground(world, ctx, player, item, stack, tile)
                    }
                    None => self.host(world, ctx).chat(
                        player,
                        "game",
                        if source.is_some() {
                            "Nothing interesting happens."
                        } else {
                            "There is nothing interesting there."
                        },
                    ),
                }
            }
        }
        self.drain(world, ctx);
    }

    /// `inventory.use_on`: the item in `slot` used on `on`.
    fn use_on(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        (slot, item): (u16, i32),
        on: &Target,
    ) -> Result<(), String> {
        if slot_item(world, player, i64::from(slot)) != Some(item) {
            if matches!(on, Target::Slot { .. }) {
                self.host(world, ctx)
                    .chat(player, "game", "Nothing interesting happens.");
            }
            return Err("the used item is not in that slot".into());
        }
        let target_slot = match on {
            Target::Slot { slot, item, .. } => Some((*slot, *item)),
            _ => None,
        };
        let input = Self::capture_inventory_input(
            world,
            player,
            (i64::from(slot), i64::from(item)),
            target_slot,
            "use",
            None,
        )
        .ok_or("the selected inventory contents are not available")?;
        if !self.inventory_input_allowed(world, ctx, player, &input) {
            return Ok(());
        }
        let source = json!({ "slot": slot, "itemId": item });
        let level = world.players[&player].actor.level;
        let src = i64::from(item);
        let reg = self.sandbox.registry();
        let mut named_loc = None;
        let (binding, target, fields) = match *on {
            Target::Slot {
                slot: ts, item: ti, ..
            } => {
                drop(reg);
                if slot_item(world, player, ts) != Some(ti as i32) {
                    return Err("the target item is not in that slot".into());
                }
                let reg = self.sandbox.registry();
                let Some(b) = reg.find_item_on_item(src, ti, None) else {
                    drop(reg);
                    self.host(world, ctx)
                        .chat(player, "game", "Nothing interesting happens.");
                    return Ok(());
                };
                drop(reg);
                // Inventory to inventory needs no walk.
                let target = json!({ "slot": ts, "itemId": ti });
                let event = Self::event(ctx, player, json!({ "source": source, "target": target }));
                self.on_interrupt(world, ctx, player);
                self.schedule_guarded(world, ctx, player, b, event, InvokeGuard::Inventory(input));
                return Ok(());
            }
            Target::Loc {
                id,
                x,
                y,
                ref source_key,
            } => {
                let b = reg.find_item_on_loc(src, id, None);
                drop(reg);
                let range = self.location_approach_range(
                    world,
                    ctx,
                    "getItemOnLocApproachRange",
                    &[json!(id), json!(item)],
                )?;
                let (mut guard, route, face) = self.capture_location(
                    world,
                    ctx,
                    player,
                    id,
                    (x, y, level),
                    source_key.as_deref(),
                    None,
                )?;
                let route = Self::location_range_route(route, range);
                guard.route = route;
                named_loc = Some(guard);
                let mut target = json!({ "locId": id, "tile": { "x": x, "y": y }, "level": named_loc.as_ref().unwrap().level });
                if let Some(key) = source_key {
                    target["sourceKey"] = json!(key);
                }
                if let Some(guard) = &named_loc {
                    target["locationIdentity"] = json!(guard.identity);
                }
                let reach = Reach::Fixed { route, level, face };
                (b, reach, json!({ "source": source, "target": target }))
            }
            Target::Npc { id } => {
                let type_id = world.npcs.get(&id).ok_or("no such npc")?.spawn.type_id;
                let b = reg.find_item_on_npc(src, type_id, None);
                drop(reg);
                let generation = world.content.npcs.get(&id).map_or(0, |c| c.generation);
                let range = self.approach_range(
                    world,
                    ctx,
                    "getItemOnNpcApproachRange",
                    type_id,
                    json!(item),
                );
                let reach = Reach::Npc {
                    id,
                    generation,
                    range,
                };
                (
                    b,
                    reach,
                    json!({ "source": source, "target": { "$npc": id } }),
                )
            }
            Target::Player { id } => {
                drop(reg);
                if id == player || !world.players.contains_key(&id) {
                    return Err("no such player".into());
                }
                let reg = self.sandbox.registry();
                let b = reg.find_item_on_player(src, None);
                drop(reg);
                let fields = json!({ "source": source, "target": { "$player": id } });
                (b, Reach::Player(id), fields)
            }
            Target::Obj { id, x, y } => {
                drop(reg);
                return self.ground_op(world, ctx, player, (id, x, y), None, 0, Some((slot, item)));
            }
            Target::Item { .. } => return Err("an item is used on an inventory slot".into()),
        };
        let arrive = match binding {
            Some(b) => Arrive::Invoke(b, Self::event(ctx, player, fields)),
            None => Arrive::Message("Nothing interesting happens.".into()),
        };
        let it = Interaction {
            named_loc,
            scope: None,
            target,
            run: world.players[&player].wants_to_run(),
            source: Some((slot, item)),
            inventory_input: Some(input),
            arrive,
            routed: None,
            queued: None,
        };
        self.interact(world, ctx, player, it)
    }

    /// A ground item op (or an item used on one): walk to the stack the player sees there.
    #[allow(clippy::too_many_arguments)]
    fn ground_op(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        (item, x, y): (i64, i32, i32),
        option: Option<String>,
        op: u8,
        source: Option<(u16, i32)>,
    ) -> Result<(), String> {
        let p = &world.players[&player];
        let level = p.actor.level;
        let center = kit_ground::Tile { x, y, level };
        let wv = world.content.player(player).world_view as i32;
        let stack = world
            .ground
            .query(center, 0, ctx.tick as i64, Some(i64::from(player)), wv)
            .into_iter()
            .find(|s| i64::from(s.item_id) == item)
            .map(|s| s.id);
        let Some(stack) = stack else {
            if source.is_none()
                && (option.as_deref())
                    .is_some_and(|o| crate::ids::has_op(&world.rules.ids.take_ops, o))
            {
                self.host(world, ctx)
                    .chat(player, "game", "Too late - it's gone!");
            }
            return Err("no such ground item".into());
        };
        let route = crate::interact::ground_route(world, player, (x, y, level));
        let inventory_input = source.and_then(|(slot, item)| {
            Self::capture_inventory_input(
                world,
                player,
                (i64::from(slot), i64::from(item)),
                None,
                "use",
                None,
            )
        });
        let it = Interaction {
            named_loc: None,
            scope: None,
            target: Reach::Fixed {
                route,
                level,
                face: (x, y),
            },
            run: world.players[&player].wants_to_run(),
            source,
            inventory_input,
            arrive: Arrive::Ground {
                item,
                stack,
                tile: (x, y, level),
                option,
                op,
            },
            routed: None,
            queued: None,
        };
        self.interact(world, ctx, player, it)
    }

    /// The actions phase: matured `ActionScheduler` actions, built-in or content handlers.
    fn actions(&mut self, world: &mut World, ctx: &mut TickContext) {
        let mut sched = std::mem::take(&mut world.content.actions);
        sched.process_tick(
            ctx.tick as i64,
            &mut Performer {
                kit: self,
                world,
                ctx,
            },
        );
        world.content.actions = sched;
        self.drain(world, ctx);
    }

    /// Poison, venom and burn on a player's fighter, as status hitsplats.
    fn status_effects(world: &mut World, player: u32, tick: u64) {
        let policy = crate::combat_rules(&*world.ruleset).player_status_tick_policy(world, player);
        let Some(f) = world.combat.players.get_mut(&player) else {
            return;
        };
        let mut hp = f.hp;
        let hits = f
            .status
            .tick_with_policy(tick as i64, &mut hp, |d| d, policy);
        let actor = &world.players[&player].actor;
        let channel_hits = f.status.tick_damage_channels(
            tick as i64,
            &mut hp,
            actor.walk_direction.is_some(),
            actor.run_direction.is_some(),
            policy.defer_damage_channels,
        );
        let ids = world.rules.combat.hitsplats.ids();
        for h in hits.into_iter().flatten().chain(channel_hits) {
            let style = i64::from(ids.status(h.kind));
            let result = crate::views::damage_player(world, player, h.amount, style, None, tick);
            let Some(amount) = result["amount"].as_i64() else {
                continue;
            };
            let applied = kit_combat::StatusHit {
                amount,
                hp: result["hpCurrent"].as_i64().unwrap_or(i64::from(h.hp)) as i32,
                ..h
            };
            let policy = crate::combat_rules(&*world.ruleset)
                .player_status_hit_policy(world, player, &applied);
            if policy.interrupt_weak_tasks {
                world.content.player(player).queue.terminate_weak_tasks();
            }
            if let Some(filter) = policy.actions {
                let mut lock = world.content.player(player).lock;
                world
                    .content
                    .actions
                    .cancel_actions(player, &mut lock, |action| {
                        filter.is_interruptible(&action.kind, &action.groups)
                    });
                world.content.player(player).reconcile_lock(lock);
            }
        }
    }
}

/// The action scheduler's view of the world and the sandbox.
struct Performer<'a> {
    kit: &'a mut KitContent,
    world: &'a mut World,
    ctx: &'a mut TickContext,
}

impl ActionHost<Json> for Performer<'_> {
    fn priority(&mut self, player: u32) -> i64 {
        i64::from(player)
    }

    fn has_modal(&mut self, player: u32) -> bool {
        self.world.content.has_modal(player)
    }

    fn is_dead(&mut self, player: u32) -> bool {
        self.world.players.get(&player).is_none_or(|p| p.locked)
    }

    fn perform(
        &mut self,
        sched: &mut ActionScheduler<Json>,
        player: u32,
        action: &Action<Json>,
        tick: i64,
    ) -> Done {
        // Requests made while performing land on the live scheduler.
        std::mem::swap(sched, &mut self.world.content.actions);
        let done = self.perform_action(player, action, tick);
        std::mem::swap(sched, &mut self.world.content.actions);
        done
    }
}

impl Performer<'_> {
    fn perform_action(&mut self, player: u32, action: &Action<Json>, tick: i64) -> Done {
        if action.kind == "movement.teleport" {
            self.kit
                .host(self.world, self.ctx)
                .perform_teleport(player, &action.data);
            return Done {
                ok: true,
                ..Done::default()
            };
        }
        let Some(binding) = self
            .kit
            .sandbox
            .registry()
            .find_action_handler(&action.kind)
        else {
            self.world.content.logs.push((
                "warn".into(),
                format!("no action handler for {}", action.kind),
            ));
            return Done::default();
        };
        let event = json!({ "$event": 1, "tick": tick, "player": { "$player": player },
                            "data": action.data });
        let r = match self.kit.run(self.world, self.ctx, |sb, h, t| {
            sb.invoke(binding, &event, h, t)
        }) {
            Some(Outcome::Value(v)) => v,
            Some(Outcome::Script(s)) => {
                self.kit.sandbox.drop_script(s);
                Json::Null
            }
            None => Json::Null,
        };
        for e in r["effects"].as_array().into_iter().flatten() {
            self.effect(e);
        }
        Done {
            ok: r["ok"] == json!(true),
            cooldown_ticks: r["cooldownTicks"].as_i64(),
            groups: r["groups"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|g| g.as_str().map(str::to_string))
                .collect(),
        }
    }

    /// `EffectDispatcher.dispatchActionEffects` for the effects with an engine meaning.
    fn effect(&mut self, e: &Json) {
        let Some(player) = e["playerId"].as_u64().map(|p| p as u32) else {
            return;
        };
        let mut host = self.kit.host(self.world, self.ctx);
        let me = json!(player);
        let _ = match e["type"].as_str().unwrap_or("") {
            "message" => host.call("messages.game", &[me, e["message"].clone()]),
            "inventorySnapshot" => host.call("inventory.sync", &[me]),
            "appearanceUpdate" => host.call("player.appearance.markDirty", &[me]),
            "combatState" => host.call("combat.queueCombatState", &[me]),
            "projectile" => host.call("projectiles.launch", &[e["projectile"].clone()]),
            "forcedChat" => host.call(
                "messages.forcedChat",
                &[e["targetId"].clone(), e["text"].clone()],
            ),
            "hitsplat" if e["targetType"] == json!("player") => host.call(
                "combat.applyPlayerHitsplat",
                &[
                    e["targetId"].clone(),
                    e["style"].clone(),
                    e["damage"].clone(),
                ],
            ),
            "log" => {
                let level = e["level"].as_str().unwrap_or("info");
                host.log(level, e["message"].as_str().unwrap_or(""));
                Ok(Json::Null)
            }
            // Hitsplats on NPCs, forced movement and level-up effects come with their own
            // host calls in content.
            _ => Ok(Json::Null),
        };
    }
}

/// The queue cycle's view of the sandbox.
struct Cycle<'a> {
    kit: &'a mut KitContent,
    world: &'a mut World,
    ctx: &'a mut TickContext,
    player: u32,
}

impl QueueHost<Json> for Cycle<'_> {
    fn menu_open(&mut self) -> bool {
        self.world.content.has_modal(self.player)
    }

    fn check(&mut self, queue: &mut QueueTaskSet<Json>, predicate: u64) -> bool {
        let mut host = WorldHost {
            world: self.world,
            data: &mut self.kit.data,
            tick: self.ctx.tick,
            cycling: Some((self.player, queue)),
        };
        match self.kit.sandbox.poll(predicate as u32, &mut host, self.ctx) {
            Ok(held) => held,
            Err(e) => {
                let logs = &mut self.world.content.logs;
                logs.push(("error".into(), e.to_string()));
                false
            }
        }
    }

    fn resume(
        &mut self,
        queue: &mut QueueTaskSet<Json>,
        script: u64,
        input: Option<Json>,
    ) -> Option<Wait> {
        let input = input.unwrap_or(Json::Null);
        let mut host = WorldHost {
            world: self.world,
            data: &mut self.kit.data,
            tick: self.ctx.tick,
            cycling: Some((self.player, queue)),
        };
        let step = self
            .kit
            .sandbox
            .resume(script as u32, &input, &mut host, self.ctx);
        let wait = match step {
            Ok(Step::Yield(s)) => match s["kind"].as_str() {
                Some("wait") => s["ticks"].as_i64().map(|n| Wait::Ticks(n as i32)),
                Some("until") => s["predicate"]["$fn"].as_u64().map(Wait::Until),
                Some("prompt") => {
                    let kind = match s["prompt"].as_str() {
                        Some("name") => PromptKind::Name,
                        Some("string") => PromptKind::String,
                        _ => PromptKind::Count,
                    };
                    self.world.content.open_prompt(self.player, kind, script);
                    Some(Wait::Prompt(kind))
                }
                _ => None,
            },
            Ok(Step::Done) => None,
            Err(e) => {
                self.world
                    .content
                    .logs
                    .push(("error".into(), e.to_string()));
                None
            }
        };
        if wait.is_none() {
            // Finished or threw: the sandbox already forgot it.
            self.world.content.on_terminate.remove(&script);
        }
        wait
    }
}

/// The item id in an inventory slot, if any.
fn slot_item(world: &World, player: u32, slot: i64) -> Option<i32> {
    let s = world
        .players
        .get(&player)?
        .record
        .inventory
        .slots
        .get(usize::try_from(slot).ok()?)?;
    (s.item > 0 && s.qty > 0).then_some(s.item)
}

impl Content for KitContent {
    fn combat_attack_delay_proc(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        facts: Json,
    ) -> Option<(f64, u32, i32)> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Policy {
            chance: f64,
            rolls: u32,
            delta_ticks: i32,
        }
        let f = gamemode_hook(world, "getCombatAttackDelayProc")?;
        let p: Policy = serde_json::from_value(self.read_policy(world, ctx, f, &[facts])?).ok()?;
        (p.chance.is_finite() && (0.0..=1.0).contains(&p.chance) && p.rolls <= 32).then_some((
            p.chance,
            p.rolls,
            p.delta_ticks,
        ))
    }

    fn combat_launch_context(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        facts: Json,
    ) -> Option<Json> {
        fn detached(value: &Json) -> bool {
            match value {
                Json::Object(values) => values
                    .iter()
                    .all(|(key, value)| !key.starts_with('$') && detached(value)),
                Json::Array(values) => values.iter().all(detached),
                _ => true,
            }
        }
        let f = gamemode_hook(world, "getCombatLaunchContext")?;
        self.read_policy(world, ctx, f, &[facts]).filter(detached)
    }

    fn combat_target_run_energy_drain(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        facts: Json,
    ) -> Option<(f64, i64)> {
        #[derive(serde::Deserialize)]
        struct Policy {
            chance: f64,
            amount: i64,
        }
        let f = gamemode_hook(world, "getCombatTargetRunEnergyDrain")?;
        let p: Policy = serde_json::from_value(self.read_policy(world, ctx, f, &[facts])?).ok()?;
        (p.chance.is_finite()
            && (0.0..=1.0).contains(&p.chance)
            && (0..=i64::from(i32::MAX)).contains(&p.amount))
        .then_some((p.chance, p.amount))
    }

    fn combat_target_skill_drain(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        facts: Json,
    ) -> Option<(f64, usize, i64)> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Policy {
            chance: f64,
            skill_id: usize,
            amount: i64,
        }
        let f = gamemode_hook(world, "getCombatTargetSkillDrain")?;
        let p: Policy = serde_json::from_value(self.read_policy(world, ctx, f, &[facts])?).ok()?;
        (p.chance.is_finite()
            && (0.0..=1.0).contains(&p.chance)
            && (0..=i64::from(i32::MAX)).contains(&p.amount)
            && p.skill_id < world.rules.items.skills.initial_xp.len()
            && p.skill_id != world.rules.ids.skills.hitpoints)
            .then_some((p.chance, p.skill_id, p.amount))
    }

    fn combat_life_leech(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        facts: Json,
    ) -> Option<(f64, f64)> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Policy {
            chance: f64,
            damage_fraction: f64,
        }
        let f = gamemode_hook(world, "getCombatLifeLeech")?;
        let value: Policy =
            serde_json::from_value(self.read_policy(world, ctx, f, &[facts])?).ok()?;
        [value.chance, value.damage_fraction]
            .iter()
            .all(|v| v.is_finite() && (0.0..=1.0).contains(v))
            .then_some((value.chance, value.damage_fraction))
    }

    fn combat_accuracy_proc(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        facts: Json,
    ) -> Option<(f64, kit_combat::Proc)> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Policy {
            chance: f64,
            #[serde(default)]
            guaranteed_hit: bool,
            #[serde(default)]
            ignore_protection: bool,
            max_hit_cap: Option<i64>,
        }
        let f = gamemode_hook(world, "getCombatAccuracyProc")?;
        let value: Policy =
            serde_json::from_value(self.read_policy(world, ctx, f, &[facts])?).ok()?;
        if !value.chance.is_finite()
            || !(0.0..=1.0).contains(&value.chance)
            || value
                .max_hit_cap
                .is_some_and(|cap| !(0..=i64::from(i32::MAX)).contains(&cap))
        {
            return None;
        }
        Some((
            value.chance,
            kit_combat::Proc {
                guaranteed: value.guaranteed_hit,
                ignore_protection: value.ignore_protection,
                max_hit_cap: value.max_hit_cap,
                ..Default::default()
            },
        ))
    }

    fn combat_damage_bonus_percent(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        facts: Json,
    ) -> f64 {
        let Some(f) = gamemode_hook(world, "getCombatDamageBonusPercent") else {
            return 0.0;
        };
        self.read_policy(world, ctx, f, &[facts])
            .and_then(|v| v.as_f64())
            .filter(|v| v.is_finite() && (-100.0..=f64::from(i32::MAX)).contains(v))
            .unwrap_or(0.0)
    }

    fn adjust_combat_max_hit(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        facts: Json,
        max_hit: i64,
    ) -> i64 {
        let Some(f) = gamemode_hook(world, "getCombatMaxHitAdjustment") else {
            return max_hit;
        };
        self.read_policy(world, ctx, f, &[facts])
            .and_then(|v| v.as_i64())
            .filter(|v| (0..=i64::from(i32::MAX)).contains(v))
            .unwrap_or(0)
    }

    fn combat_damage_range(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        facts: Json,
        min: i64,
        max: i64,
    ) -> (i64, i64) {
        let Some(f) = gamemode_hook(world, "getCombatDamageRange") else {
            return (min, max);
        };
        let value = self.read_policy(world, ctx, f, &[facts]);
        if value.as_ref().is_some_and(Json::is_null) {
            return (min, max);
        }
        value
            .and_then(|value| Some((value["minHit"].as_i64()?, value["maxHit"].as_i64()?)))
            .filter(|&(min, max)| 0 <= min && min <= max && max <= i64::from(i32::MAX))
            .unwrap_or((0, 0))
    }

    fn adjust_combat_damage_roll(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        facts: Json,
        damage: &mut i64,
        max_hit: &mut i64,
    ) {
        let Some(f) = gamemode_hook(world, "getCombatDamageRollAdjustment") else {
            return;
        };
        let landed = facts["landed"].as_bool().unwrap_or(false);
        let value = self.read_policy(world, ctx, f, &[facts]);
        let pair = value
            .as_ref()
            .and_then(|v| Some((v["damage"].as_i64()?, v["maxHit"].as_i64()?)));
        if let Some((d, m)) = pair
            .filter(|&(d, m)| d >= 0 && d <= m && m <= i64::from(i32::MAX) && (landed || d == 0))
        {
            (*damage, *max_hit) = (d, m);
        } else {
            (*damage, *max_hit) = (0, 0);
            world.content.logs.push((
                "error".into(),
                "Invalid or effectful combat damage-roll policy; refusing damage".into(),
            ));
        }
    }

    fn adjust_combat_attack_roll(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        facts: Json,
        roll: i64,
    ) -> i64 {
        let Some(f) = gamemode_hook(world, "getCombatAttackRollAdjustment") else {
            return roll;
        };
        let value = self.read_policy(world, ctx, f, &[facts]);
        if let Some(value) = value
            .and_then(|v| v.as_i64())
            .filter(|v| (0..=kit_core::MAX_SAFE_INTEGER).contains(v))
        {
            value
        } else {
            world.content.logs.push((
                "error".into(),
                "Invalid or effectful combat attack-roll policy; using zero accuracy roll".into(),
            ));
            0
        }
    }

    fn adjust_combat_defence_level(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        facts: Json,
        level: i32,
    ) -> i32 {
        let Some(f) = gamemode_hook(world, "getCombatDefenceLevel") else {
            return level;
        };
        match self
            .read_policy(world, ctx, f, &[facts])
            .and_then(|v| v.as_i64())
        {
            Some(value) if (0..=i64::from(i32::MAX)).contains(&value) => value as i32,
            _ => {
                world.content.logs.push((
                    "error".into(),
                    "Invalid or effectful combat defence-level policy; retaining native level"
                        .into(),
                ));
                level
            }
        }
    }

    fn adjust_combat_hit(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        facts: Json,
        hit: &mut kit_combat::HitEvaluation,
    ) {
        let Some(f) = gamemode_hook(world, "getCombatHitAdjustment") else {
            return;
        };
        let value = self.read_policy(world, ctx, f, &[facts]);
        let pair = value
            .as_ref()
            .and_then(|v| Some((v["damage"].as_i64()?, v["maxHit"].as_i64()?)));
        if let Some((damage, max)) = pair.filter(|&(d, m)| {
            d >= 0 && d <= m && m <= i64::from(i32::MAX) && (hit.landed || d == 0)
        }) {
            (hit.damage, hit.max_hit) = (damage, max);
        } else {
            (hit.damage, hit.max_hit) = (0, 0);
            world.content.logs.push((
                "error".into(),
                "Invalid or effectful combat hit policy; refusing damage".into(),
            ));
        }
    }
    fn skill_xp_award(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        skill: usize,
        base: f64,
        source: &str,
    ) -> f64 {
        self.evaluate_xp_award(world, ctx, player, skill, base, json!({"source":source}))
    }
    fn combat_xp_award(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        skill: usize,
        base: f64,
        facts: Json,
    ) -> f64 {
        self.evaluate_xp_award(world, ctx, player, skill, base, facts)
    }

    fn minimum_combat_hitpoints(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
    ) -> i32 {
        let Some(f) = gamemode_hook(world, "getMinimumCombatHitpoints") else {
            return 0;
        };
        let value = self.read_policy(world, ctx, f, &[player_ref(player)]);
        if let Some(floor) = value
            .as_ref()
            .and_then(Json::as_i64)
            .filter(|n| (0..=i64::from(i32::MAX)).contains(n))
        {
            floor as i32
        } else {
            world.content.logs.push((
                "error".into(),
                "Invalid or effectful minimum combat hitpoints policy; refusing incoming damage"
                    .into(),
            ));
            i32::MAX
        }
    }
    fn location_data(&mut self) -> Option<&mut Data> {
        Some(&mut self.data)
    }

    fn on_before_npc_movement(&mut self, world: &mut World, ctx: &mut TickContext) {
        crate::services::prepare_companions(&mut self.host(world, ctx));
    }

    fn on_before_movement(&mut self, world: &mut World, ctx: &mut TickContext) {
        let mut stale: Vec<_> = world
            .content
            .players
            .iter()
            .filter_map(|(&id, c)| {
                let level = world.players.get(&id).map(|p| p.actor.level);
                let player_reachable = |target| {
                    world
                        .players
                        .get(&target)
                        .is_some_and(|p| p.connected() && Some(p.actor.level) == level)
                };
                let interaction = c.interaction.as_ref().is_some_and(|it| {
                    !world.content.interaction_scope_valid(id, it.scope)
                        || !match it.target {
                            Reach::Fixed {
                                level: target_level,
                                ..
                            } => Some(target_level) == level,
                            Reach::Player(target) => player_reachable(target),
                            Reach::Npc {
                                id: target,
                                generation,
                                ..
                            } => {
                                !crate::npcs::is_dying(world, target)
                                    && world.content.npcs.get(&target).map_or(0, |n| n.generation)
                                        == generation
                                    && world
                                        .npc_world
                                        .npcs
                                        .get(&target)
                                        .is_some_and(|n| Some(n.actor.level) == level)
                            }
                        }
                });
                let approach = c.approach.as_ref().is_some_and(|ap| {
                    !world.content.interaction_scope_valid(id, ap.scope)
                        || !match ap.target {
                            ApproachTarget::Player(target) => player_reachable(target),
                            ApproachTarget::Tile(_, _, target_level) => Some(target_level) == level,
                            ApproachTarget::Loc(..) => true, // exact source/bridge check below
                        }
                });
                (interaction || approach).then_some((id, interaction, approach))
            })
            .collect();
        // Scene/plane validity alone does not prove that a queued location still
        // exists. Revalidate its effective source before consuming a path step.
        let locations: Vec<_> = world
            .content
            .players
            .iter()
            .filter_map(|(&id, c)| {
                c.interaction
                    .as_ref()
                    .filter(|it| matches!(it.target, Reach::Fixed { .. }))
                    .map(|it| (id, it.clone()))
            })
            .collect();
        for (id, interaction) in locations {
            if !self.location_valid(world, id, &interaction, ctx.tick) {
                stale.push((id, true, false));
            }
        }
        let approaches: Vec<_> = world
            .content
            .players
            .iter()
            .filter_map(|(&id, c)| match &c.approach.as_ref()?.target {
                ApproachTarget::Loc(target) => Some((id, target.clone())),
                _ => None,
            })
            .collect();
        for (id, target) in approaches {
            if !self.location_target_valid(world, id, &target, ctx.tick) {
                stale.push((id, false, true));
            }
        }
        for (id, interaction, approach) in stale {
            let c = world.content.player(id);
            if interaction {
                c.interaction = None;
            }
            if approach {
                c.approach = None;
            }
            if let Some(p) = world.players.get_mut(&id) {
                p.actor.clear_path();
                p.clear_interaction_target();
            }
        }
    }

    fn on_prepare_tick(&mut self, world: &mut World, ctx: &mut TickContext) {
        crate::entities::prepare_collision(world, &mut self.data);
        self.host(world, ctx).restore_instance_collision();
    }

    fn on_player_moved(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        before: (i32, i32, i32),
        steps: &[(i32, i32, i32)],
        teleported: bool,
    ) {
        self.zone_triggers(world, ctx, player, before, steps, teleported);
    }

    fn on_npc_pre_death(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        npc: u32,
        killer: Option<u32>,
        hit: Json,
    ) -> kit_core::Lethal {
        self.npc_pre_death(world, ctx, npc, killer, hit)
    }

    fn on_npc_attack(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        npc: u32,
        target: u32,
        attack: Json,
    ) -> bool {
        self.npc_attack(world, ctx, npc, target, attack)
    }

    fn on_npc_magic_hit(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        npc: u32,
        spell: i32,
        damage: i64,
    ) {
        self.npc_magic_hit(world, ctx, player, npc, spell, damage);
    }

    fn spell_sources(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
    ) -> Option<crate::magic::Sources> {
        self.rune_sources(world, ctx, player)
    }

    fn spell_costs(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        spell: i32,
        costs: &[(i32, i64)],
        sources: &crate::magic::Sources,
    ) -> Result<Vec<(i32, i64)>, crate::magic::Refusal> {
        let Some(f) = crate::providers::member(world, crate::providers::RUNES_COSTS) else {
            return Ok(costs.to_vec());
        };
        let value = self
            .read_policy(
                world,
                ctx,
                f,
                &[crate::magic::cost_request(spell, costs, sources)],
            )
            .ok_or(crate::magic::Refusal::Runes)?;
        crate::magic::selected_costs(&value, costs)
    }

    fn pay_spell(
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
        self.pay_runes(
            world,
            ctx,
            player,
            spell,
            against_player,
            bill,
            details,
            validate,
        )
    }

    fn pay_powered(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        weapon: i32,
        validate: &mut dyn FnMut(&mut World) -> bool,
    ) -> Option<bool> {
        self.declared_payment(
            world,
            ctx,
            player,
            crate::providers::RUNES_PLAN_POWERED_PAYMENT,
            json!({"weaponId":weapon}),
            validate,
        )
    }

    fn policy_provider_call(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        provider: crate::providers::Provider,
        args: &[Json],
    ) -> Option<Json> {
        let f = crate::providers::member(world, provider)?;
        Some(self.read_policy(world, ctx, f, args).unwrap_or(Json::Null))
    }

    fn provider_call(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        provider: crate::providers::Provider,
        args: &[Json],
    ) -> Option<Json> {
        let f = crate::providers::member(world, provider)?;
        Some(self.call(world, ctx, f, args))
    }

    fn gamemode_call(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        hook: &str,
        args: &[Json],
    ) -> Option<Json> {
        let f = gamemode_hook(world, hook)?;
        Some(self.call(world, ctx, f, args))
    }

    fn digest(&mut self) -> String {
        self.sandbox.digest()
    }

    fn counters(&mut self) -> [u64; 3] {
        self.sandbox.counters()
    }

    fn continue_counters(&mut self, counters: [u64; 3]) {
        self.sandbox.continue_counters(counters);
        self.fns
            .start_at(FnId::try_from(counters[1]).unwrap_or(FnId::MAX));
    }

    fn operator_loc(
        &mut self,
        world: &mut World,
        tick: u64,
        action: &kit_protocol::wire::OperatorAction,
    ) -> Result<Json, String> {
        WorldHost {
            world,
            data: &mut self.data,
            tick,
            cycling: None,
        }
        .operator_loc(action)
    }

    fn clear_operator_locs(&mut self, world: &mut World, tick: u64) -> usize {
        WorldHost {
            world,
            data: &mut self.data,
            tick,
            cycling: None,
        }
        .clear_operator_locs()
    }

    fn on_world_reattach(&mut self, world: &mut World, ctx: &mut TickContext) {
        self.emit(world, ctx, "world:reattach", json!({}));
    }

    /// A player the new sandbox has not seen: their scripts and interfaces belonged to the
    /// old one, so they end, and content sees a login.
    fn on_reattach(&mut self, world: &mut World, ctx: &mut TickContext, player: u32) {
        world.content.end_player_session(player);
        self.drain(world, ctx);
        // An unowned script lock has no owner that can survive the discarded VM.
        // Explicit lock tokens belong to their recovering controllers.
        let state = world.content.player(player);
        if state.lock_owner.is_none() {
            state.set_lock(kit_tasks::LockState::None);
        }
        crate::minimap::begin_sync(world, player, true);
        self.emit(
            world,
            ctx,
            "player:reattach",
            json!({ "player": { "$player": player } }),
        );
        crate::minimap::finish_sync(world, player);
    }

    fn npc_attack_evaded(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        npc: u32,
        kind: kit_core::AttackType,
        distance: i32,
        weapon: i32,
    ) -> bool {
        let Some(hook) = gamemode_hook(world, "shouldNpcEvadeAttack") else {
            return false;
        };
        let kind = match kind {
            kit_core::AttackType::Melee => "melee",
            kit_core::AttackType::Ranged => "ranged",
            kit_core::AttackType::Magic => "magic",
        };
        match self.read_policy(
            world,
            ctx,
            hook,
            &[
                player_ref(player),
                crate::dispatch::npc_ref(npc),
                json!(kind),
                json!(distance),
                json!(weapon),
            ],
        ) {
            Some(Json::Bool(value)) => value,
            _ => {
                world.content.logs.push((
                    "error".into(),
                    "Invalid or effectful NPC evasion policy; evading attack".into(),
                ));
                true
            }
        }
    }

    fn player_movement_energy(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        running_steps: usize,
        weight_grams: i32,
    ) -> Option<i32> {
        let f = gamemode_hook(world, "getPlayerMovementEnergyDelta")?;
        let facts = json!({"energyUnits": world.players[&player].actor.run_energy,
            "runningSteps": running_steps, "weightGrams": weight_grams,
            "drainEnabled":world.content.player(player).drain_enabled,"tick":ctx.tick});
        let value = self.read_policy(world, ctx, f, &[player_ref(player), facts])?;
        let delta = value.as_i64()?;
        let max = i64::from(kit_world::RUN_ENERGY_MAX);
        (-max..=max).contains(&delta).then_some(delta as i32)
    }

    fn player_run_allowed(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
    ) -> bool {
        let Some(f) = gamemode_hook(world, "canPlayerRun") else {
            return true;
        };
        matches!(
            self.read_policy(world, ctx, f, &[player_ref(player)]),
            Some(Json::Bool(true))
        )
    }

    fn npc_target_allowed(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        npc: u32,
        player: u32,
        reason: crate::content::NpcTargetReason,
    ) -> bool {
        let Some(f) = gamemode_hook(world, "canNpcTargetPlayer") else {
            return true;
        };
        if !world.npcs.contains_key(&npc) || !world.players.contains_key(&player) {
            return false;
        }
        matches!(
            self.read_policy(
                world,
                ctx,
                f,
                &[
                    crate::dispatch::npc_ref(npc),
                    player_ref(player),
                    json!(reason.as_str())
                ]
            ),
            Some(Json::Bool(true))
        )
    }

    fn player_npc_attack_failure(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        npc: u32,
        kind: kit_core::AttackType,
        spell: Option<i32>,
    ) -> Option<String> {
        let f = gamemode_hook(world, "getNpcAttackFailure")?;
        let kind = match kind {
            kit_core::AttackType::Melee => "melee",
            kit_core::AttackType::Ranged => "ranged",
            kit_core::AttackType::Magic => "magic",
        };
        let mut args = vec![
            player_ref(player),
            crate::dispatch::npc_ref(npc),
            json!(kind),
        ];
        if let Some(spell) = spell {
            args.push(json!(spell));
        }
        match self.read_policy(world, ctx, f, &args) {
            Some(Json::Null) => None,
            Some(Json::String(text)) => Some(text),
            _ => Some(String::new()),
        }
    }

    fn player_attack_failure(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        attacker: u32,
        target: u32,
    ) -> Option<String> {
        let f = gamemode_hook(world, "canAttackPlayer")?;
        let args = [player_ref(attacker), player_ref(target)];
        match self.call(world, ctx, f, &args) {
            Json::String(why) => Some(why),
            Json::Bool(false) => Some(String::new()),
            _ => None,
        }
    }

    fn on_combat_attempt(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        attack: &kit_combat::Attack,
        manual: bool,
    ) {
        self.emit_combat_event(world, ctx, attack, Some(manual), None);
    }

    fn on_combat_attack(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        attack: &kit_combat::Attack,
    ) {
        self.emit_combat_event(world, ctx, attack, None, None);
    }

    fn on_combat_hit(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        hit: &kit_combat::AppliedHit,
        equipment: Json,
    ) {
        self.emit_combat_event(
            world,
            ctx,
            &hit.pending.attack,
            None,
            Some((hit, equipment)),
        );
    }

    fn npc_drop_item(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        npc_type: i64,
        item: i32,
        recipient: Option<u32>,
    ) -> Option<i32> {
        let Some(hook) = gamemode_hook(world, "transformDropItemId") else {
            return Some(item);
        };
        match self.read_policy(
            world,
            ctx,
            hook,
            &[
                json!(npc_type),
                json!(item),
                recipient.map(player_ref).unwrap_or(Json::Null),
            ],
        ) {
            Some(Json::Null) => Some(item),
            Some(value) if value.as_i64() == Some(0) => None,
            Some(value)
                if value
                    .as_i64()
                    .is_some_and(|n| (1..=i64::from(i32::MAX)).contains(&n)) =>
            {
                Some(value.as_i64().unwrap() as i32)
            }
            _ => {
                world.content.logs.push((
                    "error".into(),
                    "Invalid or effectful NPC drop item policy; refusing reward".into(),
                ));
                None
            }
        }
    }

    fn npc_drop_choices(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        npc_type: i64,
        drops: &[kit_ground::Drop],
        recipient: Option<u32>,
    ) -> Option<Vec<crate::content::NpcDropChoice>> {
        let hook = gamemode_hook(world, "planNpcDrops")?;
        let value = self.read_policy(
            world,
            ctx,
            hook,
            &[
                json!(npc_type),
                json!(
                    drops
                        .iter()
                        .map(|drop| json!({"itemId":drop.item_id,"quantity":drop.quantity}))
                        .collect::<Vec<_>>()
                ),
                recipient.map(player_ref).unwrap_or(Json::Null),
            ],
        );
        match value {
            Some(Json::Null) => None,
            Some(value) => match serde_json::from_value(value) {
                Ok(choices) => Some(choices),
                Err(_) => {
                    world.content.logs.push((
                        "error".into(),
                        "Invalid NPC drop batch plan; refusing rewards".into(),
                    ));
                    Some(Vec::new())
                }
            },
            None => {
                world.content.logs.push((
                    "error".into(),
                    "Effectful or failed NPC drop batch plan; refusing rewards".into(),
                ));
                Some(Vec::new())
            }
        }
    }

    fn npc_drop_feedback(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        npc_type: i64,
        drops: &[kit_ground::Drop],
        selected: &[kit_ground::Drop],
        recipient: Option<u32>,
    ) -> Option<String> {
        let hook = gamemode_hook(world, "getNpcDropFeedback")?;
        let stacks = |rows: &[kit_ground::Drop]| {
            json!(
                rows.iter()
                    .map(|drop| json!({"itemId":drop.item_id,"quantity":drop.quantity}))
                    .collect::<Vec<_>>()
            )
        };
        match self.read_policy(
            world,
            ctx,
            hook,
            &[
                json!(npc_type),
                stacks(drops),
                stacks(selected),
                recipient.map(player_ref).unwrap_or(Json::Null),
            ],
        ) {
            Some(Json::Null) => None,
            Some(Json::String(text))
                if !text.is_empty()
                    && text.encode_utf16().count() <= MAX_PLAN_MESSAGE_UNITS
                    && !text.contains('\0') =>
            {
                Some(text)
            }
            _ => {
                world.content.logs.push((
                    "error".into(),
                    "Invalid or effectful NPC drop feedback; refusing message".into(),
                ));
                None
            }
        }
    }

    fn on_npc_death(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        npc: u32,
        final_hit: u32,
        credited: u32,
        final_hit_type: Option<kit_core::AttackType>,
        facts: &crate::content::NpcDeathFacts,
    ) {
        let Some(meta) = world.npcs.get(&npc) else {
            return;
        };
        let Some(actor) = world.npc_world.npcs.get(&npc) else {
            return;
        };
        let kind = meta.spawn.type_id;
        let mut event = json!({
            "npc": {"$npc": npc}, "npcTypeId": kind,
            "combatLevel": world.rules.npc_types.get(&kind).map(|t|t.combat_level),
            "killerPlayerId": credited, "finalHitPlayerId": final_hit,
            "tile": {"x":actor.actor.tile_x,"y":actor.actor.tile_y,"level":actor.actor.level}
        });
        let mut seen = BTreeSet::new();
        event["players"] = json!(
            facts
                .contributions
                .iter()
                .filter_map(|entry| entry.player)
                .chain(facts.final_hit_player)
                .filter(|player| seen.insert(*player))
                .map(player_ref)
                .collect::<Vec<_>>()
        );
        event["contributions"] = json!(facts.contributions.iter().map(|entry| {
            let mut value=json!({"damage":entry.damage,"attackDamage":{"melee":entry.attack_damage[0],"ranged":entry.attack_damage[1],"magic":entry.attack_damage[2]}});
            if let Some(player)=entry.player { value["player"]=player_ref(player); }
            value
        }).collect::<Vec<_>>());
        if let Some(player) = facts.primary_damage_player {
            event["primaryDamagePlayer"] = player_ref(player);
        }
        if let Some(player) = facts.final_hit_player {
            event["finalHitPlayer"] = player_ref(player);
        }
        if let Some(kind) = facts.final_hit_attack_type.or(final_hit_type) {
            event["finalHitAttackType"] = json!(match kind {
                kit_core::AttackType::Melee => "melee",
                kit_core::AttackType::Ranged => "ranged",
                kit_core::AttackType::Magic => "magic",
            });
        }
        self.emit(world, ctx, "npc:death", event);
    }

    fn on_player_respawn(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        death: &crate::death::PlayerDeath,
    ) {
        let Some(f) = gamemode_hook(world, "onPlayerRespawn") else {
            return;
        };
        let context = crate::death::context(death);
        self.call(world, ctx, f, &[player_ref(player), context]);
        self.drain(world, ctx);
    }

    fn player_death_recovery_plan(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        death: &crate::death::PlayerDeath,
        losses: Json,
    ) -> Result<Json, String> {
        let Some(hook) = gamemode_hook(world, "getPlayerDeathRecoveryPlan") else {
            return Ok(Json::Null);
        };
        self.read_policy(
            world,
            ctx,
            hook,
            &[player_ref(player), crate::death::context(death), losses],
        )
        .ok_or_else(|| "death recovery policy refused".into())
    }

    fn on_login(&mut self, world: &mut World, ctx: &mut TickContext, player: u32) {
        world.content.player(player);
        crate::minimap::begin_sync(world, player, false);
        world.content.actions.register(player);
        self.emit(
            world,
            ctx,
            "player:login",
            json!({ "player": { "$player": player } }),
        );
        crate::minimap::finish_sync(world, player);
    }

    fn on_disconnect(&mut self, world: &mut World, ctx: &mut TickContext, player: u32) {
        self.emit(
            world,
            ctx,
            "player:disconnect",
            json!({ "playerId": player }),
        );
    }

    fn on_logout(&mut self, world: &mut World, ctx: &mut TickContext, player: u32) {
        let name = world
            .players
            .get(&player)
            .map(|p| p.name.clone())
            .unwrap_or_default();
        self.emit(
            world,
            ctx,
            "player:logout",
            json!({ "playerId": player, "username": name }),
        );
        world.content.end_player_session(player);
        if let Some(npc) = world.content.player(player).companion {
            self.host(world, ctx).remove_npc(npc);
        }
        self.drain(world, ctx);
        world.content.remove_player(player);
    }

    fn on_interrupt(&mut self, world: &mut World, ctx: &mut TickContext, player: u32) {
        let c = &mut world.content;
        let p = c.players.entry(player).or_default();
        p.queue.terminate_weak_tasks();
        p.approach = None;
        p.interaction = None;
        p.loc_spell = None;
        p.last_input = ctx.tick;
        let mut lock = p.lock;
        c.actions.cancel_interruptible_actions(player, &mut lock);
        c.player(player).reconcile_lock(lock);
        // `closeInterruptibleInterfaces`: walks, new clicks and teleports close modals.
        if world.players.contains_key(&player) {
            let _ = self
                .host(world, ctx)
                .call("dialog.closeInterruptible", &[json!(player)]);
        }
        self.drain(world, ctx);
    }

    fn on_walk(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        (x, y): (i32, i32),
    ) -> bool {
        let Some(f) = gamemode_hook(world, "onWalk") else {
            return false;
        };
        let used = self.call(
            world,
            ctx,
            f,
            &[json!({ "$player": player }), json!(x), json!(y)],
        );
        self.drain(world, ctx);
        used == json!(true)
    }

    fn close_interruptible(&mut self, world: &mut World, ctx: &mut TickContext, player: u32) {
        let _ = self
            .host(world, ctx)
            .call("dialog.closeInterruptible", &[json!(player)]);
        self.drain(world, ctx);
    }

    fn on_message(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        intent: &Intent,
    ) -> Result<(), String> {
        world.content.player(player).last_input = ctx.tick;
        let reg = self.sandbox.registry();
        match intent {
            Intent::Op {
                target:
                    Target::Loc {
                        id,
                        x,
                        y,
                        source_key,
                    },
                op,
                run,
            } => {
                drop(reg);
                let mut actions = self.data.loc(*id)["actions"].clone();
                if actions
                    .as_array()
                    .is_some_and(|a| a.iter().all(Json::is_null))
                {
                    // A multiloc's ops are its current transform's.
                    let args = [json!(player), json!(id)];
                    let t = self.host(world, ctx).call("locs.resolveTransformId", &args);
                    if let Some(t) = t.ok().and_then(|t| t.as_i64()).filter(|t| t != id) {
                        actions = self.data.loc(t)["actions"].clone();
                    }
                }
                let action = actions
                    .get(usize::from(op.max(&1) - 1))
                    .and_then(Json::as_str)
                    .map(str::to_string);
                let reg = self.sandbox.registry();
                let binding = reg.find_loc_interaction(*id, action.as_deref());
                drop(reg);
                let Some(binding) = binding else {
                    return Err(format!("no handler for loc {id} op {op}"));
                };
                let range = self.location_approach_range(
                    world,
                    ctx,
                    "getLocInteractionApproachRange",
                    &[json!(id), json!(action.as_deref().unwrap_or(""))],
                )?;
                let level = world.players[&player].actor.level;
                let (mut guard, route, face) = self.capture_location(
                    world,
                    ctx,
                    player,
                    *id,
                    (*x, *y, level),
                    source_key.as_deref(),
                    action.as_deref(),
                )?;
                let route = Self::location_range_route(route, range);
                guard.route = route;
                let named_loc = Some(guard);
                let mut fields = json!({ "locId": id, "tile": { "x": x, "y": y }, "level": named_loc.as_ref().unwrap().level, "action": action });
                if let Some(key) = source_key {
                    fields["sourceKey"] = json!(key);
                }
                if let Some(guard) = &named_loc {
                    fields["locationIdentity"] = json!(guard.identity);
                }
                let event = Self::event(ctx, player, fields);
                let p = &world.players[&player];
                let it = Interaction {
                    named_loc,
                    scope: None,
                    target: Reach::Fixed { route, level, face },
                    run: p.resolve_run(run.unwrap_or_else(|| p.wants_to_run())),
                    source: None,
                    inventory_input: None,
                    arrive: Arrive::Invoke(binding, event),
                    routed: None,
                    queued: None,
                };
                self.interact(world, ctx, player, it)
            }
            Intent::Op {
                target: Target::Npc { id: npc_id },
                op,
                run,
            } => {
                let Some(meta) = world.npcs.get(npc_id) else {
                    return Err(format!("no npc {npc_id}"));
                };
                let type_id = meta.spawn.type_id;
                drop(reg);
                // `resolveNpcOption`: the gamemode's type for this player, then its transforms.
                let shown = match gamemode_hook(world, "getNpcTypeForPlayer") {
                    Some(f) => {
                        let args = [json!({ "$player": player }), json!({ "$npc": npc_id })];
                        self.call(world, ctx, f, &args).as_i64().unwrap_or(type_id)
                    }
                    None => type_id,
                };
                // An unlabeled op is refused, so an option-less binding is never clicked (as
                // in the TS server; content binds "" next to "talk-to" for direct lookups).
                let Some(option) = world.npc_option(player, shown, *op) else {
                    return Err(format!("npc {type_id} has no op {op}"));
                };
                let reg = self.sandbox.registry();
                let Some(binding) = reg
                    .find_npc_interaction_direct(type_id, Some(&option))
                    .or_else(|| reg.find_npc_action(Some(&option)))
                else {
                    return Err(format!("no handler for npc {type_id} op {op}"));
                };
                drop(reg);
                let range = self.approach_range(
                    world,
                    ctx,
                    "getNpcInteractionApproachRange",
                    type_id,
                    json!(option),
                );
                let event = Self::event(
                    ctx,
                    player,
                    json!({ "npc": { "$npc": npc_id }, "option": option }),
                );
                let generation = world.content.npcs.get(npc_id).map_or(0, |c| c.generation);
                let p = &world.players[&player];
                let it = Interaction {
                    named_loc: None,
                    scope: None,
                    target: Reach::Npc {
                        id: *npc_id,
                        generation,
                        range,
                    },
                    run: p.resolve_run(run.unwrap_or_else(|| p.wants_to_run())),
                    source: None,
                    inventory_input: None,
                    arrive: Arrive::Invoke(binding, event),
                    routed: None,
                    queued: None,
                };
                self.interact(world, ctx, player, it)
            }
            Intent::Op {
                target: Target::Obj { id, x, y },
                op,
                ..
            } => {
                drop(reg);
                let ops = self.data.obj(*id)["ops"].clone();
                let label = ops
                    .get(usize::from(op.max(&1) - 1))
                    .and_then(Json::as_str)
                    .map(|s| s.trim().to_lowercase());
                // OSRS default: op 3 is "Take" when the item names no op there.
                let option = label
                    .filter(|s| !s.is_empty())
                    .or_else(|| (*op == 3).then(|| "take".to_string()));
                if option.is_none() {
                    return Err(format!("item {id} has no ground op {op}"));
                }
                self.ground_op(world, ctx, player, (*id, *x, *y), option, *op, None)
            }
            Intent::Op {
                target: Target::Player { .. },
                ..
            } => Err("player ops are handled by the engine".into()),
            Intent::Op {
                target: Target::Item { .. },
                ..
            } => Err("an inventory op names a slot target".into()),
            Intent::Op {
                target: Target::Slot { slot, item, .. },
                op,
                ..
            } => {
                // An inventory item op: the label is the item's inventory op `op`.
                drop(reg);
                if slot_item(world, player, *slot).map(i64::from) != Some(*item) {
                    return Err("the item is not in that slot".into());
                }
                let iops = self.data.obj(*item)["iops"].clone();
                let option = iops
                    .get(usize::from(op.max(&1) - 1))
                    .and_then(Json::as_str)
                    .map(str::to_string);
                let input = Self::capture_inventory_input(
                    world,
                    player,
                    (*slot, *item),
                    None,
                    "option",
                    option.as_deref(),
                )
                .ok_or("the selected inventory contents are not available")?;
                if !self.inventory_input_allowed(world, ctx, player, &input) {
                    return Ok(());
                }
                let reg = self.sandbox.registry();
                let binding = reg.find_item_action(*item, option.as_deref());
                drop(reg);
                let Some(binding) = binding else {
                    if let Some(r) =
                        self.wield(world, ctx, player, (*slot, *item), option.as_deref())
                    {
                        return r;
                    }
                    return Err(format!("no handler for item {item} op {op}"));
                };
                let it = json!({ "slot": slot, "itemId": item });
                let event = Self::event(
                    ctx,
                    player,
                    json!({ "source": it, "target": it, "option": option }),
                );
                self.schedule_guarded(
                    world,
                    ctx,
                    player,
                    binding,
                    event,
                    InvokeGuard::Inventory(input),
                );
                Ok(())
            }
            Intent::Use { slot, item, on } => {
                drop(reg);
                self.use_on(world, ctx, player, (*slot, *item), on)
            }
            Intent::Cast { spell, on } => {
                drop(reg);
                self.cast(world, ctx, player, *spell, on)
            }
            Intent::UiText { widget, text } => {
                drop(reg);
                if text.chars().count() > UI_TEXT_MAX_CHARS || text.chars().any(char::is_control) {
                    return Err("bad input text".into());
                }
                let root = (world.rules.ids.gameframe.roots.iter()).any(|r| r.1 == widget >> 16);
                if !world.content.accepts_ui(player, *widget, None, 1, root) {
                    return Err(format!("widget {widget} takes no input"));
                }
                let bindings = (self.sandbox.registry()).find_widget_action(*widget, Some(1), None);
                let fields = json!({
                    "widgetId": widget, "groupId": widget >> 16, "childId": widget & 0xffff,
                    "opId": 1, "buttonNum": 1, "text": text,
                });
                let event = Self::event(ctx, player, fields);
                for &b in &bindings {
                    self.schedule(world, ctx, player, b, event.clone());
                }
                if bindings.is_empty() {
                    return Err(format!("no handler for widget {widget} input"));
                }
                Ok(())
            }
            Intent::Ui {
                widget,
                op,
                sub_op,
                slot,
                item,
            } => {
                drop(reg);
                let root = (world.rules.ids.gameframe.roots.iter()).any(|r| r.1 == widget >> 16);
                if !world
                    .content
                    .accepts_ui(player, *widget, *slot, i64::from(*op), root)
                {
                    return Err(format!("widget {widget} does not take op {op}"));
                }
                let op = i64::from(*op);
                let bindings = self
                    .sandbox
                    .registry()
                    .find_widget_action(*widget, Some(op), None);
                let direct =
                    self.sandbox
                        .registry()
                        .find_widget_action_direct(*widget, Some(op), None);
                let mut fields = json!({
                    "widgetId": widget, "groupId": widget >> 16, "childId": widget & 0xffff,
                    "opId": op, "buttonNum": op,
                });
                for (k, v) in [
                    ("subOpId", json!(sub_op)),
                    ("slot", json!(slot)),
                    ("itemId", json!(item)),
                ] {
                    if !v.is_null() {
                        fields[k] = v;
                    }
                }
                let event = Self::event(ctx, player, fields);
                // A declared widget handler owns its menu. Otherwise, a real
                // inventory component may route a cache-authored item submenu.
                let component = crate::ids::Component(widget >> 16, widget & 0xffff);
                if direct.is_empty()
                    && world
                        .rules
                        .ids
                        .components
                        .inventory_containers
                        .contains(&component)
                    && let (Some(sub), Some(slot), Some(item)) = (sub_op, slot, item)
                {
                    if !(1..=5).contains(&op) || !(1..=20).contains(sub) {
                        return Err("invalid inventory submenu operation".into());
                    }
                    let slot = u16::try_from(*slot)
                        .map(i64::from)
                        .map_err(|_| "invalid inventory slot")?;
                    if slot_item(world, player, slot).map(i64::from) != Some(*item) {
                        return Err("the item is not in that slot".into());
                    }
                    let obj = self.data.obj(*item);
                    let option = obj["subops"][(op - 1) as usize][usize::from(*sub - 1)]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .ok_or("missing inventory submenu operation")?
                        .to_owned();
                    if obj["iops"][(op - 1) as usize]
                        .as_str()
                        .is_none_or(|s| s.is_empty())
                    {
                        return Err("missing inventory parent operation".into());
                    }
                    let input = Self::capture_inventory_input(
                        world,
                        player,
                        (slot, *item),
                        None,
                        "option",
                        Some(&option),
                    )
                    .ok_or("the selected inventory contents are not available")?;
                    if !self.inventory_input_allowed(world, ctx, player, &input) {
                        return Ok(());
                    }
                    let binding = self
                        .sandbox
                        .registry()
                        .find_item_action(*item, Some(&option))
                        .ok_or("no handler for inventory submenu operation")?;
                    for &observer in &bindings {
                        self.schedule(world, ctx, player, observer, event.clone());
                    }
                    let selected = json!({"slot":slot,"itemId":item});
                    let event = Self::event(
                        ctx,
                        player,
                        json!({"source":selected,"target":selected,"option":option,"opId":op,"subOpId":sub}),
                    );
                    self.schedule_guarded(
                        world,
                        ctx,
                        player,
                        binding,
                        event,
                        InvokeGuard::Inventory(input),
                    );
                    return Ok(());
                }
                for &b in &bindings {
                    self.schedule(world, ctx, player, b, event.clone());
                }
                if bindings.is_empty() {
                    return Err(format!("no handler for widget {widget} op {op}"));
                }
                Ok(())
            }
            Intent::Resume { prompt, value } => {
                drop(reg);
                let prompt = (*prompt != 0).then_some(*prompt);
                let (kind, value) = match value {
                    ResumeValue::Pause { widget, child } => {
                        let handled = match world.content.resume(player, *widget, *child) {
                            Resumed::Handled => true,
                            Resumed::Rejected => false,
                            Resumed::Undeclared => gamemode_hook(world, "onResumePauseButton")
                                .is_some_and(|f| {
                                    let args =
                                        [json!({ "$player": player }), json!(widget), json!(child)];
                                    self.call(world, ctx, f, &args) == json!(true)
                                }),
                        };
                        self.drain(world, ctx);
                        return handled
                            .then_some(())
                            .ok_or_else(|| format!("nothing resumes {widget}:{child}"));
                    }
                    ResumeValue::Count(n) => (PromptKind::Count, json!(n)),
                    ResumeValue::Name(s) => (PromptKind::Name, json!(s)),
                    ResumeValue::Text(s) => (PromptKind::String, json!(s)),
                };
                let c = &mut world.content;
                let Some(script) = c.take_prompt(player, prompt, kind) else {
                    // The cache's friends chat Join opens a client-side name dialog
                    // (`resume_namedialog` with no prompt joins, as the TS server).
                    if let (PromptKind::Name, Some(name)) = (kind, value.as_str()) {
                        let join = kit_protocol::wire::FriendsChatAction::Join;
                        return crate::social::friends_action(
                            world,
                            ctx.tick,
                            player,
                            join,
                            Some(name),
                        );
                    }
                    return Err("no prompt is open".into());
                };
                c.player(player)
                    .queue
                    .submit_return_value_to(script, kind, value)
                    .then_some(())
                    .ok_or_else(|| "the prompt is gone".into())
            }
            Intent::Appearance {
                gender,
                kits,
                colors,
            } => {
                drop(reg);
                let Some(f) = gamemode_hook(world, "onAppearanceSet") else {
                    return Err("the gamemode takes no appearance".into());
                };
                let design = json!({ "gender": gender, "kits": kits, "colors": colors });
                let accepted = self.call(world, ctx, f, &[json!({ "$player": player }), design]);
                if accepted == json!(true)
                    && let Some(p) = world.players.get_mut(&player)
                {
                    let fill = |v: &[i64], n: u16, d: i64| {
                        (0..n as usize)
                            .map(|i| v.get(i).copied().unwrap_or(d))
                            .collect()
                    };
                    let schema = world.rules.appearance_schema.clone().unwrap_or_default();
                    p.appearance.gender = if *gender < schema.genders {
                        i64::from(*gender)
                    } else {
                        0
                    };
                    p.appearance.kits = Some(fill(kits, schema.kits, -1));
                    p.appearance.colors = Some(fill(colors, schema.colors, 0));
                    p.appearance_changed = true;
                }
                self.drain(world, ctx);
                Ok(())
            }
            Intent::Close => {
                drop(reg);
                let c = &mut world.content;
                let closed: Vec<i64> = c
                    .player(player)
                    .widgets
                    .iter()
                    .filter(|e| e.modal || e.scope.as_deref() == Some("chatbox_modal"))
                    .map(|e| e.group)
                    .collect();
                c.close_modal(player, false);
                c.close_dialog(player, None, None);
                for g in closed {
                    if let Some(&f) = c.widget_close.get(&g) {
                        c.defer(f, vec![json!({ "$player": player })]);
                    }
                }
                self.drain(world, ctx);
                Ok(())
            }
            Intent::Pref { varp, value } => {
                drop(reg);
                let Some(&mask) = self.prefs.get(varp) else {
                    return Err(format!("varp {varp} is not client-owned"));
                };
                let rules = &world.rules.items;
                let p = world.players.get_mut(&player).ok_or("no player")?;
                let previous = p.record.vars.varp(*varp);
                let next = mask.map_or(*value, |m| (previous & !m) | (value & m));
                if next == previous {
                    return Ok(());
                }
                p.record.vars.set_varp(rules, *varp, next);
                if let Some(f) = gamemode_hook(world, "onPreference") {
                    let args = [
                        json!({ "$player": player }),
                        json!(varp),
                        json!(next),
                        json!(previous),
                    ];
                    self.call(world, ctx, f, &args);
                }
                self.drain(world, ctx);
                Ok(())
            }
            Intent::Drag {
                widget,
                from_slot,
                to_widget,
                to_slot,
            } => {
                drop(reg);
                let from = (*widget, i64::from(*from_slot));
                self.drag(world, ctx, player, from, (*to_widget, i64::from(*to_slot)))
            }
            Intent::Custom { name, fields } => {
                drop(reg);
                self.custom(world, ctx, player, name, fields)
            }
            Intent::Move { .. }
            | Intent::Logout
            | Intent::Chat { .. }
            | Intent::FriendsChat { .. }
            | Intent::Face { .. }
            | Intent::Teleport { .. }
            | Intent::Trade { .. }
            | Intent::Friend { .. }
            | Intent::Ignore { .. }
            | Intent::PrivateMessage { .. }
            | Intent::ChatFilter { .. }
            | Intent::PhraseChat { .. }
            | Intent::Operator { .. } => Err("handled by the engine".into()),
        }
    }

    fn on_public_chat(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        text: &str,
    ) -> Result<(Option<String>, i64), String> {
        let me = json!({ "$player": player });
        let mut rewritten = None;
        if let Some(f) = gamemode_hook(world, "onPublicChat") {
            let verdict = self.call(world, ctx, f, &[me.clone(), json!(text)]);
            self.drain(world, ctx);
            // A string refuses; `{ refuse, text }` refuses or rewrites.
            if let Some(why) = verdict.as_str().or(verdict["refuse"].as_str()) {
                return Err(why.to_string());
            }
            rewritten = verdict["text"].as_str().map(str::to_string);
        }
        let fallback = crate::content::default_player_type(world, player);
        let Some(f) = gamemode_hook(world, "getPlayerTypes") else {
            return Ok((rewritten, fallback));
        };
        let admin = crate::content::is_admin(world, player);
        let types = self.call(world, ctx, f, &[me, json!(admin)]);
        let player_type = (types
            .as_array()
            .and_then(|t| t.last())
            .and_then(Json::as_i64))
        .unwrap_or(fallback);
        Ok((rewritten, player_type))
    }

    fn resolve_chat_phrase(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        phrase: u32,
        args: &[i32],
    ) -> Option<String> {
        let f = gamemode_hook(world, "resolveChatPhrase")?;
        let me = json!({ "$player": player });
        let text = self.call(world, ctx, f, &[me, json!(phrase), json!(args)]);
        self.drain(world, ctx);
        text.as_str().map(str::to_string)
    }

    fn command_rank(&mut self, command: &str) -> Option<crate::social::Rank> {
        let reg = self.sandbox.registry();
        let binding = reg.find_command(command)?;
        // Undeclared or unknown ranks are developer-only, as `getChatCommandPermission`.
        let rank = reg
            .command_rank(binding)
            .and_then(crate::social::Rank::parse);
        Some(rank.unwrap_or(crate::social::Rank::Developer))
    }

    fn on_command(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        command: &str,
        args: &[String],
    ) -> Result<(), String> {
        let Some(binding) = self.sandbox.registry().find_command(command) else {
            return Err(format!("no command ::{command}"));
        };
        let event = Self::event(ctx, player, json!({ "command": command, "args": args }));
        // The handler runs now; a returned string is the reply.
        match self.run(world, ctx, |sb, h, t| sb.invoke(binding, &event, h, t)) {
            Some(Outcome::Value(Json::String(reply))) if !reply.trim().is_empty() => {
                self.host(world, ctx).chat(player, "game", reply.trim());
            }
            Some(Outcome::Script(s)) => world
                .content
                .player(player)
                .queue
                .queue(TaskPriority::Standard, u64::from(s)),
            _ => {}
        }
        self.drain(world, ctx);
        Ok(())
    }

    fn on_player_queue(&mut self, world: &mut World, ctx: &mut TickContext, player: u32) {
        let mut queue = std::mem::take(&mut world.content.player(player).queue);
        queue.cycle(&mut Cycle {
            kit: self,
            world,
            ctx,
            player,
        });
        world.content.player(player).queue = queue;
        let timers = &mut world.content.player(player).timers;
        timers.retain(|_, t| {
            *t -= 1;
            *t > 0
        });
        self.drain(world, ctx);
    }

    fn on_tick(&mut self, world: &mut World, ctx: &mut TickContext) {
        if ctx.tick.is_multiple_of(self.sweep_ticks.max(1)) {
            self.sweep_fns(world);
        }
        crate::services::upkeep(&mut self.host(world, ctx));
        self.approaches(world, ctx);
        self.interactions(world, ctx);
        let ticks = self.sandbox.registry().tick_handlers();
        for binding in ticks {
            let c = &mut world.content;
            let job = c.job(Job::Invoke {
                player: None,
                binding,
                event: json!({ "$event": 1, "tick": ctx.tick }),
                guard: InvokeGuard::Unrestricted,
            });
            c.scheduler.schedule_at(ctx.tick as i64, job, None, None);
        }
        self.process(world, ctx);
        self.actions(world, ctx);
        crate::dispatch::expire_trackers(world, ctx.tick);
        self.drain(world, ctx);
    }

    fn on_player_tick(&mut self, world: &mut World, ctx: &mut TickContext, player: u32) {
        Self::status_effects(world, player, ctx.tick);
        crate::services::place_forced(world, player, ctx.tick);
        self.loc_spell_step(world, ctx, player);
        if let Some(f) = gamemode_hook(world, "onPlayerTick")
            && world.content.player(player).tick_awake
        {
            let r = self.call(world, ctx, f, &[json!({ "$player": player })]);
            if r == Json::Bool(false) {
                world.content.player(player).tick_awake = false;
            }
            self.drain(world, ctx);
        }
    }

    fn on_scheduled(&mut self, world: &mut World, ctx: &mut TickContext) {
        self.process(world, ctx);
    }
}

/// The state model's view of a cache obj: stacking, notes and the worn slot.
fn item_def(slots: &crate::ids::SlotIds, obj: &kit_cache::ObjType) -> kit_items::ItemDef {
    let wear_slot = |p| slots.for_wearpos(p);
    let equip_slot = wear_slot(obj.wear_pos[0]);
    let mut blocks = Vec::new();
    if equip_slot.is_some() {
        for s in [wear_slot(obj.wear_pos[1]), wear_slot(obj.wear_pos[2])]
            .into_iter()
            .flatten()
        {
            if Some(s) != equip_slot && !blocks.contains(&s) {
                blocks.push(s);
            }
        }
    }
    kit_items::ItemDef {
        stackable: obj.stackable,
        bank_state_stackable: false,
        noted: obj.cert_template.is_some(),
        note_link: obj.cert_link.map_or(-1, i32::from),
        equip_slot,
        blocks,
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Preference {
    varp: u32,
    mask: Option<i64>,
}

/// `preferences.json`: `[{ varp, mask? }]`; absent means the client owns no setting.
fn preferences(data: &Data) -> Result<BTreeMap<u32, Option<i64>>, Error> {
    let list: Vec<Preference> = data.file("preferences.json")?;
    Ok(list.into_iter().map(|p| (p.varp, p.mask)).collect())
}
