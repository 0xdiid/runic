//! The registry behind the kit's `IScriptRegistry` surface (packages/kit/src/registry.ts).
//! Values are binding ids; the handler functions live inside the sandbox behind fn handles.

use std::collections::BTreeMap;

use serde_json::Value as Json;

pub type BindingId = u32;
/// A content function handle (`{ "$fn": id }` on the wire).
pub type FnId = u32;

/// `ANY_ITEM_ID`, `ANY_LOC_ID` and `ANY_NPC_ID` on the content side.
pub const ANY_ID: i64 = -1;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Kind {
    Npc,
    Loc,
    LocAction,
    NpcAction,
    NpcPreDeath,
    NpcMagicHit,
    NpcAttack,
    ItemOnItem,
    ItemOnLoc,
    ItemOnNpc,
    ItemOnPlayer,
    GroundItem,
    ItemOnGround,
    ItemAction,
    Equipment,
    EquipmentOption,
    Widget,
    Button,
    Region,
    Zone,
    ZoneEnter,
    ZoneExit,
    ZoneStep,
    Tick,
    Command,
    Intent,
    Action,
    Drag,
}

impl Kind {
    /// Kinds where a new registration replaces the old instead of stacking.
    fn overwrites(self) -> bool {
        matches!(
            self,
            Kind::Button | Kind::Command | Kind::Intent | Kind::Action | Kind::Drag
        )
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ZoneDefinition {
    pub id: String,
    pub min_x: i64,
    pub max_x: i64,
    pub min_y: i64,
    pub max_y: i64,
    pub levels: Option<Vec<i64>>,
    pub world_view_ids: Option<Vec<i64>>,
    pub track_traversal: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ZoneEventType {
    Enter,
    Exit,
    Step,
}

#[derive(Debug, Default)]
pub struct Registry {
    next_id: BindingId,
    /// Per key, ids in registration order; the last one wins for stacked kinds.
    stacks: BTreeMap<(Kind, String), Vec<BindingId>>,
    /// Every key each binding holds, for unregister.
    keys: BTreeMap<BindingId, Vec<(Kind, String)>>,
    zones: BTreeMap<BindingId, ZoneDefinition>,
    handlers: BTreeMap<BindingId, FnId>,
    /// A zone registration's enter/exit/step bindings, removed with it.
    children: BTreeMap<BindingId, Vec<BindingId>>,
    /// Bumps whenever a zone definition is added or removed.
    zone_generation: u64,
    /// The rank a command binding declared (`registerCommand(name, handler, rank)`).
    command_ranks: BTreeMap<BindingId, String>,
}

fn norm(option: Option<&str>) -> String {
    option.map(|o| o.trim().to_lowercase()).unwrap_or_default()
}

fn id_key(id: i64, option: Option<&str>) -> String {
    format!("{id}#{}", norm(option))
}

fn item_key(source: i64, target: Option<i64>, option: Option<&str>) -> String {
    let target = target.map(|t| t.to_string()).unwrap_or_default();
    format!("{source}#{target}#{}", norm(option))
}

fn button_hash(interface: i64, component: i64) -> i64 {
    // JS `(interfaceId << 16) | (component & 0xffff)` on int32.
    (((interface as i32) << 16) | ((component as i32) & 0xffff)) as i64
}

fn widget_key(widget: Option<i64>, op: Option<i64>, option: Option<&str>) -> String {
    let w = widget.map_or("*".into(), |w| w.to_string());
    let o = op.map_or("*".into(), |o| o.to_string());
    format!("{w}#{o}#{}", norm(option))
}

/// Reads binding arguments sent from JS as a JSON array.
struct Args<'a>(&'a [Json]);

impl Args<'_> {
    fn int(&self, i: usize) -> Result<i64, String> {
        self.opt_int(i)?
            .ok_or_else(|| format!("argument {i} must be an integer"))
    }
    fn opt_int(&self, i: usize) -> Result<Option<i64>, String> {
        match self.0.get(i) {
            None | Some(Json::Null) => Ok(None),
            Some(v) => v
                .as_i64()
                .or_else(|| {
                    v.as_f64()
                        .filter(|f| f.is_finite())
                        .map(|f| f.trunc() as i64)
                })
                .map(Some)
                .ok_or_else(|| format!("argument {i} must be an integer")),
        }
    }
    fn opt_str(&self, i: usize) -> Result<Option<&str>, String> {
        match self.0.get(i) {
            None | Some(Json::Null) => Ok(None),
            Some(Json::String(s)) => Ok(Some(s)),
            _ => Err(format!("argument {i} must be a string")),
        }
    }
    fn str(&self, i: usize) -> Result<&str, String> {
        self.opt_str(i)?
            .ok_or_else(|| format!("argument {i} must be a string"))
    }
}

fn zone_definition(def: &Json) -> Result<ZoneDefinition, String> {
    let id = def
        .get("id")
        .and_then(Json::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if id.is_empty() {
        return Err("Zone definitions require a non-empty id.".into());
    }
    let num = |k: &str| {
        def.get(k)
            .and_then(Json::as_f64)
            .map(|f| f.trunc() as i64)
            .ok_or_else(|| format!("zone {k} must be a number"))
    };
    let list = |k: &str| {
        def.get(k).and_then(Json::as_array).map(|values| {
            let mut out: Vec<i64> = Vec::new();
            for v in values
                .iter()
                .filter_map(Json::as_f64)
                .filter(|f| f.is_finite())
            {
                let v = v.trunc() as i64;
                if !out.contains(&v) {
                    out.push(v);
                }
            }
            out
        })
    };
    let (x1, x2, y1, y2) = (num("minX")?, num("maxX")?, num("minY")?, num("maxY")?);
    Ok(ZoneDefinition {
        id,
        min_x: x1.min(x2),
        max_x: x1.max(x2),
        min_y: y1.min(y2),
        max_y: y1.max(y2),
        levels: list("levels"),
        world_view_ids: list("worldViewIds"),
        track_traversal: def.get("trackTraversal") == Some(&Json::Bool(true)),
    })
}

fn fn_handle(v: &Json) -> Option<FnId> {
    v.get("$fn")
        .and_then(Json::as_u64)
        .and_then(|n| FnId::try_from(n).ok())
}

impl Registry {
    /// `register(kind, ...args)` from the kit: `kind` is a `Registry` method name
    /// (REGISTER_KINDS in packages/kit/src/registry.ts), args its arguments with the handler as
    /// a fn handle. Returns the registration id `unregister` takes.
    pub(crate) fn register(&mut self, kind: &str, args: &[Json]) -> Result<BindingId, String> {
        let field = |k: &str| args.first().and_then(|o| o.get(k)).cloned();
        let short = match kind {
            "registerNpcInteraction" | "registerNpcScript" => "npc",
            "registerNpcAction" => "npcAction",
            "registerLocInteraction" | "registerLocScript" => "loc",
            "registerLocAction" => "locAction",
            "registerItemOnItem" => "itemOnItem",
            "registerItemOnLoc" => "itemOnLoc",
            "registerItemOnNpc" => "itemOnNpc",
            "registerItemOnPlayer" => "itemOnPlayer",
            "registerGroundItemInteraction" => "groundItem",
            "registerItemOnGround" => "itemOnGround",
            "registerItemAction" => "itemAction",
            "registerEquipmentAction" => "equipment",
            "registerEquipmentOption" => "equipmentOption",
            "registerWidgetAction" => "widget",
            "onButton" => "button",
            "registerNpcPreDeath" => "npcPreDeath",
            "registerNpcMagicHit" => "npcMagicHit",
            "registerNpcAttack" => "npcAttack",
            "registerRegionHandler" => "region",
            "registerTickHandler" => "tick",
            "registerCommand" => "command",
            "registerCustomIntent" => "intent",
            "registerDragHandler" => "drag",
            "registerActionHandler" => "action",
            "registerZone" => return self.register_zone(args),
            _ => return Err(format!("unknown registration kind {kind}")),
        };
        // Object-argument forms; every other kind is its keys with the handler spliced in.
        let object_keys: Option<&[&str]> = match kind {
            "registerNpcScript" => Some(&["npcId", "option"]),
            "registerLocScript" => Some(&["locId", "action"]),
            "registerWidgetAction" => Some(&["widgetId", "opId", "option"]),
            _ => None,
        };
        let (keys, handler) = match object_keys {
            Some(names) => (
                names
                    .iter()
                    .map(|k| field(k).unwrap_or(Json::Null))
                    .collect(),
                field("handler").as_ref().and_then(fn_handle),
            ),
            None => {
                let at = args.iter().position(|a| fn_handle(a).is_some());
                let keys = args
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| Some(*i) != at)
                    .map(|(_, a)| a.clone())
                    .collect::<Vec<_>>();
                (keys, at.and_then(|i| fn_handle(&args[i])))
            }
        };
        let handler = handler.ok_or_else(|| format!("{kind}: no handler function"))?;
        let id = self
            .bind(short, &keys)
            .map_err(|e| format!("{kind}: {e}"))?;
        self.handlers.insert(id, handler);
        if short == "command"
            && let Some(rank) = keys.get(1).and_then(Json::as_str)
        {
            self.command_ranks.insert(id, rank.to_string());
        }
        Ok(id)
    }

    fn register_zone(&mut self, args: &[Json]) -> Result<BindingId, String> {
        let def = args.first().cloned().unwrap_or(Json::Null);
        let id = self.bind("zone", std::slice::from_ref(&def))?;
        let zone = Json::String(self.zones[&id].id.clone());
        let mut children = Vec::new();
        for kind in ["enter", "exit", "step"] {
            if let Some(f) = args.get(1).and_then(|h| h.get(kind)).and_then(fn_handle) {
                let child = self.bind(&format!("zone:{kind}"), std::slice::from_ref(&zone))?;
                self.handlers.insert(child, f);
                children.push(child);
            }
        }
        self.children.insert(id, children);
        Ok(id)
    }

    /// `unregister(id)`: the registration and any zone handlers under it.
    pub(crate) fn unregister(&mut self, id: BindingId) {
        for child in self.children.remove(&id).unwrap_or_default() {
            self.unbind(child);
        }
        self.unbind(id);
    }

    /// `find(kind, ...keys)` from the kit: FIND_KINDS names, keys in the method's order.
    pub(crate) fn find(&self, kind: &str, args: &[Json]) -> Result<Option<BindingId>, String> {
        let a = Args(args);
        Ok(match kind {
            "findNpcInteraction" => self.find_npc_interaction(a.int(0)?, a.opt_str(1)?),
            "findNpcInteractionDirect" => {
                self.find_npc_interaction_direct(a.int(0)?, a.opt_str(1)?)
            }
            "findNpcAction" => self.find_npc_action(a.opt_str(0)?),
            "findLocInteraction" => self.find_loc_interaction(a.int(0)?, a.opt_str(1)?),
            "findItemOnItem" => self.find_item_on_item(a.int(0)?, a.int(1)?, a.opt_str(2)?),
            "findItemOnLoc" => self.find_item_on_loc(a.int(0)?, a.int(1)?, a.opt_str(2)?),
            "findItemOnNpc" => self.find_item_on_npc(a.int(0)?, a.int(1)?, a.opt_str(2)?),
            "findItemOnPlayer" => self.find_item_on_player(a.int(0)?, a.opt_str(1)?),
            "findGroundItemInteraction" => {
                self.find_ground_item_interaction(a.int(0)?, a.opt_str(1)?)
            }
            "findItemOnGround" => self.find_item_on_ground(a.int(0)?, a.int(1)?, a.opt_str(2)?),
            "findItemAction" => self.find_item_action(a.int(0)?, a.opt_str(1)?),
            "findEquipmentAction" => self.find_equipment_action(a.int(0)?, a.opt_str(1)?),
            "findWidgetAction" => self
                .find_widget_action(a.int(0)?, a.opt_int(1)?, a.opt_str(2)?)
                .first()
                .copied(),
            "findButton" => self.find_button(a.int(0)?, a.int(1)?),
            "findNpcPreDeath" => self.find_npc_pre_death(a.int(0)?),
            "findNpcMagicHit" => self.find_npc_magic_hit(a.int(0)?),
            "findNpcAttack" => self.find_npc_attack(a.int(0)?),
            "findZoneHandler" => {
                let kind = match a.str(1)? {
                    "enter" => ZoneEventType::Enter,
                    "exit" => ZoneEventType::Exit,
                    "step" => ZoneEventType::Step,
                    other => return Err(format!("unknown zone event {other}")),
                };
                self.find_zone_handler(a.str(0)?, kind)
            }
            "findCommand" => self.find_command(a.str(0)?),
            "findDragHandler" => self.find_drag_handler(a.int(0)?),
            "findActionHandler" => self.find_action_handler(a.str(0)?),
            _ => return Err(format!("unknown find kind {kind}")),
        })
    }

    /// The content function bound as `id`.
    pub fn handler(&self, id: BindingId) -> Option<FnId> {
        self.handlers.get(&id).copied()
    }

    /// These native input routes require a selected-inventory snapshot before
    /// queued delivery. Old unrestricted jobs cannot safely reconstruct it.
    pub fn is_inventory_input_binding(&self, id: BindingId) -> bool {
        self.keys.get(&id).is_some_and(|keys| {
            keys.iter().any(|(kind, _)| {
                matches!(
                    kind,
                    Kind::ItemAction
                        | Kind::ItemOnItem
                        | Kind::ItemOnLoc
                        | Kind::ItemOnNpc
                        | Kind::ItemOnPlayer
                        | Kind::ItemOnGround
                )
            })
        })
    }

    /// Every registered handler's function.
    pub fn handler_fns(&self) -> impl Iterator<Item = FnId> + '_ {
        self.handlers.values().copied()
    }

    /// Registers a binding of `kind` (the internal key kind) with its key arguments.
    fn bind(&mut self, kind: &str, args: &[Json]) -> Result<BindingId, String> {
        let a = Args(args);
        let mut zone = None;
        let keys: Vec<(Kind, String)> = match kind {
            "npc" => vec![(Kind::Npc, id_key(a.int(0)?, a.opt_str(1)?))],
            "loc" => vec![(Kind::Loc, id_key(a.int(0)?, a.opt_str(1)?))],
            "locAction" => vec![(Kind::LocAction, norm(Some(a.str(0)?)))],
            "npcAction" => vec![(Kind::NpcAction, norm(Some(a.str(0)?)))],
            "npcPreDeath" => vec![(Kind::NpcPreDeath, a.int(0)?.to_string())],
            "npcMagicHit" => vec![(Kind::NpcMagicHit, a.int(0)?.to_string())],
            "npcAttack" => vec![(Kind::NpcAttack, a.int(0)?.to_string())],
            "itemOnItem" => {
                let (s, t, o) = (a.int(0)?, a.int(1)?, a.opt_str(2)?);
                let mut keys = vec![(Kind::ItemOnItem, item_key(s, Some(t), o))];
                if s != t {
                    keys.push((Kind::ItemOnItem, item_key(t, Some(s), o)));
                }
                keys
            }
            "itemOnLoc" => vec![(
                Kind::ItemOnLoc,
                item_key(a.int(0)?, Some(a.int(1)?), a.opt_str(2)?),
            )],
            "itemOnNpc" => vec![(
                Kind::ItemOnNpc,
                item_key(a.int(0)?, Some(a.int(1)?), a.opt_str(2)?),
            )],
            "itemOnPlayer" => vec![(Kind::ItemOnPlayer, item_key(a.int(0)?, None, a.opt_str(1)?))],
            "groundItem" => vec![(Kind::GroundItem, item_key(a.int(0)?, None, a.opt_str(1)?))],
            "itemOnGround" => vec![(
                Kind::ItemOnGround,
                item_key(a.int(0)?, Some(a.int(1)?), a.opt_str(2)?),
            )],
            "itemAction" => vec![(Kind::ItemAction, item_key(a.int(0)?, None, a.opt_str(1)?))],
            "equipment" => vec![(Kind::Equipment, id_key(a.int(0)?, a.opt_str(1)?))],
            "equipmentOption" => vec![(Kind::EquipmentOption, norm(Some(a.str(0)?)))],
            "widget" => vec![(
                Kind::Widget,
                widget_key(a.opt_int(0)?, a.opt_int(1)?, a.opt_str(2)?),
            )],
            "button" => vec![(Kind::Button, button_hash(a.int(0)?, a.int(1)?).to_string())],
            "region" => vec![(Kind::Region, a.int(0)?.to_string())],
            "zone" => {
                let def = zone_definition(args.first().unwrap_or(&Json::Null))?;
                let key = (Kind::Zone, def.id.clone());
                zone = Some(def);
                vec![key]
            }
            "zone:enter" => vec![(Kind::ZoneEnter, a.str(0)?.trim().to_string())],
            "zone:exit" => vec![(Kind::ZoneExit, a.str(0)?.trim().to_string())],
            "zone:step" => vec![(Kind::ZoneStep, a.str(0)?.trim().to_string())],
            "tick" => vec![(Kind::Tick, String::new())],
            "command" => vec![(Kind::Command, norm(Some(a.str(0)?)))],
            // A `CustomIntent` declaration; its name is the key.
            "intent" => {
                let name = args.first().and_then(|d| d["name"].as_str());
                let name = name.ok_or("argument 0 must be an intent declaration")?;
                vec![(Kind::Intent, name.to_string())]
            }
            "drag" => vec![(Kind::Drag, a.int(0)?.to_string())],
            "action" => vec![(Kind::Action, a.str(0)?.to_string())],
            _ => return Err(format!("unknown binding kind {kind}")),
        };
        self.next_id += 1;
        let id = self.next_id;
        for key in &keys {
            let stack = self.stacks.entry(key.clone()).or_default();
            if key.0.overwrites() {
                stack.clear();
            }
            stack.push(id);
        }
        if let Some(def) = zone {
            self.zones.insert(id, def);
            self.zone_generation += 1;
        }
        self.keys.insert(id, keys);
        Ok(id)
    }

    fn unbind(&mut self, id: BindingId) {
        self.handlers.remove(&id);
        self.command_ranks.remove(&id);
        for key in self.keys.remove(&id).unwrap_or_default() {
            if let Some(stack) = self.stacks.get_mut(&key) {
                stack.retain(|&b| b != id);
                if stack.is_empty() {
                    self.stacks.remove(&key);
                }
            }
        }
        if self.zones.remove(&id).is_some() {
            self.zone_generation += 1;
        }
    }

    fn all(&self, kind: Kind, key: &str) -> &[BindingId] {
        self.stacks
            .get(&(kind, key.to_string()))
            .map_or(&[], Vec::as_slice)
    }

    fn top(&self, kind: Kind, key: &str) -> Option<BindingId> {
        self.all(kind, key).last().copied()
    }

    fn first_of(&self, kind: Kind, keys: &[String]) -> Option<BindingId> {
        keys.iter().find_map(|k| self.top(kind, k))
    }

    pub fn find_npc_interaction(&self, npc: i64, option: Option<&str>) -> Option<BindingId> {
        self.find_npc_interaction_direct(npc, option)
            .or_else(|| self.find_npc_action(option))
    }

    pub fn find_npc_interaction_direct(&self, npc: i64, option: Option<&str>) -> Option<BindingId> {
        self.top(Kind::Npc, &id_key(npc, option))
    }

    pub fn find_npc_action(&self, option: Option<&str>) -> Option<BindingId> {
        self.top(Kind::NpcAction, &norm(option))
    }

    pub fn find_npc_pre_death(&self, npc: i64) -> Option<BindingId> {
        self.top(Kind::NpcPreDeath, &npc.to_string())
    }

    pub fn find_npc_magic_hit(&self, npc: i64) -> Option<BindingId> {
        self.top(Kind::NpcMagicHit, &npc.to_string())
    }

    pub fn find_npc_attack(&self, npc: i64) -> Option<BindingId> {
        self.top(Kind::NpcAttack, &npc.to_string())
    }

    pub fn find_loc_interaction(&self, loc: i64, action: Option<&str>) -> Option<BindingId> {
        if let Some(id) = self.top(Kind::Loc, &id_key(loc, action)) {
            return Some(id);
        }
        // A loc script registered without an option handles every option.
        if !norm(action).is_empty()
            && let Some(id) = self.top(Kind::Loc, &id_key(loc, None))
        {
            return Some(id);
        }
        self.top(Kind::LocAction, &norm(action))
    }

    pub fn find_item_action(&self, item: i64, option: Option<&str>) -> Option<BindingId> {
        self.top(Kind::ItemAction, &item_key(item, None, option))
            .or_else(|| {
                option.and_then(|_| self.top(Kind::ItemAction, &item_key(item, None, None)))
            })
            .or_else(|| self.top(Kind::ItemAction, &item_key(ANY_ID, None, option)))
            .or_else(|| {
                option.and_then(|_| self.top(Kind::ItemAction, &item_key(ANY_ID, None, None)))
            })
    }

    pub fn find_item_on_item(
        &self,
        source: i64,
        target: i64,
        option: Option<&str>,
    ) -> Option<BindingId> {
        let keys = [
            item_key(source, Some(target), option),
            item_key(ANY_ID, Some(target), option),
            item_key(source, Some(ANY_ID), option),
            item_key(ANY_ID, Some(ANY_ID), option),
        ];
        self.first_of(Kind::ItemOnItem, &keys)
            .or_else(|| self.find_item_action(source, option))
    }

    pub fn find_item_on_loc(
        &self,
        source: i64,
        loc: i64,
        option: Option<&str>,
    ) -> Option<BindingId> {
        let keys = [
            item_key(source, Some(loc), option),
            item_key(ANY_ID, Some(loc), option),
            item_key(source, Some(ANY_ID), option),
        ];
        self.first_of(Kind::ItemOnLoc, &keys)
    }

    pub fn find_item_on_npc(
        &self,
        source: i64,
        npc: i64,
        option: Option<&str>,
    ) -> Option<BindingId> {
        let keys = [
            item_key(source, Some(npc), option),
            item_key(ANY_ID, Some(npc), option),
            item_key(source, Some(ANY_ID), option),
            item_key(ANY_ID, Some(ANY_ID), option),
        ];
        self.first_of(Kind::ItemOnNpc, &keys)
    }

    pub fn find_item_on_player(&self, source: i64, option: Option<&str>) -> Option<BindingId> {
        let keys = [
            item_key(source, None, option),
            item_key(ANY_ID, None, option),
        ];
        self.first_of(Kind::ItemOnPlayer, &keys)
    }

    pub fn find_ground_item_interaction(
        &self,
        item: i64,
        option: Option<&str>,
    ) -> Option<BindingId> {
        let keys = [item_key(item, None, option), item_key(ANY_ID, None, option)];
        self.first_of(Kind::GroundItem, &keys)
    }

    pub fn find_item_on_ground(
        &self,
        source: i64,
        target: i64,
        option: Option<&str>,
    ) -> Option<BindingId> {
        let keys = [
            item_key(source, Some(target), option),
            item_key(ANY_ID, Some(target), option),
            item_key(source, Some(ANY_ID), option),
            item_key(ANY_ID, Some(ANY_ID), option),
        ];
        self.first_of(Kind::ItemOnGround, &keys)
    }

    pub fn find_equipment_action(&self, item: i64, option: Option<&str>) -> Option<BindingId> {
        self.top(Kind::Equipment, &id_key(item, option))
            .or_else(|| self.top(Kind::EquipmentOption, &norm(option)))
    }

    pub fn find_button(&self, interface: i64, component: i64) -> Option<BindingId> {
        self.top(Kind::Button, &button_hash(interface, component).to_string())
    }

    /// Every handler to run, in call order.
    /// `widget` is the full uid `(interface << 16) | component`.
    pub fn find_widget_action(
        &self,
        widget: i64,
        op: Option<i64>,
        option: Option<&str>,
    ) -> Vec<BindingId> {
        self.widget_actions(widget, op, option, true)
    }

    /// Handlers declared for this component, excluding global observers.
    pub fn find_widget_action_direct(
        &self,
        widget: i64,
        op: Option<i64>,
        option: Option<&str>,
    ) -> Vec<BindingId> {
        self.widget_actions(widget, op, option, false)
    }

    fn widget_actions(
        &self,
        widget: i64,
        op: Option<i64>,
        option: Option<&str>,
        globals: bool,
    ) -> Vec<BindingId> {
        if let Some(id) = self.top(Kind::Button, &widget.to_string()) {
            return vec![id];
        }
        let option = norm(Some(option.unwrap_or("")));
        let wids = if globals {
            dedup([widget.to_string(), "*".into()])
        } else {
            vec![widget.to_string()]
        };
        let ops = dedup([op.map_or("*".into(), |o| o.to_string()), "*".into()]);
        let mut out = Vec::new();
        for w in &wids {
            for o in &ops {
                let specific = if option.is_empty() {
                    &[][..]
                } else {
                    self.all(Kind::Widget, &format!("{w}#{o}#{option}"))
                };
                if specific.is_empty() {
                    out.extend_from_slice(self.all(Kind::Widget, &format!("{w}#{o}#")));
                } else {
                    out.extend_from_slice(specific);
                }
            }
        }
        out
    }

    pub fn find_zone_handler(&self, zone: &str, kind: ZoneEventType) -> Option<BindingId> {
        let kind = match kind {
            ZoneEventType::Enter => Kind::ZoneEnter,
            ZoneEventType::Exit => Kind::ZoneExit,
            ZoneEventType::Step => Kind::ZoneStep,
        };
        self.top(kind, zone.trim())
    }

    /// The newest definition per zone id, ordered by each id's oldest live registration.
    pub fn zone_definitions(&self) -> Vec<&ZoneDefinition> {
        let mut defs: Vec<_> = self
            .stacks
            .iter()
            .filter(|((kind, _), _)| *kind == Kind::Zone)
            .filter_map(|(_, stack)| Some((stack.first()?, self.zones.get(stack.last()?)?)))
            .collect();
        defs.sort_by_key(|d| *d.0);
        defs.into_iter().map(|d| d.1).collect()
    }

    pub fn zone_generation(&self) -> u64 {
        self.zone_generation
    }

    pub fn region_handlers(&self, region: i64) -> Vec<BindingId> {
        self.all(Kind::Region, &region.to_string()).to_vec()
    }

    pub fn tick_handlers(&self) -> Vec<BindingId> {
        self.all(Kind::Tick, "").to_vec()
    }

    pub fn find_command(&self, name: &str) -> Option<BindingId> {
        self.top(Kind::Command, &norm(Some(name)))
    }

    /// The rank a command binding declared, if any.
    pub fn command_rank(&self, binding: BindingId) -> Option<&str> {
        self.command_ranks.get(&binding).map(String::as_str)
    }

    pub fn find_intent_handler(&self, name: &str) -> Option<BindingId> {
        self.top(Kind::Intent, name)
    }

    /// The drag handler for an interface group.
    pub fn find_drag_handler(&self, group: i64) -> Option<BindingId> {
        self.top(Kind::Drag, &group.to_string())
    }

    pub fn find_action_handler(&self, kind: &str) -> Option<BindingId> {
        self.top(Kind::Action, kind)
    }

    /// The last binding id handed out.
    pub fn next_id(&self) -> BindingId {
        self.next_id
    }

    /// Continues binding ids past `id`, so a binding of an earlier epoch never aliases.
    pub fn continue_ids(&mut self, id: BindingId) {
        self.next_id = self.next_id.max(id);
    }

    /// What the state root covers: the id counter and the binding count. A binding's keys and
    /// handler are fixed when it registers, so these change with every registration.
    pub fn digest(&self) -> String {
        format!("{} {}", self.next_id, self.handlers.len())
    }

    /// Every live binding as (id, kind, first key, reachable): unreachable when a later
    /// registration on the same key shadows it. Kinds are the internal key kinds (`Loc`,
    /// `ItemOnItem`, `ZoneEnter`, ...).
    pub fn bindings(&self) -> Vec<(BindingId, String, String, bool)> {
        self.keys
            .iter()
            .filter_map(|(&id, keys)| {
                let (kind, key) = keys.first()?;
                // These kinds run every binding on a key.
                let all = matches!(kind, Kind::Widget | Kind::Region | Kind::Tick);
                let top = self.top(*kind, key) == Some(id);
                Some((id, format!("{kind:?}"), key.clone(), all || top))
            })
            .collect()
    }

    pub fn len(&self) -> usize {
        self.keys.len()
    }

    pub fn is_empty(&self) -> bool {
        self.keys.is_empty()
    }
}

fn dedup<const N: usize>(values: [String; N]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for v in values {
        if !out.contains(&v) {
            out.push(v);
        }
    }
    out
}

#[cfg(test)]
mod item_option_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn widget_ownership_excludes_global_observers_and_preserves_buttons() {
        let mut r = Registry::default();
        let uid = (12 << 16) | 3;
        let observer = r
            .bind("widget", &[Json::Null, Json::Null, Json::Null])
            .unwrap();
        assert_eq!(r.find_widget_action(uid, Some(4), None), vec![observer]);
        assert!(r.find_widget_action_direct(uid, Some(4), None).is_empty());
        let local = r
            .bind("widget", &[json!(uid), json!(4), Json::Null])
            .unwrap();
        assert_eq!(
            r.find_widget_action(uid, Some(4), None),
            vec![local, observer]
        );
        assert_eq!(r.find_widget_action_direct(uid, Some(4), None), vec![local]);
        let button = r.bind("button", &[json!(12), json!(3)]).unwrap();
        assert_eq!(r.find_widget_action(uid, Some(4), None), vec![button]);
        assert_eq!(
            r.find_widget_action_direct(uid, Some(4), None),
            vec![button]
        );
    }

    #[test]
    fn inventory_options_fall_back_to_any_item_after_concrete_bindings() {
        let mut registry = Registry::default();
        let fallback = registry
            .bind("itemAction", &[json!(ANY_ID), json!("drop")])
            .unwrap();
        assert_eq!(registry.find_item_action(101, Some("Drop")), Some(fallback));
        assert_eq!(registry.find_item_action(101, Some("eat")), None);
        let generic = registry.bind("itemAction", &[json!(101)]).unwrap();
        assert_eq!(registry.find_item_action(101, Some("drop")), Some(generic));
        let exact = registry
            .bind("itemAction", &[json!(101), json!("drop")])
            .unwrap();
        assert_eq!(registry.find_item_action(101, Some("drop")), Some(exact));
        assert_eq!(registry.find_item_action(102, Some("drop")), Some(fallback));
        registry.unregister(exact);
        assert_eq!(registry.find_item_action(101, Some("drop")), Some(generic));
        registry.unregister(generic);
        assert_eq!(registry.find_item_action(101, Some("drop")), Some(fallback));
        registry.unregister(fallback);
        assert_eq!(registry.find_item_action(101, Some("drop")), None);
    }

    /// The kit's FakeRegistry asserts the same vectors.
    #[test]
    fn registry_key_vectors_shared_with_the_kit() {
        let vectors: Json =
            serde_json::from_str(include_str!("../../../packages/kit/registry-keys.json")).unwrap();
        for case in vectors["cases"].as_array().unwrap() {
            let name = &case["name"];
            let mut r = Registry::default();
            for reg in case["register"].as_array().unwrap() {
                let reg = reg.as_array().unwrap();
                r.register(reg[0].as_str().unwrap(), &reg[1..])
                    .unwrap_or_else(|e| panic!("{name}: {e}"));
            }
            for find in case["find"].as_array().unwrap() {
                let (kind, args) = (find[0].as_str().unwrap(), find[1].as_array().unwrap());
                let got = r
                    .find(kind, args)
                    .unwrap_or_else(|e| panic!("{name}: {e}"))
                    .and_then(|id| r.handler(id));
                assert_eq!(
                    got.map_or(Json::Null, Json::from),
                    find[2],
                    "{name}: {find}"
                );
            }
        }
    }
}
