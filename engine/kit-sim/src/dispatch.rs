//! [`WorldHost`]: the kit host API (packages/kit/host-methods.json) over a [`World`]. One match
//! arm per method; anything without one answers `not implemented: <method>`.

use std::collections::BTreeMap;

use kit_content::{FnId, Host, HostResult};
use kit_core::rng::Mulberry32;
use kit_items::{ItemState, Slot};
use kit_protocol::wire::{ScriptArg, ServerMessage};
use kit_tasks::{LockState, Owner, QueueTaskSet, TaskPriority};
use serde_json::{Value as Json, json};

use crate::host::{Continue, Dialog, OpenOptions, WidgetSend};
use crate::ids::DialogIds;
use crate::world::{Player, World};

/// The kit's staged XP grants in `player.state` (`engineStateKeys` in host-methods.json):
/// committed rewards a skill read must already count.
pub(crate) const PENDING_XP_GRANTS: &str = "runic.pendingXpGrants";

/// Cache and pack definitions the `data` namespace serves.
#[derive(Default)]
pub struct Data {
    /// `LocType`s as Json (`{ id, name, actions, ... }`); `actions` also name loc ops.
    pub locs: BTreeMap<i64, Json>,
    /// `ObjType`s as Json; filled from `defs` on first use.
    pub objs: BTreeMap<i64, Json>,
    /// The game's asset definitions, shared by every runner built from one boot.
    pub defs: Option<std::sync::Arc<kit_cache::Definitions>>,
    /// Data files shipped with the pack (`data.packFile`).
    pub files: BTreeMap<String, String>,
    /// The pack's custom items (`custom-items.json` from `files`) by id, parsed on first use.
    pub custom: Option<BTreeMap<i64, Json>>,
    /// Map loc placements per map square, decoded from `defs` on first use.
    pub placements: BTreeMap<(i32, i32), Vec<kit_world::LocPlacement>>,
    /// Level-0 floors per map square, decoded from `defs` on first use.
    pub floors: BTreeMap<(i32, i32), Vec<kit_world::Floor>>,
    /// Overlay floor textures by overlay id, read from `defs` on first use.
    pub overlay_textures: BTreeMap<u16, Option<u16>>,
    /// The pack's custom message schemas (`custom-messages.json`), parsed at load.
    pub messages: crate::messages::MessageSchemas,
    /// The pack's guide prices (`guide-prices.json` `prices`), parsed at load.
    pub guide_prices: BTreeMap<i64, i64>,
    /// The minigames `sessions.open` may name, from the server binary's registry.
    pub minigames: Minigames,
}

/// Minigame verifiers by the name content opens them with.
pub type Minigames = BTreeMap<&'static str, kit_session::Verifier>;

/// `guide-prices.json`: guide prices by item id; the source fields are for its importer.
#[derive(Default, serde::Deserialize)]
struct GuidePrices {
    prices: BTreeMap<i64, i64>,
    #[serde(flatten)]
    _source: BTreeMap<String, Json>,
}

impl Data {
    /// Pack data file `name` as a `T`; an absent file is the default, a malformed one fails
    /// the load.
    pub(crate) fn file<T: serde::de::DeserializeOwned + Default>(
        &self,
        name: &str,
    ) -> Result<T, kit_content::Error> {
        self.files.get(name).map_or(Ok(T::default()), |f| {
            serde_json::from_str(f)
                .map_err(|e| kit_content::Error::Manifest(format!("{name}: {e}")))
        })
    }

    /// Parses the pack files read during play.
    pub(crate) fn load_files(&mut self) -> Result<(), kit_content::Error> {
        self.messages = crate::messages::schemas(self)?;
        self.guide_prices = self.file::<GuidePrices>("guide-prices.json")?.prices;
        Ok(())
    }

    /// The pack's guide price for `id`, if its `guide-prices.json` names one.
    pub(crate) fn guide_price(&self, id: i64) -> Option<i64> {
        self.guide_prices.get(&id).copied()
    }

    /// `fields` as the pack's custom message `name` (`custom-messages.json`).
    pub(crate) fn custom_message(
        &self,
        name: &str,
        fields: &Json,
    ) -> Result<kit_protocol::wire::ServerMessage, String> {
        crate::messages::encode(&self.messages, name, fields)
    }

    /// Whether the pack declares the custom message `name`.
    pub(crate) fn declares_message(&self, name: &str) -> bool {
        self.messages.contains_key(name)
    }

    /// A custom item's `CustomItemDefinition`, if the pack defines `id`.
    pub(crate) fn custom_item(&mut self, id: i64) -> Option<&Json> {
        let files = &self.files;
        self.custom
            .get_or_insert_with(|| {
                let list: Vec<Json> = files
                    .get("custom-items.json")
                    .and_then(|f| serde_json::from_str(f).ok())
                    .unwrap_or_default();
                list.into_iter()
                    .filter_map(|d| Some((num(&d["id"])?, d)))
                    .collect()
            })
            .get(&id)
    }

    pub(crate) fn obj(&mut self, id: i64) -> Json {
        if let Some(v) = self.objs.get(&id) {
            return v.clone();
        }
        if let Some(def) = self.custom_item(id).cloned() {
            // The base item's type with the custom fields over it, no note or placeholder.
            let base = num(&def["baseItemId"]).map_or(Json::Null, |b| self.obj(b));
            let t = &def["objType"];
            let pick = |k: &str, d: Json| if t[k].is_null() { d } else { t[k].clone() };
            let v = json!({
                "id": id,
                "name": pick("name", base["name"].clone()),
                "price": pick("price", base["price"].clone()),
                "isTradable": pick("isTradable", base["isTradable"].clone()),
                "stackability": pick("stackability", base["stackability"].clone()),
                "note": -1, "noteTemplate": -1, "placeholder": -1, "placeholderTemplate": -1,
                "wearPos": base["wearPos"].clone(),
                "params": base["params"].clone(),
                "iops": pick("inventoryActions", base["iops"].clone()),
                "subops": base["subops"].clone(),
                "ops": pick("groundActions", base["ops"].clone()),
            });
            self.objs.insert(id, v.clone());
            return v;
        }
        let Some(defs) = &self.defs else {
            return Json::Null;
        };
        let Ok(o) = u32::try_from(id)
            .map_err(|_| ())
            .and_then(|i| defs.obj(i).map_err(|_| ()))
        else {
            return Json::Null;
        };
        let opt = |v: Option<u16>| v.map_or(-1, i64::from);
        let params = params_json(&o.params);
        let v = json!({
            "id": id,
            "name": o.name,
            "price": o.cost,
            "isTradable": o.tradable,
            "stackability": i64::from(o.stackable),
            "note": opt(o.cert_link),
            "noteTemplate": opt(o.cert_template),
            "placeholder": opt(o.placeholder_link),
            "placeholderTemplate": opt(o.placeholder_template),
            "wearPos": o.wear_pos[0].map_or(-1, i64::from),
            "params": params,
            "iops": o.iops,
            "subops": o.subops,
            "ops": o.ops,
        });
        self.objs.insert(id, v.clone());
        v
    }

    /// A `LocType` as Json; filled from `defs` on first use.
    pub(crate) fn loc(&mut self, id: i64) -> Json {
        if let Some(v) = self.locs.get(&id) {
            return v.clone();
        }
        let Some(t) = self
            .defs
            .as_ref()
            .and_then(|d| d.loc(u32::try_from(id).ok()?).ok().flatten())
        else {
            return Json::Null;
        };
        let v = json!({
            "id": id, "name": t.name, "actions": t.actions,
            "sizeX": t.size_x, "sizeY": t.size_y, "clipType": t.clip_type,
            "blocksProjectile": t.blocks_projectile, "supportItems": t.support_items,
            "transforms": if t.transforms.is_empty() { Json::Null } else { json!(t.transforms) },
            "transformVarbit": t.transform_varbit, "transformVarp": t.transform_varp,
            "types": t.types, "blockAccess": t.block_access,
        });
        self.locs.insert(id, v.clone());
        v
    }

    pub(crate) fn instance_collision(
        &mut self,
        base: (i64, i64),
        template: &[Vec<Vec<i64>>],
    ) -> kit_world::ViewCollision {
        struct Source<'a>(&'a mut Data);
        impl kit_world::SceneSource for Source<'_> {
            fn terrain(&mut self, x: i32, y: i32) -> Option<Vec<u8>> {
                self.0
                    .defs
                    .as_ref()?
                    .map_terrain(x.try_into().ok()?, y.try_into().ok()?)
            }
            fn locs(&mut self, x: i32, y: i32) -> Option<Vec<u8>> {
                self.0
                    .defs
                    .as_ref()?
                    .map_locs(x.try_into().ok()?, y.try_into().ok()?)
            }
            fn loc_type(&mut self, id: u32) -> kit_world::LocShape {
                self.0.loc_shape(id)
            }
        }
        let (Ok(x), Ok(y)) = (i32::try_from(base.0), i32::try_from(base.1)) else {
            return Default::default();
        };
        kit_world::build_instance_collision((x, y), template, &mut Source(self)).unwrap_or_default()
    }

    /// A tile's level-0 floor and its overlay's texture; `None` where the map has no terrain.
    pub(crate) fn floor(&mut self, x: i32, y: i32) -> Option<(kit_world::Floor, Option<u16>)> {
        let square = (x.div_euclid(64), y.div_euclid(64));
        let defs = self.defs.as_deref()?;
        let floors = self.floors.entry(square).or_insert_with(|| {
            let (mx, my) = (u32::try_from(square.0), u32::try_from(square.1));
            let file = mx
                .ok()
                .zip(my.ok())
                .and_then(|(mx, my)| defs.map_terrain(mx, my));
            file.map_or_else(Vec::new, |f| kit_world::floors(&f))
        });
        let f = *floors.get((x.rem_euclid(64) * 64 + y.rem_euclid(64)) as usize)?;
        let texture = f.overlay.and_then(|o| {
            *(self.overlay_textures)
                .entry(o)
                .or_insert_with(|| defs.overlay_texture(u32::from(o)))
        });
        Some((f, texture))
    }

    fn map_placements(&mut self, square: (i32, i32)) -> &[kit_world::LocPlacement] {
        if !self.placements.contains_key(&square) {
            let file = self.defs.as_ref().and_then(|d| {
                let (mx, my) = (u32::try_from(square.0).ok()?, u32::try_from(square.1).ok()?);
                d.map_locs(mx, my)
            });
            self.placements.insert(
                square,
                file.map_or_else(Vec::new, |f| kit_world::loc_placements(&f)),
            );
        }
        &self.placements[&square]
    }

    pub(crate) fn loc_matches(&mut self, root: i32, requested: i64) -> bool {
        i64::from(root) == requested
            || self.loc(i64::from(root))["transforms"]
                .as_array()
                .is_some_and(|t| t.iter().any(|t| t.as_i64() == Some(requested)))
    }

    /// Exact cache anchors on this plane, with absolute rather than square-local coordinates.
    pub(crate) fn placements_at(
        &mut self,
        (x, y, level): (i32, i32, i32),
    ) -> Vec<kit_world::LocPlacement> {
        self.map_placements((x.div_euclid(64), y.div_euclid(64)))
            .iter()
            .filter(|p| (p.x, p.y, p.level) == (x.rem_euclid(64), y.rem_euclid(64), level))
            .map(|p| kit_world::LocPlacement { x, y, ..*p })
            .collect()
    }

    /// Candidates that can overlap a footprint edited at these anchors. Cache
    /// dimensions and explicit definition overrides bound the search, including
    /// rotated rectangles and a one-tile halo for wall edges.
    pub(crate) fn collision_placements_near(
        &mut self,
        anchors: &std::collections::BTreeSet<(i32, i32, i32)>,
    ) -> Vec<kit_world::LocPlacement> {
        let extent = self
            .locs
            .values()
            .flat_map(|loc| {
                [
                    num(&loc["sizeX"]).unwrap_or(1) as i32,
                    num(&loc["sizeY"]).unwrap_or(1) as i32,
                ]
            })
            .max()
            .unwrap_or(1)
            .max(self.defs.as_ref().map_or(1, |defs| defs.max_loc_extent()))
            .max(1);
        let radius = i64::from(extent) + 1;
        let mut squares = std::collections::BTreeSet::new();
        for &(level, x, y) in anchors {
            let bound = |n: i64| n.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32;
            for mx in bound(i64::from(x) - radius).div_euclid(64)
                ..=bound(i64::from(x) + radius).div_euclid(64)
            {
                for my in bound(i64::from(y) - radius).div_euclid(64)
                    ..=bound(i64::from(y) + radius).div_euclid(64)
                {
                    squares.insert((level, mx, my));
                }
            }
        }
        let mut found = Vec::new();
        for (level, mx, my) in squares {
            found.extend(
                self.map_placements((mx, my))
                    .iter()
                    .filter(|p| p.level == level)
                    .map(|p| kit_world::LocPlacement {
                        x: mx * 64 + p.x,
                        y: my * 64 + p.y,
                        ..*p
                    }),
            );
        }
        found
    }

    /// Cache anchors as built by the client's instance template. Scan source
    /// chunks rather than inverse-mapping one tile: rotated rectangular locs can
    /// have their anchor shifted across a destination chunk boundary.
    pub(crate) fn instance_placements_at(
        &mut self,
        (x, y, level): (i32, i32, i32),
        base: (i64, i64),
        template: &Json,
    ) -> Vec<kit_world::LocPlacement> {
        self.instance_placements_on_plane(level, base, template)
            .into_iter()
            .filter(|p| p.x == x && p.y == y)
            .collect()
    }

    pub(crate) fn instance_placements_on_plane(
        &mut self,
        level: i32,
        base: (i64, i64),
        template: &Json,
    ) -> Vec<kit_world::LocPlacement> {
        let Some(rows) = usize::try_from(level)
            .ok()
            .and_then(|p| template.get(p))
            .and_then(Json::as_array)
        else {
            return Vec::new();
        };
        let mut found = Vec::new();
        for (dx, row) in rows.iter().take(13).enumerate() {
            for (dy, chunk) in row.as_array().into_iter().flatten().take(13).enumerate() {
                let Some(chunk) = chunk.as_i64().filter(|&c| (0..=0x3ffffff).contains(&c)) else {
                    continue;
                };
                let (plane, sx, sy, rotation) = (
                    ((chunk >> 24) & 3) as i32,
                    ((chunk >> 14) & 0x3ff) as i32,
                    ((chunk >> 3) & 0x7ff) as i32,
                    ((chunk >> 1) & 3) as i32,
                );
                let source: Vec<_> = self
                    .map_placements((sx.div_euclid(8), sy.div_euclid(8)))
                    .iter()
                    .filter(|p| {
                        p.level == plane
                            && p.x.div_euclid(8) == sx.rem_euclid(8)
                            && p.y.div_euclid(8) == sy.rem_euclid(8)
                    })
                    .copied()
                    .collect();
                for p in source {
                    let shape = self.loc_shape(p.id as u32);
                    let (mut width, mut height) = (shape.size_x.max(1), shape.size_y.max(1));
                    if p.rotation & 1 != 0 {
                        std::mem::swap(&mut width, &mut height);
                    }
                    let (lx, ly) = (p.x & 7, p.y & 7);
                    let (rx, ry) = kit_world::rotate_chunk_anchor(lx, ly, width, height, rotation);
                    let (tx, ty) = (
                        base.0 + dx as i64 * 8 + i64::from(rx),
                        base.1 + dy as i64 * 8 + i64::from(ry),
                    );
                    if kit_world::in_scene_interior(tx - base.0)
                        && kit_world::in_scene_interior(ty - base.1)
                        && i32::try_from(tx).is_ok()
                        && i32::try_from(ty).is_ok()
                    {
                        found.push(kit_world::LocPlacement {
                            x: tx as i32,
                            y: ty as i32,
                            level,
                            rotation: (p.rotation + rotation) & 3,
                            ..p
                        });
                    }
                }
            }
        }
        found
    }

    /// Exact-plane cache placement in the player's current mapped scene.
    pub(crate) fn placement_in_view(
        &mut self,
        world: &World,
        player: u32,
        id: i64,
        tile: (i32, i32, i32),
    ) -> Option<kit_world::LocPlacement> {
        let candidates =
            self.placements_in_scene(world, player, world.content.world_view(player), tile)?;
        candidates.into_iter().find(|p| self.loc_matches(p.id, id))
    }

    pub(crate) fn placements_in_scene(
        &mut self,
        world: &World,
        player: u32,
        view: i64,
        tile: (i32, i32, i32),
    ) -> Option<Vec<kit_world::LocPlacement>> {
        self.sources_in_scene(world, player, view, tile)
            .map(|sources| sources.into_iter().map(|s| s.placement).collect())
    }

    /// Cache and authored entity geometry in a known scene's anchored frame.
    /// Canonical cache roots in scene coordinates, excluding authored extras.
    pub(crate) fn cache_placements_in_scene(
        &mut self,
        world: &World,
        view: i64,
        tile: (i32, i32, i32),
    ) -> Option<Vec<kit_world::LocPlacement>> {
        if view == -1 {
            return Some(self.placements_at(tile));
        }
        let (base, template) = crate::locations::scene_mapping(world, u32::MAX, view)?;
        let plane = crate::locations::scene_plane(world, view, tile.2)?;
        Some(
            self.instance_placements_at((tile.0, tile.1, plane), base, &template)
                .into_iter()
                .map(|mut p| {
                    p.level = tile.2;
                    p
                })
                .collect(),
        )
    }

    pub(crate) fn sources_in_scene(
        &mut self,
        world: &World,
        player: u32,
        view: i64,
        tile: (i32, i32, i32),
    ) -> Option<Vec<crate::locations::LiveLoc>> {
        if view == -1 {
            return Some(
                self.placements_at(tile)
                    .into_iter()
                    .map(crate::locations::LiveLoc::cache)
                    .collect(),
            );
        }
        let (base, template) = crate::locations::scene_mapping(world, player, view)?;
        let plane = crate::locations::scene_plane(world, view, tile.2)?;
        let mut placements: Vec<_> = self
            .instance_placements_at((tile.0, tile.1, plane), base, &template)
            .into_iter()
            .map(|mut p| {
                p.level = tile.2;
                crate::locations::LiveLoc::cache(p)
            })
            .collect();
        if let Some(entity) = world
            .content
            .world_entities
            .values()
            .find(|e| e.view == view)
        {
            placements.extend(
                crate::entities::extra_locs(world, entity)
                    .iter()
                    .filter_map(|loc| {
                        if (loc.x, loc.y, loc.level)
                            != (i64::from(tile.0), i64::from(tile.1), i64::from(tile.2))
                            || loc.id <= 0
                            || !(0..=i64::from(kit_world::shape::MAX)).contains(&loc.shape)
                            || !loc
                                .x
                                .checked_sub(base.0)
                                .is_some_and(kit_world::in_scene_interior)
                            || !loc
                                .y
                                .checked_sub(base.1)
                                .is_some_and(kit_world::in_scene_interior)
                        {
                            return None;
                        }
                        crate::entities::extra_source(world, entity, loc)
                    }),
            );
        }
        Some(placements)
    }

    /// Cache lookup with a nearest-plane fallback for bridges.
    pub(crate) fn placement(
        &mut self,
        id: i64,
        (x, y, level): (i32, i32, i32),
    ) -> Option<kit_world::LocPlacement> {
        let mut matching: Vec<_> = (0..4)
            .flat_map(|plane| self.placements_at((x, y, plane)))
            .collect();
        matching.retain(|p| self.loc_matches(p.id, id));
        matching.sort_by_key(|p| (p.level - level).abs());
        matching.first().copied()
    }

    /// `EnumType` / `StructType` from the cache (`data.enums.load`, `data.structs.load`).
    pub(crate) fn config(&mut self, kind: &str, id: i64) -> Json {
        let (Some(defs), Ok(id)) = (&self.defs, u32::try_from(id)) else {
            return Json::Null;
        };
        if kind == "enum" {
            let Ok(Some(e)) = defs.enum_type(id) else {
                return Json::Null;
            };
            return json!({ "id": id, "outputCount": e.keys.len(), "keys": e.keys, "intValues": e.int_values });
        }
        let Ok(Some(s)) = defs.struct_type(id) else {
            return Json::Null;
        };
        json!({ "id": id, "params": params_json(&s.params) })
    }

    /// Collision shape of a loc type, the client defaults when unknown.
    pub(crate) fn loc_shape(&mut self, id: u32) -> kit_world::LocShape {
        let v = self.loc(i64::from(id));
        let n = |k: &str, d: i64| num(&v[k]).unwrap_or(d) as i32;
        kit_world::LocShape {
            size_x: n("sizeX", 1),
            size_y: n("sizeY", 1),
            clip_type: n("clipType", 2),
            blocks_projectile: v["blocksProjectile"].as_bool().unwrap_or(true),
        }
    }
}

fn params_json(p: &BTreeMap<u32, kit_cache::Param>) -> Json {
    p.iter()
        .map(|(k, v)| {
            let v = match v {
                kit_cache::Param::Int(i) => json!(i),
                kit_cache::Param::Str(s) => json!(s),
            };
            (k.to_string(), v)
        })
        .collect::<serde_json::Map<_, _>>()
        .into()
}

/// The world as content sees it for one sandbox call.
pub struct WorldHost<'a, 'q> {
    pub world: &'a mut World,
    pub data: &'a mut Data,
    pub tick: u64,
    /// The queue being cycled, out of its player for the cycle.
    pub cycling: Option<(u32, &'q mut QueueTaskSet<Json>)>,
}

pub(crate) const NULL: Json = Json::Null;

/// A content JSON number as an integer: integers as they are, floats truncated toward zero.
pub fn num(v: &Json) -> Option<i64> {
    v.as_i64().or_else(|| v.as_f64().map(|f| f as i64))
}

/// A method's arguments.
#[derive(Clone, Copy)]
pub(crate) struct Args<'a> {
    pub(crate) m: &'a str,
    pub(crate) a: &'a [Json],
}

impl<'a> Args<'a> {
    pub(crate) fn v(&self, i: usize) -> &'a Json {
        self.a.get(i).unwrap_or(&NULL)
    }
    pub(crate) fn bad(&self, i: usize, what: &str) -> String {
        format!("{}: argument {i} must be {what}", self.m)
    }
    pub(crate) fn int(&self, i: usize) -> HostResult<i64> {
        num(self.v(i)).ok_or_else(|| self.bad(i, "a number"))
    }
    pub(crate) fn int_or(&self, i: usize, d: i64) -> HostResult<i64> {
        Ok(self.opt_int(i)?.unwrap_or(d))
    }
    pub(crate) fn opt_int(&self, i: usize) -> HostResult<Option<i64>> {
        match self.v(i) {
            Json::Null => Ok(None),
            v => num(v).map(Some).ok_or_else(|| self.bad(i, "a number")),
        }
    }
    pub(crate) fn f64(&self, i: usize) -> HostResult<f64> {
        self.v(i).as_f64().ok_or_else(|| self.bad(i, "a number"))
    }
    pub(crate) fn str(&self, i: usize) -> HostResult<&'a str> {
        self.v(i).as_str().ok_or_else(|| self.bad(i, "a string"))
    }
    pub(crate) fn bool(&self, i: usize) -> bool {
        self.v(i).as_bool().unwrap_or(false)
    }
    pub(crate) fn id(&self, i: usize, tag: &str) -> HostResult<u32> {
        let v = self.v(i);
        v.get(tag)
            .unwrap_or(v)
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .ok_or_else(|| self.bad(i, &format!("a {tag} ref")))
    }
    pub(crate) fn player(&self, i: usize) -> HostResult<u32> {
        self.id(i, "$player")
    }
    pub(crate) fn npc(&self, i: usize) -> HostResult<u32> {
        self.id(i, "$npc")
    }
    pub(crate) fn handle(&self, i: usize) -> HostResult<FnId> {
        self.id(i, "$fn")
    }
    fn script(&self, i: usize) -> HostResult<u64> {
        self.id(i, "$script").map(u64::from)
    }
    pub(crate) fn shift(&self) -> Args<'a> {
        Args {
            m: self.m,
            a: self.a.get(1..).unwrap_or(&[]),
        }
    }
}

pub(crate) fn not_implemented(method: &str) -> String {
    format!("not implemented: {method}")
}

pub(crate) fn player_ref(id: u32) -> Json {
    json!({ "$player": id })
}

pub(crate) fn npc_ref(id: u32) -> Json {
    json!({ "$npc": id })
}

pub(crate) fn state_json(s: &Option<ItemState>) -> Option<Json> {
    s.map(|s| {
        let mut o = json!({ "version": 1, "charges": s.charges });
        if let Some(id) = s.instance_id {
            o["instanceId"] = json!(kit_core::hex(&id));
        }
        if let Some(c) = s.tag {
            o["compostType"] = json!(c);
        }
        if let Some(consumed) = s.consumed_charges {
            o["consumedCharges"] = json!(consumed);
        }
        o
    })
}

pub(crate) fn state_of(v: &Json) -> HostResult<Option<ItemState>> {
    let Some(o) = v.as_object() else {
        return Ok(None);
    };
    let instance_id = match o.get("instanceId") {
        None => None,
        Some(v) => Some(
            v.as_str()
                .and_then(kit_items::parse_instance_id)
                .ok_or("Invalid item instance identity")?,
        ),
    };
    Ok(Some(ItemState {
        instance_id,
        consumed_charges: o
            .get("consumedCharges")
            .and_then(Json::as_i64)
            .filter(|n| (0..=kit_items::MAX_STACK).contains(n)),
        charges: o.get("charges").and_then(num).unwrap_or(0),
        tag: o
            .get("compostType")
            .and_then(num)
            .and_then(|c| u8::try_from(c).ok()),
    }))
}

pub(crate) fn slot_json(i: usize, s: &Slot) -> Json {
    let mut o = json!({ "slot": i, "itemId": s.item, "quantity": s.qty });
    if let Some(st) = state_json(&s.state) {
        o["state"] = st;
    }
    o
}

fn priority_of(s: &str) -> Option<TaskPriority> {
    Some(match s {
        "weak" => TaskPriority::Weak,
        "standard" => TaskPriority::Standard,
        "strong" => TaskPriority::Strong,
        _ => return None,
    })
}

pub(crate) fn script_args(v: &Json) -> Vec<ScriptArg> {
    v.as_array()
        .map(|a| {
            a.iter()
                .map(|x| match x.as_str() {
                    Some(s) => ScriptArg::Str(s.to_string()),
                    None => ScriptArg::Int(num(x).unwrap_or(0)),
                })
                .collect()
        })
        .unwrap_or_default()
}

/// `normalizeDialogLines`: trimmed, non-empty, at most four.
fn dialog_lines(v: &Json) -> Vec<String> {
    let lines: Vec<Json> = match v {
        Json::Array(a) => a.clone(),
        Json::Null => vec![],
        other => vec![other.clone()],
    };
    lines
        .iter()
        .map(|l| match l {
            Json::String(s) => s
                .replace("\r\n", "\n")
                .replace('\r', "\n")
                .trim()
                .to_string(),
            Json::Null => String::new(),
            other => other.to_string(),
        })
        .filter(|s| !s.is_empty())
        .take(4)
        .collect()
}

fn trimmed(v: &Json) -> Option<String> {
    v.as_str()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub(crate) fn open_options(o: &Json) -> OpenOptions {
    let get = |k: &str| o.get(k).filter(|v| !v.is_null()).cloned();
    OpenOptions {
        modal: o.get("modal").and_then(Json::as_bool),
        target: o.get("targetUid").and_then(num),
        kind: o.get("type").and_then(num),
        varps: get("varps"),
        varbits: get("varbits"),
        hidden: get("hiddenUids"),
        pre: get("preScripts"),
        post: get("postScripts"),
        scope: o.get("scope").and_then(Json::as_str).map(str::to_string),
        data: o.get("data").cloned().unwrap_or(Json::Null),
        declared: o["declared"] == json!(true),
        on_close: fn_of(&o["onClose"]),
        on_resume: fn_of(&o["onResume"]),
    }
}

/// A content function passed as an argument (`{"$fn": id}`).
pub(crate) fn fn_of(v: &Json) -> Option<FnId> {
    v.get("$fn").and_then(Json::as_u64).map(|f| f as FnId)
}

impl Host for WorldHost<'_, '_> {
    fn call(&mut self, method: &str, args: &[Json]) -> HostResult<Json> {
        let a = Args { m: method, a: args };
        if let Some(m) = method.strip_prefix("player.") {
            let id = a.player(0)?;
            if !self.world.players.contains_key(&id) {
                return Err(format!("no player {id}"));
            }
            return self.player_call(method, m, id, a.shift());
        }
        if let Some(m) = method.strip_prefix("npc.") {
            let id = a.npc(0)?;
            if !self.world.npcs.contains_key(&id) {
                return Err(format!("no npc {id}"));
            }
            return self.npc_call(method, m, id, a.shift());
        }
        self.service(method, a)
    }

    fn call_rng(&mut self, method: &str, args: &[Json], rng: &mut Mulberry32) -> HostResult<Json> {
        if method != "gathering.tracker.addWithRandomDuration" {
            return self.call(method, args);
        }
        // (name, key, tile, level, currentTick, {min, max}, data): duration in [min, max], min >= 1.
        let a = Args { m: method, a: args };
        if self.call("gathering.tracker.has", &args[..2.min(args.len())])? == json!(true) {
            return Ok(NULL);
        }
        let range = a.v(5);
        let min = num(&range["min"]).unwrap_or(1).max(1);
        let max = num(&range["max"]).unwrap_or(min).max(min);
        // No draw for a fixed duration, matching the TS tracker.
        let duration = match max - min {
            0 => min,
            span => min + rng.int(((span + 1) as u64).min(1 << 32)) as i64,
        };
        let expiry = a.int(4)? + duration;
        let add = [
            a.v(0).clone(),
            a.v(1).clone(),
            a.v(2).clone(),
            a.v(3).clone(),
            json!(expiry),
            a.v(6).clone(),
            a.v(7).clone(),
        ];
        self.call("gathering.tracker.add", &add)
    }

    fn log(&mut self, level: &str, text: &str) {
        self.world
            .content
            .logs
            .push((level.to_string(), text.to_string()));
    }
}

impl WorldHost<'_, '_> {
    pub(crate) fn p(&mut self, id: u32) -> HostResult<&mut Player> {
        self.world
            .players
            .get_mut(&id)
            .ok_or_else(|| format!("no player {id}"))
    }

    pub(crate) fn live(&self, id: u32) -> HostResult<u32> {
        if self.world.players.contains_key(&id) {
            Ok(id)
        } else {
            Err(format!("no player {id}"))
        }
    }

    pub(crate) fn inv_dirty(&mut self, id: u32) {
        self.world.content.out(id).inventory = true;
    }

    pub(crate) fn queue(&mut self, id: u32) -> &mut QueueTaskSet<Json> {
        match &mut self.cycling {
            Some((p, q)) if *p == id => q,
            _ => &mut self.world.content.player(id).queue,
        }
    }

    /// The player whose queue holds `script`.
    fn queue_of(&mut self, script: u64) -> Option<&mut QueueTaskSet<Json>> {
        let holds = |q: &QueueTaskSet<Json>| q.tasks().iter().any(|t| t.script == script);
        if let Some((_, q)) = &mut self.cycling
            && holds(q)
        {
            return Some(q);
        }
        self.world
            .content
            .players
            .values_mut()
            .map(|p| &mut p.queue)
            .find(|q| holds(q))
    }

    /// Queue a `{ $script }` on a player. A handler's returned script uses this too.
    pub(crate) fn queue_script(&mut self, id: u32, priority: TaskPriority, script: u64) {
        self.queue(id).queue(priority, script);
    }

    /// `eventBus.emit`: subscribers by priority, then subscription order, as deferred calls.
    pub(crate) fn emit(&mut self, event: &str, payload: Json) {
        crate::events::emit(self.world, self.tick, event, payload);
    }

    pub(crate) fn set_varp(&mut self, id: u32, varp: i64, value: i64) -> HostResult<()> {
        let varp = u32::try_from(varp).map_err(|_| format!("bad varp {varp}"))?;
        let rules = &self.world.rules.items;
        let p = self.world.players.get_mut(&id).ok_or("no player")?;
        let previous = p.record.vars.varp(varp);
        p.record.vars.set_varp(rules, varp, value);
        if previous != value {
            self.emit(
                "varp:changed",
                json!({ "player": player_ref(id), "varpId": varp, "value": value, "previous": previous }),
            );
        }
        Ok(())
    }

    pub(crate) fn set_varbit(&mut self, id: u32, varbit: i64, value: i64) -> HostResult<()> {
        let varbit = u32::try_from(varbit).map_err(|_| format!("bad varbit {varbit}"))?;
        let rules = &self.world.rules.items;
        let p = self.world.players.get_mut(&id).ok_or("no player")?;
        p.record.vars.set_varbit(rules, varbit, value);
        Ok(())
    }

    pub(crate) fn skill_index(&self, skill: i64) -> HostResult<usize> {
        usize::try_from(skill)
            .ok()
            .filter(|&s| s < self.world.rules.items.skills.initial_xp.len())
            .ok_or_else(|| format!("unknown skill {skill}"))
    }

    fn skill_json(&self, id: u32, skill: usize) -> Json {
        let s = &self.world.players[&id].record.skills.skills[skill];
        json!({ "baseLevel": s.base, "boost": s.boost, "xp": s.xp as f64 / 10.0 })
    }

    /// Include committed but not yet acknowledged reward intents. Receipt totals
    /// remove already-applied XP, even when the journal acknowledgement was lost.
    fn projected_skill_json(&self, id: u32, skill: usize, extra: f64) -> HostResult<Json> {
        let tenths = |value: f64| -> HostResult<i64> {
            let n = (value * 10.0).round();
            if !value.is_finite() || value < 0.0 || n > kit_core::MAX_SAFE_INTEGER as f64 {
                return Err("Invalid projected XP".into());
            }
            Ok(n as i64)
        };
        let mut pending = tenths(extra)?;
        if let Some(state) = self.world.content.players.get(&id)
            && let Some(journal) = state.state.get(PENDING_XP_GRANTS)
        {
            let grants = journal.as_array().ok_or("Invalid pending XP journal")?;
            let mut keys = std::collections::BTreeSet::new();
            for grant in grants {
                let key = grant["key"]
                    .as_str()
                    .filter(|key| kit_core::bounded_key(key))
                    .ok_or("Invalid pending XP key")?;
                if !keys.insert(key) {
                    return Err("Duplicate pending XP keys".into());
                }
                let grant_skill = grant["skill"].as_u64().ok_or("Invalid pending XP skill")?;
                if grant_skill >= self.world.rules.items.skills.initial_xp.len() as u64 {
                    return Err("Invalid pending XP skill".into());
                }
                let amount = tenths(
                    grant["amount"]
                        .as_f64()
                        .ok_or("Invalid pending XP amount")?,
                )?;
                let original = if let Some(base) = grant.get("baseAmount") {
                    tenths(base.as_f64().ok_or("Invalid pending base XP")?)?
                } else {
                    amount
                };
                let source = grant["source"]
                    .as_str()
                    .filter(|s| matches!(*s, "skill" | "combat" | "quest" | "other"))
                    .ok_or("Invalid pending XP source")?;
                let cumulative = match grant.get("cumulative") {
                    None => false,
                    Some(Json::Bool(true)) => true,
                    _ => return Err("Invalid pending XP mode".into()),
                };
                if grant_skill != skill as u64 {
                    continue;
                }
                let map = if cumulative {
                    "skills.xpTotals"
                } else {
                    "skills.xpGrants"
                };
                let receipts = state
                    .props
                    .get(map)
                    .map(|value| value.as_object().ok_or("Invalid projected XP receipts"))
                    .transpose()?;
                let delivered = if let Some(receipt) = receipts.and_then(|m| m.get(key)) {
                    if receipt[0] != json!(skill) || receipt[2] != json!(source) {
                        return Err("Pending XP receipt binding differs".into());
                    }
                    let paid = receipt[1]
                        .as_i64()
                        .filter(|n| (0..=kit_core::MAX_SAFE_INTEGER).contains(n))
                        .ok_or("Invalid pending XP receipt")?;
                    let base = if let Some(base) = receipt.get(3) {
                        base.as_i64()
                            .filter(|n| (0..=kit_core::MAX_SAFE_INTEGER).contains(n))
                            .ok_or("Invalid original XP receipt")?
                    } else {
                        paid
                    };
                    if !cumulative && (paid != amount || base != original) {
                        return Err("Pending XP receipt amount differs".into());
                    }
                    if cumulative
                        && ((paid > amount && base < original)
                            || (paid < amount && base > original))
                    {
                        return Err("Pending XP totals disagree with receipt".into());
                    }
                    paid
                } else {
                    0
                };
                pending = pending
                    .checked_add((amount - delivered).max(0))
                    .ok_or("Projected XP overflow")?;
            }
        }
        let state = &self.world.players[&id].record.skills.skills[skill];
        let xp = state
            .xp
            .checked_add(pending)
            .ok_or("Projected XP overflow")?
            .min(self.world.rules.items.skills.max_xp.saturating_mul(10));
        Ok(
            json!({"baseLevel":self.world.rules.items.skills.level_for_xp(xp, false),
            "boost":state.boost,"xp":xp as f64 / 10.0}),
        )
    }

    fn add_xp(&mut self, id: u32, skill: usize, xp: f64, source: &str) -> HostResult<()> {
        let tenths = (xp * 10.0).round() as i64;
        self.add_xp_tenths(id, skill, tenths, source)
    }

    fn add_xp_tenths(
        &mut self,
        id: u32,
        skill: usize,
        tenths: i64,
        source: &str,
    ) -> HostResult<()> {
        crate::skills::award_xp(self.world, self.tick, id, skill, tenths, source)
    }

    pub(crate) fn hp_json(&self, id: u32) -> Json {
        let rules = &self.world.rules.items.skills;
        let s = &self.world.players[&id].record.skills;
        json!({ "current": s.hitpoints, "max": s.hp_max(rules) })
    }

    pub(crate) fn inv_add(
        &mut self,
        id: u32,
        item: i64,
        amount: i64,
        full: bool,
        state: Option<ItemState>,
    ) -> HostResult<i64> {
        let rules = &self.world.rules.items;
        let p = self.world.players.get_mut(&id).ok_or("no player")?;
        let added = p
            .record
            .inventory
            .add(rules, item, amount, full, state)
            .map_err(|_| "a stateful item is a single item".to_string())?;
        if added > 0 {
            self.inv_dirty(id);
        }
        Ok(added)
    }

    pub(crate) fn inv_set(
        &mut self,
        id: u32,
        slot: i64,
        item: i64,
        qty: i64,
        state: Option<ItemState>,
    ) -> HostResult<()> {
        self.p(id)?
            .record
            .inventory
            .set(slot, item, qty, state)
            .map_err(|_| "a stateful item is a single item".to_string())?;
        self.inv_dirty(id);
        Ok(())
    }

    pub(crate) fn chat(&mut self, id: u32, kind: &str, text: &str) {
        self.world.content.out(id).chat.push(ServerMessage::Chat {
            message_type: kind.to_string(),
            text: text.to_string(),
            from: None,
            prefix: None,
            player_id: None,
            chat_type: None,
            player_type: None,
        });
    }

    fn players_json(&self, include_disconnected: bool) -> Json {
        Json::Array(
            self.world
                .players
                .values()
                .filter(|p| include_disconnected || p.connected())
                .map(|p| player_ref(p.id))
                .collect(),
        )
    }

    pub(crate) fn npc_tile(&self, id: u32) -> Option<(i32, i32, i32)> {
        self.world
            .npc_world
            .npcs
            .get(&id)
            .map(|n| (n.actor.tile_x, n.actor.tile_y, n.actor.level))
    }

    /// NPCs within `radius` (Chebyshev) of a tile, by id.
    pub(crate) fn npcs_near(&self, x: i32, y: i32, level: i32, radius: i64) -> Vec<u32> {
        self.world
            .npc_world
            .npcs
            .iter()
            .filter(|(_, n)| {
                !n.dead
                    && n.actor.level == level
                    && i64::from((n.actor.tile_x - x).abs().max((n.actor.tile_y - y).abs()))
                        <= radius
            })
            .map(|(&id, _)| id)
            .collect()
    }

    // ---------------------------------------------------------------- dialogs

    /// `WidgetDialogHandler.openDialog`.
    fn open_dialog(&mut self, id: u32, r: &Json) {
        let dialog_id = trimmed(&r["id"]).unwrap_or_else(|| "dialog".into());
        let lines = dialog_lines(&r["lines"]);
        if lines.is_empty() {
            return;
        }
        let kind = r["kind"].as_str().unwrap_or("npc");
        let click = r["clickToContinue"] != json!(false);
        let close_on_continue = r["closeOnContinue"] != json!(false);
        let kind = match kind {
            k @ ("message" | "player" | "sprite" | "double_sprite") => k,
            _ => "npc",
        };
        let g = self.world.rules.ids.groups;
        let group = match kind {
            "message" => g.dialog_message,
            "player" => g.dialog_player,
            "sprite" => g.dialog_sprite,
            "double_sprite" => g.dialog_double_sprite,
            _ => g.dialog_npc,
        };
        let d = self.world.rules.ids.dialog.clone();
        let c = &mut self.world.content;
        c.close_dialog(id, None, None);
        let chat_dialog = matches!(kind, "npc" | "player");
        let mut o = OpenOptions::default();
        if kind != "sprite" {
            o.pre = Some(json!([{ "scriptId": d.open_script, "args": [] }]));
        }
        if chat_dialog {
            o.post = Some(DialogIds::scripts_for(&d.speaker_scripts, group));
        }
        let mut data = json!({
            "dialogId": dialog_id,
            "clickToContinue": click,
            "closeOnContinue": close_on_continue,
            "modal": r["modal"].as_bool().unwrap_or(true),
        });
        for k in [
            "npcId",
            "animationId",
            "itemId",
            "leftItemId",
            "rightItemId",
        ] {
            if !r[k].is_null() {
                data[k] = r[k].clone();
            }
        }
        c.open_chatbox_modal(id, group, data, o, kind == "sprite");
        let (resume_widget, resume_child) = match kind {
            "message" => (Some((group << 16) | d.message.cont), Some(d.message.cont)),
            "npc" | "player" => (Some((group << 16) | d.speaker.cont), Some(d.speaker.cont)),
            "sprite" => (Some(group << 16), Some(d.sprite.resume)),
            _ => (
                Some((group << 16) | d.double_sprite.cont),
                Some(d.double_sprite.cont),
            ),
        };
        let on_continue = if !click {
            Continue::None
        } else if let Some(f) = r["onContinue"].get("$fn").and_then(Json::as_u64) {
            Continue::Fn(f as FnId)
        } else if close_on_continue {
            Continue::Close
        } else {
            Continue::None
        };
        c.set_dialog(
            id,
            Dialog {
                serial: 0,
                id: dialog_id,
                group,
                resume_widget,
                resume_child,
                option_count: 0,
                on_select: None,
                on_continue,
                on_close: fn_of(&r["onClose"]),
            },
        );
        let text = lines.join("<br>");
        let continue_text = if click { "Click here to continue" } else { "" };
        let w = |c: &mut crate::host::ContentState, a: Json| c.widget(id, a);
        match kind {
            "message" => {
                let m = d.message;
                w(
                    c,
                    json!({ "action": "set_text", "uid": (group << 16) | m.text, "text": text }),
                );
                w(
                    c,
                    json!({ "action": "set_text", "uid": (group << 16) | m.cont, "text": continue_text }),
                );
            }
            "npc" | "player" => {
                let sp = d.speaker;
                let head = (group << 16) | sp.head;
                let name = if kind == "npc" {
                    &r["npcName"]
                } else {
                    &r["playerName"]
                };
                let title = trimmed(name)
                    .or_else(|| trimmed(&r["title"]))
                    .unwrap_or_default();
                if kind == "npc" {
                    if let Some(npc) = num(&r["npcId"]) {
                        w(
                            c,
                            json!({ "action": "set_npc_head", "uid": head, "npcId": npc }),
                        );
                    }
                } else {
                    w(c, json!({ "action": "set_player_head", "uid": head }));
                }
                let anim = num(&r["animationId"]).unwrap_or(sp.default_anim);
                w(
                    c,
                    json!({ "action": "set_animation", "uid": head, "animationId": anim }),
                );
                w(
                    c,
                    json!({ "action": "set_text", "uid": (group << 16) | sp.title, "text": title }),
                );
                w(
                    c,
                    json!({ "action": "set_text", "uid": (group << 16) | sp.text, "text": text }),
                );
                w(
                    c,
                    json!({ "action": "set_text", "uid": (group << 16) | sp.cont, "text": continue_text }),
                );
            }
            "sprite" => {
                let sd = d.sprite;
                if let Some(item) = num(&r["itemId"]).filter(|&i| i >= 0) {
                    let q = num(&r["itemQuantity"])
                        .map_or(1, |q| q.max(1))
                        .min(sd.max_quantity);
                    w(
                        c,
                        json!({ "action": "set_item", "uid": (group << 16) | sd.item, "itemId": item, "quantity": q }),
                    );
                }
                w(
                    c,
                    json!({ "action": "set_text", "uid": (group << 16) | sd.text, "text": text }),
                );
                if click {
                    c.out(id).widgets.push(WidgetSend::Script(Box::new(
                        ServerMessage::RunClientScript {
                            script_id: sd.continue_script,
                            args: vec![ScriptArg::Str("Click here to continue".into())],
                        },
                    )));
                    w(
                        c,
                        json!({ "action": "set_flags_range", "uid": group << 16, "fromSlot": 0, "toSlot": sd.resume, "flags": 1 }),
                    );
                }
            }
            _ => {
                let title = trimmed(&r["title"]);
                let body = title
                    .into_iter()
                    .chain(lines)
                    .collect::<Vec<_>>()
                    .join("<br>");
                let ds = d.double_sprite;
                for (k, comp) in [("leftItem", ds.left_item), ("rightItem", ds.right_item)] {
                    if let Some(item) = num(&r[format!("{k}Id")]).filter(|&i| i >= 0) {
                        let q = num(&r[format!("{k}Quantity")]).map_or(1, |q| q.max(1));
                        w(
                            c,
                            json!({ "action": "set_item", "uid": (group << 16) | comp, "itemId": item, "quantity": q }),
                        );
                    }
                }
                w(
                    c,
                    json!({ "action": "set_text", "uid": (group << 16) | ds.text, "text": body }),
                );
                w(
                    c,
                    json!({ "action": "set_text", "uid": (group << 16) | ds.cont, "text": continue_text }),
                );
            }
        }
    }

    /// `openDialogOptions`.
    pub(crate) fn open_options(&mut self, id: u32, r: &Json) {
        let Some(options) = r["options"].as_array().filter(|o| !o.is_empty()) else {
            return;
        };
        let d = self.world.rules.ids.dialog.clone();
        let options: Vec<String> = options
            .iter()
            .take(d.options.max)
            .map(|o| o.as_str().map_or_else(|| o.to_string(), str::to_string))
            .collect();
        let dialog_id = r["id"].as_str().unwrap_or("dialog").to_string();
        let title = r["title"]
            .as_str()
            .unwrap_or("Select an Option")
            .to_string();
        let options_group = self.world.rules.ids.groups.dialog_options;
        let dialog_mode = i64::from(self.world.rules.ids.varbits.dialog_mode);
        let c = &mut self.world.content;
        c.close_dialog(id, None, None);
        c.out(id).vars.push(ServerMessage::Varbit {
            varbit_id: dialog_mode,
            value: 1,
        });
        let o = OpenOptions {
            pre: Some(json!([{ "scriptId": d.open_script, "args": [] }])),
            post: Some(
                json!([{ "scriptId": d.options.script, "args": [title, options.join("|")] }]),
            ),
            ..OpenOptions::default()
        };
        c.open_chatbox_modal(
            id,
            options_group,
            json!({ "dialogId": dialog_id }),
            o,
            false,
        );
        c.widget(
            id,
            json!({ "action": "set_flags_range", "uid": (options_group << 16) | d.options.choices, "fromSlot": 1, "toSlot": options.len(), "flags": 1 }),
        );
        c.set_dialog(
            id,
            Dialog {
                serial: 0,
                id: dialog_id,
                group: options_group,
                resume_widget: Some((options_group << 16) | d.options.choices),
                resume_child: None,
                option_count: options.len() as i64,
                on_select: fn_of(&r["onSelect"]),
                on_continue: Continue::None,
                on_close: fn_of(&r["onClose"]),
            },
        );
    }

    // ---------------------------------------------------------------- player.*

    pub(crate) fn player_call(
        &mut self,
        method: &str,
        m: &str,
        id: u32,
        a: Args,
    ) -> HostResult<Json> {
        let rules = &self.world.rules.items;
        Ok(match m {
            "name" => json!(self.world.players[&id].name),
            "guest" => json!(self.world.players[&id].guest),
            "rank" => json!(self.world.players[&id].rank.as_str()),
            "accountKey" => json!(self.world.players[&id].account),
            "sessionIdentity" => {
                let generation = self
                    .world
                    .content
                    .player_session_generations
                    .get(&id)
                    .copied()
                    .unwrap_or(0);
                if generation == u64::MAX {
                    return Err("Player session identity exhausted".into());
                }
                json!(format!("{id}:{generation}"))
            }
            "gamemodeId" => json!(self.world.content.gamemode),

            "position.x" => json!(self.world.players[&id].actor.tile_x),
            "position.y" => json!(self.world.players[&id].actor.tile_y),
            "position.level" => json!(self.world.players[&id].actor.level),
            "position.worldViewId" => json!(self.world.content.player(id).world_view),
            "position.worldViewId=" => {
                self.world.content.set_world_view(id, a.int(0)?);
                NULL
            }
            "position.rotation" => json!(self.world.players[&id].actor.rot),
            "position.tile" => {
                let wv = self.world.content.player(id).world_view;
                let a = &self.world.players[&id].actor;
                json!({ "x": a.tile_x, "y": a.tile_y, "level": a.level, "worldViewId": wv })
            }

            "movement.canMove" => {
                let lock = self.world.content.player(id).lock;
                json!(lock.can_move() && !self.world.players[&id].locked)
            }
            "movement.canTeleport" => {
                let unlocked = self.world.content.player(id).lock.can_teleport();
                json!(unlocked && !self.world.ruleset.teleport_blocked(self.world, id))
            }
            "movement.isMovementLocked" => json!(!self.world.content.player(id).lock.can_move()),
            "movement.hasPath" => json!(self.world.players[&id].actor.has_path()),
            "movement.setPath" | "movement.setPathPreservingWalkDestination" => {
                let steps: Vec<(i32, i32)> = a
                    .v(0)
                    .as_array()
                    .ok_or_else(|| a.bad(0, "an array of tiles"))?
                    .iter()
                    .filter_map(|t| Some((num(&t["x"])? as i32, num(&t["y"])? as i32)))
                    .collect();
                let p = self.p(id)?;
                p.actor.set_path(&steps, a.bool(1));
                if m == "movement.setPath" {
                    p.walk_destination = None;
                }
                NULL
            }
            "movement.clearPath" => {
                self.p(id)?.actor.clear_path();
                NULL
            }
            "movement.getWalkDestination" => match self.world.players[&id].walk_destination {
                Some((x, y, run)) => json!({ "x": x, "y": y, "run": run }),
                None => NULL,
            },
            "movement.setWalkDestination" => {
                let (x, y) = (num(&a.v(0)["x"]), num(&a.v(0)["y"]));
                let (Some(x), Some(y)) = (x, y) else {
                    return Err(a.bad(0, "a tile"));
                };
                let run = a.bool(1);
                self.p(id)?.walk_destination = Some((x as i32, y as i32, run));
                NULL
            }
            "movement.clearWalkDestination" => {
                self.p(id)?.walk_destination = None;
                NULL
            }
            "movement.holdMovementUntil" => {
                let t = a.int(0)?.clamp(0, i64::from(u32::MAX)) as u32;
                self.p(id)?.actor.hold_movement_until(t);
                NULL
            }
            "movement.teleport" => {
                let (x, y) = (a.int(0)? as i32, a.int(1)? as i32);
                let level = a.opt_int(2)?.map(|l| l as i32);
                let travel_kind = crate::travel::kind(
                    (!a.v(3).is_null()).then(|| a.v(3)),
                    crate::travel::TravelKind::Scripted,
                )?;
                self.cp(id).travel_generations.note(travel_kind)?;
                self.teleport_player(id, x, y, level);
                NULL
            }
            "movement.wasTeleported" => json!(self.world.players[&id].actor.queue.teleported),
            "movement.setForcedOrientation" => {
                let rot = a.int(0)? as i32;
                self.p(id)?.face(rot);
                NULL
            }

            "runEnergy.units" => json!(self.world.players[&id].actor.run_energy),
            "runEnergy.setUnits" | "runEnergy.setPercent" | "runEnergy.adjustPercent" => {
                let max = kit_world::RUN_ENERGY_MAX;
                let p = self.p(id)?;
                let units = match m {
                    "runEnergy.setUnits" => a.int(0)?,
                    "runEnergy.setPercent" => (a.f64(0)? * 100.0) as i64,
                    _ => i64::from(p.actor.run_energy) + (a.f64(0)? * 100.0) as i64,
                };
                let units = units.clamp(0, i64::from(max)) as i32;
                if units != p.actor.run_energy {
                    p.energy_dirty = true;
                }
                p.actor.run_energy = units;
                if m == "runEnergy.adjustPercent" {
                    json!(units / 100)
                } else {
                    NULL
                }
            }
            "runEnergy.wantsToRun" => json!(self.world.players[&id].wants_to_run()),
            "runEnergy.resolveRequestedRun" => {
                json!(self.world.players[&id].resolve_run(a.bool(0)))
            }

            "vars.getVarp" => json!(self.world.players[&id].record.vars.varp(a.int(0)? as u32)),
            "vars.getVarbit" => {
                json!(
                    self.world.players[&id]
                        .record
                        .vars
                        .varbit(rules, a.int(0)? as u32)
                )
            }
            "vars.setVarp" => {
                self.set_varp(id, a.int(0)?, a.int(1)?)?;
                NULL
            }
            "vars.setVarbit" => {
                self.set_varbit(id, a.int(0)?, a.int(1)?)?;
                NULL
            }
            "vars.hasVarp" => {
                json!(
                    self.world.players[&id]
                        .record
                        .vars
                        .varps
                        .contains_key(&(a.int(0)? as u32))
                )
            }
            "vars.hasVarbit" => json!(
                self.world.players[&id]
                    .record
                    .vars
                    .has_varbit(a.int(0)? as u32)
            ),

            "inventory.entries" | "inventory.snapshot" => Json::Array(
                self.world.players[&id]
                    .record
                    .inventory
                    .slots
                    .iter()
                    .enumerate()
                    .map(|(i, s)| slot_json(i, s))
                    .collect(),
            ),
            "inventory.setSlot" => {
                let state = state_of(a.v(3))?;
                self.inv_set(id, a.int(0)?, a.int(1)?, a.int(2)?, state)?;
                NULL
            }
            "inventory.add" => {
                let o = a.v(2);
                let full = o["assureFullInsertion"] == json!(true);
                let added =
                    self.inv_add(id, a.int(0)?, a.int_or(1, 1)?, full, state_of(&o["state"])?)?;
                json!({ "completed": added })
            }
            "inventory.remove" => {
                let o = a.v(2);
                let full = o["assureFullRemoval"] == json!(true);
                let begin = num(&o["beginSlot"]).unwrap_or(0);
                let (item, amount) = (a.int(0)? as i32, a.int_or(1, 1)?);
                let removed = self
                    .p(id)?
                    .record
                    .inventory
                    .remove(item, amount, full, begin);
                if removed > 0 {
                    self.inv_dirty(id);
                }
                json!({ "completed": removed })
            }
            "inventory.has" => {
                json!(
                    self.world.players[&id]
                        .record
                        .inventory
                        .has(a.int(0)? as i32, a.int_or(1, 1)?)
                )
            }
            "inventory.count" => json!(
                self.world.players[&id]
                    .record
                    .inventory
                    .count(a.int(0)? as i32)
            ),
            "inventory.freeSlots" => json!(self.world.players[&id].record.inventory.free_slots()),
            "inventory.isFull" => json!(self.world.players[&id].record.inventory.free_slots() == 0),
            "inventory.markDirty" => {
                self.inv_dirty(id);
                NULL
            }

            "bank.getCapacity" => json!(self.world.players[&id].record.bank.capacity()),
            "bank.setCapacity" => {
                self.p(id)?.record.bank.set_capacity(a.int(0)?);
                NULL
            }
            "bank.getCurrentTab" => json!(self.world.players[&id].record.bank.get_current_tab()),
            "bank.setCurrentTab" => {
                self.p(id)?.record.bank.set_current_tab(a.int(0)?);
                NULL
            }
            "bank.getTabDisplayMode" => {
                json!(self.world.players[&id].record.bank.get_tab_display())
            }
            "bank.setTabDisplayMode" => {
                self.p(id)?.record.bank.set_tab_display(a.int(0)?);
                NULL
            }
            "bank.getCustomQuantity" => json!(self.world.players[&id].record.bank.custom_quantity),
            "bank.setCustomQuantity" => {
                self.p(id)?.record.bank.set_custom_quantity(a.int(0)?);
                NULL
            }
            "bank.getQuantityMode" => json!(self.world.players[&id].record.bank.quantity_mode),
            "bank.setQuantityMode" => {
                self.p(id)?.record.bank.set_quantity_mode(a.int(0)?);
                NULL
            }
            "bank.getInsertMode" => json!(self.world.players[&id].record.bank.insert_mode),
            "bank.setInsertMode" => {
                self.p(id)?.record.bank.insert_mode = a.bool(0);
                NULL
            }
            "bank.getPlaceholderMode" => {
                json!(self.world.players[&id].record.bank.placeholder_mode)
            }
            "bank.setPlaceholderMode" => {
                self.p(id)?.record.bank.placeholder_mode = a.bool(0);
                NULL
            }
            "bank.getWithdrawNotes" => json!(self.world.players[&id].record.bank.withdraw_notes),
            "bank.setWithdrawNotes" => {
                self.p(id)?.record.bank.withdraw_notes = a.bool(0);
                NULL
            }
            "bank.createTab" => json!(self.world.players[&id].record.bank.create_tab()),
            "bank.getServerSlotForClientSlot" => {
                json!(
                    self.world.players[&id]
                        .record
                        .bank
                        .client_to_server(a.int(0)?)
                )
            }
            "bank.entries" | "bank.snapshot" => Json::Array(
                self.world.players[&id]
                    .record
                    .bank
                    .slots
                    .iter()
                    .map(|s| {
                        let mut o = json!({ "itemId": s.item, "quantity": s.qty, "tab": s.tab,
                                            "placeholder": s.placeholder, "filler": s.filler });
                        if let Some(st) = state_json(&s.state) {
                            o["state"] = st;
                        }
                        o
                    })
                    .collect(),
            ),
            "bank.setEntry" => {
                let (index, e) = (a.int(0)?, a.v(1));
                let state = state_of(&e["state"])?;
                let p = self.p(id)?;
                let slot = p
                    .record
                    .bank
                    .slots
                    .get_mut(usize::try_from(index).unwrap_or(usize::MAX))
                    .ok_or_else(|| format!("bank slot {index} out of range"))?;
                slot.item = num(&e["itemId"]).unwrap_or(-1) as i32;
                slot.qty = num(&e["quantity"]).unwrap_or(0);
                slot.tab = num(&e["tab"]).unwrap_or(0);
                slot.placeholder = e["placeholder"] == json!(true);
                slot.filler = e["filler"] == json!(true);
                slot.state = state;
                NULL
            }

            "equipment.ids" => json!(self.world.players[&id].record.equipment.items),
            "equipment.ids=" => {
                let ids = a
                    .v(0)
                    .as_array()
                    .ok_or_else(|| a.bad(0, "an array"))?
                    .clone();
                let e = &mut self.p(id)?.record.equipment;
                for (slot, v) in ids.iter().enumerate().take(e.items.len()) {
                    let item = num(v).unwrap_or(-1) as i32;
                    if e.items[slot] != item {
                        e.items[slot] = item;
                        e.qty[slot] = i64::from(item > 0);
                        e.states[slot] = None;
                    }
                }
                self.p(id)?.appearance_changed = true;
                NULL
            }
            // Prayer effects are content rules; the engine keeps the active set.
            "statuses.active" => json!(self.world.content.player(id).prayers),
            "equipment.setSlot" => {
                let (slot, item) = (a.int(0)? as usize, a.int(1)? as i32);
                let e = &mut self.p(id)?.record.equipment;
                if slot >= e.items.len() {
                    return Err(a.bad(0, "an equipment slot"));
                }
                e.items[slot] = item;
                e.qty[slot] = i64::from(item > 0);
                e.states[slot] = None;
                NULL
            }
            "equipment.quantities=" => {
                let qty = a
                    .v(0)
                    .as_array()
                    .ok_or_else(|| a.bad(0, "an array"))?
                    .clone();
                let e = &mut self.p(id)?.record.equipment;
                for (slot, q) in qty.iter().enumerate().take(e.qty.len()) {
                    e.qty[slot] = num(q).unwrap_or(0);
                }
                NULL
            }
            "equipment.quantities" => json!(self.world.players[&id].record.equipment.qty),
            "equipment.hasEquipped" => {
                let e = &self.world.players[&id].record.equipment;
                let slot = a.int(0)? as usize;
                json!(e.items.get(slot).copied() == Some(a.int(1)? as i32))
            }
            "equipment.getCharges" => json!(
                self.world.players[&id]
                    .record
                    .equipment
                    .charges(a.int(0)? as i32)
            ),
            "equipment.setCharges" => {
                let (item, charges) = (a.int(0)? as i32, a.int(1)?);
                self.p(id)?.record.equipment.set_charges(item, charges);
                NULL
            }
            "equipment.getItemState" => {
                let e = &self.world.players[&id].record.equipment;
                e.states
                    .get(a.int(0)? as usize)
                    .and_then(state_json)
                    .unwrap_or(NULL)
            }
            "equipment.markDirty" | "appearance.markDirty" => {
                self.p(id)?.appearance_changed = true;
                NULL
            }
            "appearance.gender" => json!(self.world.players[&id].appearance.gender),
            "appearance.npcTypeId" => json!(self.world.players[&id].appearance.npc_type_id),
            "appearance.setNpcType" => {
                let value = a.v(0);
                let npc = if value.is_null() {
                    None
                } else {
                    let Some(n) = value.as_i64().filter(|n| (0..65535).contains(n)) else {
                        return Ok(json!(false));
                    };
                    let Some(t) = self
                        .data
                        .defs
                        .as_ref()
                        .and_then(|d| d.npcs().get(&(n as u32)))
                    else {
                        return Ok(json!(false));
                    };
                    if !t.transforms.is_empty()
                        || self
                            .world
                            .rules
                            .appearance_schema
                            .as_ref()
                            .is_some_and(|s| s.slots.is_empty())
                    {
                        return Ok(json!(false));
                    }
                    Some(n)
                };
                let p = self.p(id)?;
                if p.appearance.npc_type_id != npc {
                    p.appearance.npc_type_id = npc;
                    p.appearance_changed = true;
                }
                json!(true)
            }

            "skills.get" => {
                let s = self.skill_index(a.int(0)?)?;
                self.skill_json(id, s)
            }
            "skills.setBoost" | "skills.adjustBoost" => {
                let s = self.skill_index(a.int(0)?)?;
                let v = a.int(1)?;
                let rules = &self.world.rules.items.skills;
                let p = self.world.players.get_mut(&id).unwrap();
                if m == "skills.setBoost" {
                    p.record.skills.set_boost(rules, s, v);
                } else {
                    p.record.skills.adjust_boost(rules, s, v);
                }
                self.world.content.out(id).skills.insert(s);
                NULL
            }
            "skills.syncState" => {
                let s = self.skill_index(a.int(0)?)?;
                let rules = &self.world.rules.items.skills;
                json!({ "currentLevel": self.world.players[&id].record.skills.current_level(rules, s) })
            }
            "skills.combatLevel" => {
                self.p(id)?;
                json!(self.world.combat_level(&self.world.players[&id]))
            }
            "skills.hitpoints" => json!(self.world.players[&id].record.skills.hitpoints),
            "skills.setHitpoints" | "skills.heal" | "skills.overheal" => {
                let v = a.int(0)?;
                let rules = &self.world.rules.items.skills;
                let hp = rules.hitpoints;
                let s = &mut self.world.players.get_mut(&id).unwrap().record.skills;
                match m {
                    "skills.setHitpoints" => s.set_hp(rules, v),
                    "skills.heal" => {
                        s.heal(rules, v);
                    }
                    _ => {
                        s.overheal(rules, v, a.int(1)?);
                    }
                }
                self.world.content.out(id).skills.insert(hp);
                if m == "skills.setHitpoints" {
                    NULL
                } else {
                    self.hp_json(id)
                }
            }

            "resource.percent" => json!(self.world.players[&id].special_energy),
            "resource.units" => json!(self.world.players[&id].special_energy * 10),
            "resource.setPercent" => {
                self.p(id)?.special_energy = a.int(0)?.clamp(0, 100);
                NULL
            }
            "resource.consume" => {
                let cost = a.int(0)?;
                let p = self.p(id)?;
                let ok = p.special_energy >= cost;
                if ok {
                    p.special_energy -= cost;
                }
                json!(ok)
            }

            "combat.canAttack" => json!(self.world.content.player(id).lock.can_attack()),
            "combat.isAttacking" => json!(self.world.players[&id].npc_combat.is_some()),
            "combat.autoRetaliate" => json!(self.world.players[&id].combat_rules.auto_retaliate),

            "queue.weak" | "queue.standard" | "queue.strong" => {
                let priority = priority_of(&m["queue.".len()..]).unwrap();
                self.queue_script(id, priority, a.script(0)?);
                NULL
            }
            "queue.run" => {
                let priority = priority_of(a.v(1).as_str().unwrap_or("standard"))
                    .ok_or_else(|| a.bad(1, "a queue priority"))?;
                self.queue_script(id, priority, a.script(0)?);
                NULL
            }
            "queue.interruptWeak" => {
                self.queue(id).terminate_weak_tasks();
                NULL
            }

            "animation.queueOneShot" => {
                if let Some(seq) = a.opt_int(0)? {
                    let delay = a.int_or(1, 0)?;
                    let interruptible = a.v(2)["interruptible"] == json!(true);
                    self.p(id)?.queue_seq(seq, delay, interruptible);
                }
                NULL
            }
            "animation.clearPending" => {
                self.p(id)?.pending_seqs.clear();
                NULL
            }
            "interaction.reset" | "interaction.clearAll" => {
                self.p(id)?.clear_interaction();
                if m == "interaction.clearAll" {
                    let content = self.world.content.player(id);
                    let pending = content.approach.is_some()
                        || content.interaction.is_some()
                        || content.loc_spell.is_some();
                    content.approach = None;
                    content.interaction = None;
                    content.loc_spell = None;
                    self.world.content.jobs.retain(|_, job| !matches!(job,
                        crate::host::Job::Invoke {player:Some(owner), guard:crate::host::InvokeGuard::Interaction(_), ..} if *owner == id));
                    if pending {
                        self.p(id)?.actor.clear_path();
                    }
                }
                NULL
            }

            "locks.state" => json!(self.world.content.player(id).lock.as_str()),
            "locks.state=" => {
                let l = LockState::parse(a.str(0)?).ok_or_else(|| a.bad(0, "a LockState"))?;
                self.world.content.player(id).set_lock(l);
                NULL
            }
            "locks.acquire" => {
                let owner = if a.v(1).is_null() {
                    None
                } else {
                    let name = a.str(1)?;
                    if !kit_core::bounded_key(name) {
                        let max = kit_core::MAX_KEY_UNITS;
                        return Err(a.bad(
                            1,
                            &format!("a nonempty owner name of at most {max} characters"),
                        ));
                    }
                    Some(name.to_string())
                };
                let lock = LockState::parse(a.str(0)?).ok_or_else(|| a.bad(0, "a LockState"))?;
                if lock == kit_tasks::LockState::None
                    || self.world.content.player(id).lock != kit_tasks::LockState::None
                    || self.world.content.lock_serial >= kit_core::MAX_SAFE_INTEGER
                {
                    NULL
                } else {
                    self.world.content.lock_serial += 1;
                    let token = self.world.content.lock_serial;
                    let player = self.world.content.player(id);
                    player.lock = lock;
                    player.lock_owner = Some(token);
                    player.lock_owner_name = owner;
                    json!(token)
                }
            }
            "locks.owned" => {
                let owner = a.str(0)?;
                let player = self.world.content.player(id);
                if player.lock_owner_name.as_deref() == Some(owner) {
                    json!(player.lock_owner)
                } else {
                    NULL
                }
            }
            "locks.owns" | "locks.release" => {
                let token = a.int(0)?;
                let player = self.world.content.player(id);
                let owned = token > 0 && player.lock_owner == Some(token);
                if owned && m == "locks.release" {
                    player.set_lock(kit_tasks::LockState::None);
                }
                json!(owned)
            }
            "timers.remaining" => {
                json!(self.world.content.player(id).timers.get(a.str(0)?).copied())
            }
            "timers.has" => json!(self.world.content.player(id).timers.contains_key(a.str(0)?)),
            "timers.set" => {
                let (name, ticks) = (a.str(0)?.to_string(), a.int(1)?);
                self.world.content.player(id).timers.insert(name, ticks);
                NULL
            }
            "timers.remove" => {
                self.world.content.player(id).timers.remove(a.str(0)?);
                NULL
            }
            "timers.wake" => {
                self.world.content.player(id).tick_awake = true;
                NULL
            }

            "widgets.isOpen" => json!(self.world.content.is_open(id, a.int(0)?)),
            "widgets.open" => {
                let o = open_options(a.v(1));
                self.world.content.open(id, a.int(0)?, o);
                NULL
            }
            "widgets.close" | "widgets.closeAll" | "widgets.closeByTargetUid" => {
                let n = if m == "widgets.closeAll" {
                    None
                } else {
                    Some(a.int(0)?)
                };
                let o = if m == "widgets.closeAll" {
                    a.v(0)
                } else {
                    a.v(1)
                };
                let silent = o["silent"] == json!(true);
                let only_group = num(&o["groupId"]);
                let closed = self
                    .world
                    .content
                    .close_where(id, silent, |e| match (m, n) {
                        ("widgets.close", Some(g)) => e.group == g,
                        ("widgets.closeByTargetUid", Some(t)) => {
                            e.target == Some(t) && only_group.is_none_or(|g| e.group == g)
                        }
                        _ => true,
                    });
                Json::Array(closed.iter().map(|e| e.to_json()).collect())
            }
            "widgets.getByScope" => self
                .world
                .content
                .by_scope(id, a.str(0)?)
                .map_or(NULL, |e| e.to_json()),
            "widgets.triggerDialogAbort" => {
                self.world
                    .content
                    .widget(id, json!({ "action": "dialog_abort" }));
                NULL
            }
            "widgets.hasMenuOpen" => json!(self.world.content.has_modal(id)),
            "widgets.displayMode" => json!(self.world.content.player(id).display_mode),
            "widgets.displayMode=" => {
                self.world.content.player(id).display_mode = a.int(0)?;
                NULL
            }

            "state.get" => self
                .world
                .content
                .player(id)
                .state
                .get(a.str(0)?)
                .cloned()
                .unwrap_or(NULL),
            "state.set" => {
                let (k, v) = (a.str(0)?.to_string(), a.v(1).clone());
                self.world.content.player(id).state.insert(k, v);
                NULL
            }
            "state.has" => json!(self.world.content.player(id).state.contains_key(a.str(0)?)),
            "state.delete" => json!(
                self.world
                    .content
                    .player(id)
                    .state
                    .remove(a.str(0)?)
                    .is_some()
            ),

            _ => return self.player_view(method, m, id, a),
        })
    }

    // ---------------------------------------------------------------- npc.*

    fn npc_call(&mut self, method: &str, m: &str, id: u32, a: Args) -> HostResult<Json> {
        let meta = &self.world.npcs[&id];
        let (x, y, level) =
            self.npc_tile(id)
                .unwrap_or((meta.spawn.x, meta.spawn.y, meta.spawn.level));
        let content = self.world.content.npcs.get(&id);
        let wv = content.map_or(-1, |c| c.world_view);
        Ok(match m {
            "typeId" => json!(meta.spawn.type_id),
            "sourceKey" => content
                .and_then(|c| c.source_key.as_ref())
                .map_or(NULL, |key| json!(key)),
            "createdTick" => json!(content.map_or(0, |c| c.created_tick)),
            "lifetimeToken" => json!(format!(
                "{id}:{}",
                self.world
                    .content
                    .combat_lifetimes
                    .get(&kit_core::EntityRef::Npc(id))
                    .unwrap_or(&0)
            )),
            "movement.policy" => {
                json!(content.map_or_else(Default::default, |c| c.movement_policy))
            }
            "size" => json!(meta.spawn.size),
            "ownerPlayerId" => content.and_then(|c| c.owner).map_or(NULL, |o| json!(o)),
            "position.x" => json!(x),
            "position.y" => json!(y),
            "position.level" => json!(level),
            "position.worldViewId" => json!(wv),
            "position.tile" => json!({ "x": x, "y": y, "level": level, "worldViewId": wv }),
            "spawn.x" => json!(meta.spawn.x),
            "spawn.y" => json!(meta.spawn.y),
            "spawn.level" => json!(meta.spawn.level),
            "spawn.wanderRadius" => json!(meta.spawn.wander_radius),
            "hp.current" => json!(self.world.npc_hp(id)),
            "hp.max" => json!(meta.spawn.hp_max),
            "combat.isDying" => json!(self.world.npc_world.npcs.get(&id).is_none_or(|n| n.dead)),
            _ => return self.npc_view(method, m, id, a),
        })
    }

    // ---------------------------------------------------------------- services

    fn service(&mut self, method: &str, a: Args) -> HostResult<Json> {
        let tick = self.tick;
        Ok(match method {
            "world.tick" => json!(tick),
            "world.players" => self.players_json(a.v(0)["includeDisconnected"] == json!(true)),
            "world.gamemodeId" => json!(self.world.content.gamemode),
            "world.hasFlag" => json!(self.world.rules.world_has_flag(a.str(0)?)),
            "world.state.get" => {
                (self.world.content.world_state.get(a.str(0)?).cloned()).unwrap_or(NULL)
            }
            "world.state.set" => {
                let (k, v) = (a.str(0)?.to_string(), a.v(1).clone());
                self.world.content.world_state.insert(k, v);
                NULL
            }
            "world.state.has" => json!(self.world.content.world_state.contains_key(a.str(0)?)),
            "world.state.delete" => {
                json!(self.world.content.world_state.remove(a.str(0)?).is_some())
            }
            "world.player" => {
                let id = a.int(0)? as u32;
                if self.world.players.contains_key(&id) {
                    player_ref(id)
                } else {
                    NULL
                }
            }

            "log.debug" | "log.info" | "log.warn" | "log.error" | "log.notify" => {
                let text =
                    a.a.iter()
                        .map(|v| v.as_str().map_or_else(|| v.to_string(), str::to_string))
                        .collect::<Vec<_>>()
                        .join(" ");
                self.log(&method[4..], &text);
                NULL
            }

            "events.on" => {
                let (event, handler) = (a.str(0)?.to_string(), a.handle(1)?);
                let priority = a.int_or(2, 0)?;
                let c = &mut self.world.content;
                let id = c.next_id();
                c.subscriptions.push(crate::host::Subscription {
                    id,
                    event,
                    handler,
                    priority,
                });
                json!(id)
            }
            "events.off" => {
                let id = a.int(0)? as u32;
                self.world.content.subscriptions.retain(|s| s.id != id);
                NULL
            }
            "events.emit" => {
                self.emit(a.str(0)?, a.v(1).clone());
                NULL
            }

            "messages.game" => {
                let id = self.live(a.player(0)?)?;
                self.chat(id, "game", a.str(1)?);
                NULL
            }

            "vars.sendVarp" | "vars.queueVarp" => {
                let id = self.live(a.player(0)?)?;
                let (varp, value) = (a.int(1)?, a.int(2)?);
                if method == "vars.sendVarp" {
                    self.set_varp(id, varp, value)?;
                }
                self.world.content.out(id).vars.push(ServerMessage::Varp {
                    varp_id: varp,
                    value,
                });
                NULL
            }
            "vars.sendSaved" => {
                let id = self.live(a.player(0)?)?;
                let vars = &self.world.players[&id].record.vars;
                let msgs: Vec<ServerMessage> = vars
                    .varps
                    .iter()
                    .map(|(&k, &v)| ServerMessage::Varp {
                        varp_id: i64::from(k),
                        value: v,
                    })
                    .chain(vars.varbits.iter().map(|(&k, &v)| ServerMessage::Varbit {
                        varbit_id: i64::from(k),
                        value: v,
                    }))
                    .collect();
                self.world.content.out(id).vars.extend(msgs);
                NULL
            }
            "vars.sendVarbit" | "vars.queueVarbit" => {
                let id = self.live(a.player(0)?)?;
                let (varbit, value) = (a.int(1)?, a.int(2)?);
                if method == "vars.sendVarbit" {
                    self.set_varbit(id, varbit, value)?;
                }
                self.world.content.out(id).vars.push(ServerMessage::Varbit {
                    varbit_id: varbit,
                    value,
                });
                NULL
            }

            "skills.grantXpTotal" => {
                let id = self.live(a.player(0)?)?;
                let skill = self.skill_index(a.int(1)?)?;
                let total = a.f64(2)?;
                let tenths = (total * 10.0).round();
                if !total.is_finite() || total < 0.0 || tenths > kit_core::MAX_SAFE_INTEGER as f64 {
                    return Err("Invalid cumulative XP total".into());
                }
                let tenths = tenths as i64;
                let base = if let Some(value) = a.v(3).get("baseXp") {
                    value.as_f64().ok_or("Invalid base XP total")?
                } else {
                    total
                };
                let base_tenths = (base * 10.0).round();
                if !base.is_finite()
                    || base < 0.0
                    || base_tenths > kit_core::MAX_SAFE_INTEGER as f64
                {
                    return Err("Invalid base XP total".into());
                }
                let base_tenths = base_tenths as i64;
                let key = a.v(3)["grantKey"]
                    .as_str()
                    .ok_or("XP total key must be a string")?;
                if !kit_core::bounded_key(key) {
                    return Err("Invalid XP total key".into());
                }
                let source = a.v(3)["source"].as_str().unwrap_or("skill").to_string();
                let mut seen = false;
                let mut previous_base = 0;
                let mut had_base = false;
                let previous = if let Some(totals) = self.cp(id).props.get("skills.xpTotals") {
                    let totals = totals
                        .as_object()
                        .ok_or("Invalid saved XP total receipts")?;
                    if let Some(receipt) = totals.get(key) {
                        seen = true;
                        if receipt[0] != json!(skill) || receipt[2] != json!(source) {
                            return Err("XP total key belongs to another skill or source".into());
                        }
                        let previous = receipt[1]
                            .as_i64()
                            .filter(|n| (0..=kit_core::MAX_SAFE_INTEGER).contains(n))
                            .ok_or("Invalid saved XP total")?;
                        had_base = receipt.get(3).is_some();
                        previous_base = if had_base {
                            receipt[3]
                                .as_i64()
                                .filter(|n| (0..=kit_core::MAX_SAFE_INTEGER).contains(n))
                                .ok_or("Invalid saved base XP total")?
                        } else {
                            previous
                        };
                        previous
                    } else {
                        0
                    }
                } else {
                    0
                };
                if seen && tenths <= previous && base_tenths <= previous_base {
                    return Ok(Json::Null);
                }
                if tenths < previous || base_tenths < previous_base {
                    return Err("XP original and adjusted totals must advance together".into());
                }
                let delta = tenths - previous;
                if self.world.players[&id].record.skills.skills[skill]
                    .xp
                    .checked_add(delta)
                    .is_none()
                {
                    return Err("XP total would overflow".into());
                }
                if delta > 0 {
                    self.add_xp_tenths(id, skill, delta, &source)?;
                }
                self.cp(id)
                    .props
                    .entry("skills.xpTotals".into())
                    .or_insert_with(|| json!({}))
                    .as_object_mut()
                    .expect("XP totals validated above")
                    .insert(
                        key.to_string(),
                        if had_base || base_tenths != tenths {
                            json!([skill, tenths, source, base_tenths])
                        } else {
                            json!([skill, tenths, source])
                        },
                    );
                NULL
            }
            "skills.addXp" => {
                let id = self.live(a.player(0)?)?;
                let skill = self.skill_index(a.int(1)?)?;
                let source = a.v(3)["source"].as_str().unwrap_or("skill").to_string();
                let xp = a.f64(2)?;
                let grant = if let Some(key) = a.v(3).get("grantKey") {
                    let key = key.as_str().ok_or("XP grant key must be a string")?;
                    if !kit_core::bounded_key(key) {
                        return Err("Invalid XP grant key".into());
                    }
                    let tenths = (xp * 10.0).round();
                    if !xp.is_finite() || xp < 0.0 || tenths >= i64::MAX as f64 {
                        return Err("Invalid XP grant amount".into());
                    }
                    let base_tenths = if let Some(value) = a.v(3).get("baseXp") {
                        let base = value.as_f64().ok_or("Invalid base XP grant")?;
                        let n = (base * 10.0).round();
                        if !base.is_finite() || base < 0.0 || n > kit_core::MAX_SAFE_INTEGER as f64
                        {
                            return Err("Invalid base XP grant".into());
                        }
                        n as i64
                    } else {
                        tenths as i64
                    };
                    let receipt = if base_tenths != tenths as i64 {
                        json!([skill, tenths as i64, source, base_tenths])
                    } else {
                        json!([skill, tenths as i64, source])
                    };
                    if let Some(receipts) = self.cp(id).props.get("skills.xpGrants") {
                        let receipts = receipts
                            .as_object()
                            .ok_or("Invalid saved XP grant receipts")?;
                        if let Some(previous) = receipts.get(key) {
                            if previous != &receipt {
                                return Err(
                                    "XP grant key was already used for a different reward".into()
                                );
                            }
                            return Ok(Json::Null);
                        }
                    }
                    if self.world.players[&id].record.skills.skills[skill]
                        .xp
                        .checked_add(tenths as i64)
                        .is_none()
                    {
                        return Err("XP grant amount would overflow".into());
                    }
                    Some((key.to_string(), receipt))
                } else {
                    None
                };
                // Skill and amount are validated before mutation. add_xp cannot
                // call content synchronously: its events are deferred. The XP and
                // receipt therefore enter the same authoritative tick/save.
                self.add_xp(id, skill, xp, &source)?;
                if let Some((key, receipt)) = grant {
                    self.cp(id)
                        .props
                        .entry("skills.xpGrants".into())
                        .or_insert_with(|| json!({}))
                        .as_object_mut()
                        .expect("XP receipt map validated above")
                        .insert(key, receipt);
                }
                NULL
            }
            "skills.projected" => {
                let id = self.live(a.player(0)?)?;
                let skill = self.skill_index(a.int(1)?)?;
                let extra = if a.v(2).is_null() {
                    0.0
                } else {
                    a.v(2).as_f64().ok_or("Invalid projected XP")?
                };
                return self.projected_skill_json(id, skill, extra);
            }
            "skills.get" => {
                let id = self.live(a.player(0)?)?;
                let skill = self.skill_index(a.int(1)?)?;
                self.skill_json(id, skill)
            }

            "data.objsWithParam" => {
                let param = u32::try_from(a.int(0)?)
                    .ok()
                    .filter(|id| *id <= 0xff_ffff)
                    .ok_or("Invalid cache param ID")?;
                let expected = match a.v(1) {
                    Json::Null => None,
                    Json::String(value) => Some(kit_cache::Param::Str(value.clone())),
                    Json::Number(value) => Some(kit_cache::Param::Int(
                        value
                            .as_i64()
                            .and_then(|n| i32::try_from(n).ok())
                            .ok_or("Invalid cache param value")?,
                    )),
                    _ => return Err("Invalid cache param value".into()),
                };
                match &self.data.defs {
                    None => json!([]),
                    Some(defs) => {
                        json!(
                            defs.objs()
                                .iter()
                                .filter(|(_, obj)| obj.params.get(&param).is_some_and(|value| {
                                    expected.as_ref().is_none_or(|expected| value == expected)
                                }))
                                .map(|(id, _)| *id)
                                .collect::<Vec<_>>()
                        )
                    }
                }
            }
            "data.obj" | "data.objs.load" => self.data.obj(a.int(0)?),
            "data.loc" | "data.locs.load" => self.data.loc(a.int(0)?),
            "data.npcs.load" => {
                let id = a.int(0)?;
                if let Some(t) = self.world.rules.npc_ops.get(&id) {
                    let transforms = (!t.transforms.is_empty()).then(|| json!(t.transforms));
                    return Ok(
                        json!({ "id": id, "name": t.name, "size": t.size, "actions": t.actions,
                                      "transforms": transforms, "transformVarbit": t.transform_varbit,
                                      "transformVarp": t.transform_varp }),
                    );
                }
                match self.world.rules.npc_types.get(&id) {
                    Some(t) => {
                        json!({ "id": id, "name": NULL, "actions": t.options, "transforms": NULL,
                                       "transformVarbit": -1, "transformVarp": -1 })
                    }
                    None => NULL,
                }
            }
            "data.enums.load" => self.data.config("enum", a.int(0)?),
            "data.structs.load" => self.data.config("struct", a.int(0)?),
            "data.db.getRows" => {
                let table = u32::try_from(a.int(0)?).map_err(|_| "Invalid database table")?;
                match &self.data.defs {
                    None => json!([]),
                    Some(defs) => json!(defs.db_rows().map_err(|e| e.to_string())?.iter()
                        .filter(|(_, row)| row.table == Some(table))
                        .map(|(id, row)| json!({"id": id, "table": table, "columns": row.columns}))
                        .collect::<Vec<_>>()),
                }
            }
            "data.db.getTables" => match &self.data.defs {
                None => json!([]),
                Some(defs) => json!(
                    defs.db_tables()
                        .map_err(|e| e.to_string())?
                        .iter()
                        .map(|(id, table)| json!({"id": id, "columns": table.columns}))
                        .collect::<Vec<_>>()
                ),
            },
            "data.packFile" => self.data.files.get(a.str(0)?).map_or(NULL, |f| json!(f)),
            "data.item" => {
                let id = a.int(0)?;
                let obj = self.data.obj(id);
                match self.world.rules.items.items.get(&(id as i32)) {
                    Some(d) => {
                        json!({ "id": id, "name": obj["name"], "stackable": d.stackable, "noted": d.noted,
                                       "bankStateStackable": d.bank_state_stackable,
                                       "noteId": if d.note_link >= 0 { json!(d.note_link) } else { NULL },
                                       "value": obj["price"], "standAnim": -1, "walkAnim": -1, "runAnim": -1, "blockAnim": -1 })
                    }
                    None => match self.data.custom_item(id).cloned() {
                        Some(def) => {
                            let d = &def["itemDef"];
                            let stackable = d["stackable"]
                                .as_bool()
                                .unwrap_or(obj["stackability"] == json!(1));
                            json!({ "id": id, "name": obj["name"], "stackable": stackable, "noted": false,
                                    "noteId": NULL, "value": if d["value"].is_null() { obj["price"].clone() } else { d["value"].clone() },
                                    "standAnim": -1, "walkAnim": -1, "runAnim": -1, "blockAnim": -1 })
                        }
                        None => NULL,
                    },
                }
            }

            "inventory.items" => {
                let id = self.live(a.player(0)?)?;
                self.player_call(
                    "player.inventory.entries",
                    "inventory.entries",
                    id,
                    a.shift(),
                )?
            }
            "inventory.add" => {
                let id = self.live(a.player(0)?)?;
                let (item, qty) = (a.int(1)?, a.int(2)?);
                let before: Vec<i64> = self.world.players[&id]
                    .record
                    .inventory
                    .slots
                    .iter()
                    .map(|s| s.qty)
                    .collect();
                let added = self.inv_add(id, item, qty, false, state_of(a.v(3))?)?;
                let slot = self.world.players[&id]
                    .record
                    .inventory
                    .slots
                    .iter()
                    .zip(before)
                    .position(|(s, b)| s.item == item as i32 && s.qty != b);
                json!({ "slot": slot.map_or(-1, |s| s as i64), "added": added })
            }
            "inventory.commit" => {
                let id = self.live(a.player(0)?)?;
                let Ok(plan) = serde_json::from_value::<crate::payment::Plan>(a.v(1).clone())
                else {
                    return Ok(json!(false));
                };
                json!(crate::payment::apply(self.world, id, plan))
            }
            "inventory.setSlot" => {
                let id = self.live(a.player(0)?)?;
                self.inv_set(id, a.int(1)?, a.int(2)?, a.int(3)?, state_of(a.v(4))?)?;
                NULL
            }
            "inventory.consumeSlot" => {
                let id = self.live(a.player(0)?)?;
                let slot = a.int(1)?;
                let s = self.world.players[&id]
                    .record
                    .inventory
                    .slots
                    .get(slot as usize)
                    .cloned();
                match s.filter(|s| !s.is_free()) {
                    Some(s) => {
                        let remaining = s.qty - 1;
                        // Metadata belongs to the physical item, not the empty
                        // slot left when its final unit is consumed.
                        let state = if remaining > 0 { s.state } else { None };
                        self.inv_set(id, slot, i64::from(s.item), remaining, state)?;
                        json!(true)
                    }
                    None => json!(false),
                }
            }
            "inventory.has" => {
                let id = self.live(a.player(0)?)?;
                json!(
                    self.world.players[&id]
                        .record
                        .inventory
                        .has(a.int(1)? as i32, 1)
                )
            }
            "inventory.findSlot" => {
                let id = self.live(a.player(0)?)?;
                let item = a.int(1)? as i32;
                self.world.players[&id]
                    .record
                    .inventory
                    .slots
                    .iter()
                    .position(|s| s.item == item && s.qty > 0)
                    .map_or(NULL, |s| json!(s))
            }
            "inventory.hasFreeSlot" => {
                let id = self.live(a.player(0)?)?;
                json!(self.world.players[&id].record.inventory.free_slots() > 0)
            }
            "inventory.canStore" => {
                let id = self.live(a.player(0)?)?;
                json!(
                    self.world.players[&id]
                        .record
                        .inventory
                        .can_store(&self.world.rules.items, a.int(1)? as i32)
                )
            }
            "inventory.carriedItemIds" => {
                let id = self.live(a.player(0)?)?;
                let r = &self.world.players[&id].record;
                let inv = r
                    .inventory
                    .slots
                    .iter()
                    .filter(|s| !s.is_free())
                    .map(|s| s.item);
                let worn = r.equipment.items.iter().copied().filter(|&i| i > 0);
                json!(inv.chain(worn).collect::<Vec<_>>())
            }
            "inventory.takeItems" => {
                let id = self.live(a.player(0)?)?;
                let stacks: Vec<(i32, i64)> = a
                    .v(1)
                    .as_array()
                    .ok_or_else(|| a.bad(1, "an array"))?
                    .iter()
                    .map(|s| {
                        (
                            num(&s["itemId"]).unwrap_or(-1) as i32,
                            num(&s["quantity"]).unwrap_or(0),
                        )
                    })
                    .collect();
                let inv = &self.world.players[&id].record.inventory;
                if !stacks.iter().all(|&(item, q)| inv.has(item, q)) {
                    return Ok(json!({ "ok": false, "removed": {} }));
                }
                let before = inv.slots.clone();
                let p = self.p(id)?;
                for &(item, q) in &stacks {
                    p.record.inventory.remove(item, q, true, 0);
                }
                let removed: serde_json::Map<String, Json> = before
                    .iter()
                    .zip(&p.record.inventory.slots)
                    .enumerate()
                    .filter(|(_, (b, n))| b.qty != n.qty || b.item != n.item)
                    .map(|(i, (b, n))| {
                        let q = if n.item == b.item {
                            b.qty - n.qty
                        } else {
                            b.qty
                        };
                        (i.to_string(), json!({ "itemId": b.item, "quantity": q }))
                    })
                    .collect();
                self.inv_dirty(id);
                json!({ "ok": true, "removed": removed })
            }
            "inventory.sync" | "inventory.syncNow" => {
                let id = self.live(a.player(0)?)?;
                self.inv_dirty(id);
                NULL
            }

            "equipment.ids" => {
                let id = self.live(a.player(0)?)?;
                json!(self.world.players[&id].record.equipment.items)
            }
            "equipment.item" => {
                let id = self.live(a.player(0)?)?;
                json!(
                    self.world.players[&id]
                        .record
                        .equipment
                        .items
                        .get(a.int(1)? as usize)
                        .copied()
                        .unwrap_or(-1)
                )
            }
            "equipment.unequip" => {
                let id = self.live(a.player(0)?)?;
                let slot = a.int(1)? as usize;
                let rules = &self.world.rules.items;
                let p = self.world.players.get_mut(&id).unwrap();
                let r = &mut p.record;
                let ok = slot < r.equipment.items.len()
                    && r.equipment.unequip(&mut r.inventory, rules, slot);
                if ok {
                    p.appearance_changed = true;
                    self.inv_dirty(id);
                }
                json!(ok)
            }

            "animation.playerSeq" | "animation.playerSeqNow" => {
                let id = self.live(a.player(0)?)?;
                let seq = a.int(1)?;
                let delay = if method == "animation.playerSeq" {
                    a.int_or(2, 0)?
                } else {
                    0
                };
                self.p(id)?.queue_seq(seq, delay, false);
                NULL
            }
            "animation.stopPlayer" => {
                let id = self.live(a.player(0)?)?;
                self.p(id)?.stop_animation();
                NULL
            }

            "sound.play" => {
                let id = self.live(a.player(0)?)?;
                let o = a.v(2);
                let msg = ServerMessage::Sound {
                    sound_id: a.int(1)?,
                    x: None,
                    y: None,
                    level: None,
                    loops: num(&o["loops"]),
                    delay: num(&o["delay"]),
                    radius: num(&o["radius"]),
                    attenuation: None,
                };
                self.world.content.out(id).misc.push(("sound", msg));
                NULL
            }
            "sound.jingle" => {
                let id = self.live(a.player(0)?)?;
                let msg = ServerMessage::PlayJingle {
                    jingle_id: a.int(1)?,
                    delay: a.opt_int(2)?,
                };
                self.world.content.out(id).misc.push(("jingle", msg));
                NULL
            }
            "sound.song" => {
                let id = self.live(a.player(0)?)?;
                let msg = ServerMessage::PlaySong {
                    track_id: a.int(1)?,
                    fade_out_delay: None,
                    fade_out_duration: None,
                    fade_in_delay: None,
                    fade_in_duration: None,
                };
                self.world.content.out(id).misc.push(("song", msg));
                NULL
            }

            "dialog.open" => {
                let id = self.live(a.player(0)?)?;
                self.open_dialog(id, a.v(1));
                NULL
            }
            "dialog.options" => {
                let id = self.live(a.player(0)?)?;
                self.open_options(id, a.v(1));
                NULL
            }
            "dialog.close" => {
                let id = self.live(a.player(0)?)?;
                self.world.content.close_dialog(id, a.v(1).as_str(), None);
                NULL
            }
            "dialog.closeModal" => {
                let id = self.live(a.player(0)?)?;
                self.world.content.close_modal(id, false);
                NULL
            }
            "dialog.openSubInterface" => {
                let id = self.live(a.player(0)?)?;
                let mut o = open_options(a.v(4));
                o.target = Some(a.int(1)?);
                o.kind = Some(a.int_or(3, 1)?);
                let group = a.int(2)?;
                // A modal mount replaces the open modal, as TS `openSubInterface`.
                if o.modal.unwrap_or(o.kind == Some(0)) {
                    let c = &mut self.world.content;
                    let closed = c.close_where(id, false, |e| {
                        (e.modal || e.scope.as_deref() == Some("modal")) && e.group != group
                    });
                    for e in closed {
                        c.close_hooks(id, e.group, &e.data);
                    }
                }
                self.world.content.open(id, group, o);
                NULL
            }
            "dialog.closeSubInterface" => {
                let id = self.live(a.player(0)?)?;
                let (target, group) = (a.int(1)?, a.opt_int(2)?);
                self.world.content.close_where(id, false, |e| {
                    e.target == Some(target) && group.is_none_or(|g| e.group == g)
                });
                NULL
            }
            "dialog.setMinimapState" => {
                let id = self.live(a.player(0)?)?;
                let state = a.int(1)?;
                self.cp(id).minimap.legacy(state);
                crate::minimap::publish(self.world, id, false);
                NULL
            }
            "dialog.getMinimapState" => {
                let id = self.live(a.player(0)?)?;
                json!(self.cp(id).minimap.current())
            }
            "dialog.claimMinimapState" => {
                let id = self.live(a.player(0)?)?;
                let key = a.str(1)?;
                let state = a.int(2)?;
                let priority =
                    i32::try_from(a.int_or(3, 0)?).map_err(|_| "Invalid minimap priority")?;
                let generation = self
                    .world
                    .content
                    .player_session_generations
                    .get(&id)
                    .copied()
                    .unwrap_or(0);
                if generation == u64::MAX {
                    return Err("Player session identity exhausted".into());
                }
                let token = self.cp(id).minimap.claim(
                    key,
                    state,
                    priority,
                    &format!("{id}:{generation}"),
                )?;
                crate::minimap::publish(self.world, id, false);
                json!(token)
            }
            "dialog.releaseMinimapState" => {
                let id = self.live(a.player(0)?)?;
                let released = self.cp(id).minimap.release(a.str(1)?, a.str(2)?);
                if released {
                    crate::minimap::publish(self.world, id, false);
                }
                json!(released)
            }

            "interfaces.openModal" => {
                let id = self.live(a.player(0)?)?;
                let o = open_options(a.v(3));
                self.world
                    .content
                    .open_modal(id, a.int(1)?, a.v(2).clone(), o);
                NULL
            }
            "interfaces.openRoot" => {
                let id = self.live(a.player(0)?)?;
                self.world.content.open_root(id, a.int(1)?);
                NULL
            }
            "interfaces.closeModal" => {
                let id = self.live(a.player(0)?)?;
                self.world.content.close_modal(id, a.bool(1));
                NULL
            }
            "interfaces.currentModal"
            | "interfaces.currentChatboxModal"
            | "interfaces.chatboxModalData"
            | "interfaces.isModalOpen"
            | "interfaces.isChatboxModalOpen" => {
                let id = self.live(a.player(0)?)?;
                let scope = if method.contains("hatbox") {
                    "chatbox_modal"
                } else {
                    "modal"
                };
                let e = self.world.content.by_scope(id, scope);
                match method {
                    "interfaces.chatboxModalData" => e.map_or(NULL, |e| e.data),
                    "interfaces.isModalOpen" | "interfaces.isChatboxModalOpen" => {
                        json!(e.is_some_and(|e| Some(e.group) == a.opt_int(1).ok().flatten()))
                    }
                    _ => e.map_or(NULL, |e| json!(e.group)),
                }
            }
            "interfaces.currentSidemodal" => {
                let id = self.live(a.player(0)?)?;
                self.world
                    .content
                    .by_scope(id, "sidemodal")
                    .map_or(NULL, |e| json!(e.group))
            }
            "interfaces.openChatboxModal" => {
                let id = self.live(a.player(0)?)?;
                let o = open_options(a.v(3));
                let skip = a.v(3)["skipChatmodalUnclamp"] == json!(true);
                self.world
                    .content
                    .open_chatbox_modal(id, a.int(1)?, a.v(2).clone(), o, skip);
                NULL
            }
            "interfaces.closeChatboxModal" => {
                let id = self.live(a.player(0)?)?;
                self.world.content.close_chatbox_modal(id, a.bool(1));
                NULL
            }
            "interfaces.focusTab" => {
                let id = self.live(a.player(0)?)?;
                self.world.content.widget(
                    id,
                    json!({ "action": "run_script", "scriptId": self.world.rules.ids.scripts.focus_tab, "args": [a.int(1)?] }),
                );
                NULL
            }
            "interfaces.runScript" => {
                let id = self.live(a.player(0)?)?;
                let args = a.v(2).as_array().cloned().unwrap_or_default();
                self.world.content.widget(
                    id,
                    json!({ "action": "run_script", "scriptId": a.int(1)?, "args": args }),
                );
                NULL
            }
            "interfaces.setVarbit" => {
                let id = self.live(a.player(0)?)?;
                self.world.content.widget(
                    id,
                    json!({ "action": "set_varbit", "varbitId": a.int(1)?, "value": a.int(2)? }),
                );
                NULL
            }
            "interfaces.setWidgetFlags" => {
                let id = self.live(a.player(0)?)?;
                self.world.content.widget(
                    id,
                    json!({ "action": "set_flags_range", "uid": a.int(1)?,
                    "fromSlot": a.int(2)?, "toSlot": a.int(3)?, "flags": a.int(4)? }),
                );
                NULL
            }
            "interfaces.setWidgetText" => {
                let id = self.live(a.player(0)?)?;
                self.world.content.widget(
                    id,
                    json!({ "action": "set_text", "uid": a.int(1)?, "text": a.str(2)? }),
                );
                NULL
            }
            "interfaces.onClose" | "interfaces.onOpen" => {
                let (group, f) = (a.int(0)?, a.handle(1)?);
                let c = &mut self.world.content;
                let hooks = if method == "interfaces.onOpen" {
                    &mut c.open_hooks
                } else {
                    &mut c.close_hooks
                };
                hooks.entry(group).or_default().push(f);
                NULL
            }
            "interfaces.triggerCloseHooks" => {
                let id = self.live(a.player(0)?)?;
                for e in a.v(1).as_array().cloned().unwrap_or_default() {
                    let group = num(&e["groupId"]).ok_or_else(|| a.bad(1, "widget entries"))?;
                    self.world.content.close_hooks(id, group, &e["data"]);
                }
                NULL
            }
            "interfaces.queueWidgetEvent" => {
                let id = self.live(a.player(0)?)?;
                let action = a.v(1).clone();
                if action["action"].as_str().is_none() {
                    return Err(a.bad(1, "a widget action"));
                }
                self.world.content.raw_widget(id, action);
                NULL
            }
            "interfaces.queueClientScript" => {
                let id = self.live(a.player(0)?)?;
                let msg = ServerMessage::RunClientScript {
                    script_id: a.int(1)?,
                    args: script_args(&Json::from(a.a.get(2..).unwrap_or(&[]))),
                };
                self.world
                    .content
                    .out(id)
                    .widgets
                    .push(WidgetSend::Script(Box::new(msg)));
                NULL
            }
            "interfaces.isGroupOpen" => {
                let id = self.live(a.player(0)?)?;
                json!(self.world.content.is_open(id, a.int(1)?))
            }

            "viewport.rootInterfaceId" => json!(self.world.rules.ids.gameframe.root(a.int(0)?)),
            "viewport.mainmodalUid" => {
                json!(self.world.rules.ids.gameframe.uid("mainmodal", a.int(0)?))
            }
            "viewport.sidemodalUid" => {
                json!(self.world.rules.ids.gameframe.uid("sidemodal", a.int(0)?))
            }

            "movement.teleport" => {
                let id = self.live(a.player(0)?)?;
                let args = [
                    json!(id),
                    a.v(1).clone(),
                    a.v(2).clone(),
                    a.v(3).clone(),
                    a.v(5).clone(),
                ];
                self.player_call(
                    "player.movement.teleport",
                    "movement.teleport",
                    id,
                    Args {
                        m: method,
                        a: &args[1..],
                    },
                )?
            }

            "scheduler.after" | "scheduler.repeat" | "scheduler.at" => {
                let (when, repeat, f, owner) = match method {
                    "scheduler.after" => {
                        (tick as i64 + a.int(0)?.max(0), None, a.handle(1)?, a.v(2))
                    }
                    "scheduler.repeat" => (
                        tick as i64 + a.int(0)?.max(0),
                        Some(a.int(1)?),
                        a.handle(2)?,
                        a.v(3),
                    ),
                    _ => (a.int(0)?, a.opt_int(2)?, a.handle(1)?, a.v(3)),
                };
                let owner = match (owner["kind"].as_str(), &owner["id"]) {
                    (Some("player"), id) => num(id).map(|i| Owner::Player(i as u32)),
                    (Some("npc"), id) => num(id).map(|i| Owner::Npc(i as u32)),
                    (Some("quest"), id) => id.as_str().map(|s| Owner::Quest(s.to_string())),
                    _ => None,
                };
                let c = &mut self.world.content;
                let job = c.job(crate::host::Job::Callback(f));
                json!(c.scheduler.schedule_at(when, job, repeat, owner))
            }
            "scheduler.cancel" => {
                self.world.content.scheduler.cancel(a.int(0)? as u64);
                NULL
            }

            "scripts.run" => {
                let id = self.live(a.player(0)?)?;
                let script = a.script(1)?;
                if let Some(lock) = a.v(2)["lock"].as_str() {
                    self.world
                        .content
                        .player(id)
                        .set_lock(LockState::parse(lock).ok_or_else(|| a.bad(2, "a lock"))?);
                }
                self.queue_script(id, TaskPriority::Strong, script);
                NULL
            }
            "script.terminate" => {
                let script = a.int(0)? as u64;
                if let Some(q) = self.queue_of(script) {
                    q.terminate_script(script);
                }
                NULL
            }
            "script.onTerminate" => {
                let script = a.int(0)? as u64;
                match a.v(1) {
                    Json::Null => self.world.content.on_terminate.remove(&script),
                    _ => self.world.content.on_terminate.insert(script, a.handle(1)?),
                };
                NULL
            }

            "npcs.findBySource" => {
                let key = a.str(0)?;
                if !kit_core::bounded_key(key) {
                    return Err("Invalid NPC source key".into());
                }
                let world_view = a.int(1)?;
                let owner = a
                    .opt_int(2)?
                    .map(u32::try_from)
                    .transpose()
                    .map_err(|_| "Invalid NPC owner")?;
                let matches: Vec<_> = self
                    .world
                    .content
                    .npcs
                    .iter()
                    .filter_map(|(&id, c)| {
                        (self.world.npcs.contains_key(&id)
                            && c.source_key.as_deref() == Some(key)
                            && c.world_view == world_view
                            && c.owner == owner)
                            .then_some(id)
                    })
                    .collect();
                match matches.as_slice() {
                    [] => NULL,
                    [id] => npc_ref(*id),
                    _ => return Err("Ambiguous NPC source key".into()),
                }
            }

            "npcs.get" => {
                let id = a.int(0)? as u32;
                if self.world.npcs.contains_key(&id) {
                    npc_ref(id)
                } else {
                    NULL
                }
            }
            "npcs.nearby" | "npcs.findNearby" => {
                let id = self.live(a.player(0)?)?;
                let pa = &self.world.players[&id].actor;
                let (x, y, level) = (pa.tile_x, pa.tile_y, pa.level);
                let (type_id, radius) = if method == "npcs.nearby" {
                    (None, a.int(1)?)
                } else {
                    (Some(a.int(1)?), a.int(2)?)
                };
                let found: Vec<u32> = self
                    .npcs_near(x, y, level, radius)
                    .into_iter()
                    .filter(|n| self.world.npc_visible_to(id, *n))
                    .filter(|n| type_id.is_none_or(|t| self.world.npcs[n].spawn.type_id == t))
                    .collect();
                if method == "npcs.nearby" {
                    json!(found.into_iter().map(npc_ref).collect::<Vec<_>>())
                } else {
                    found
                        .into_iter()
                        .min_by_key(|n| {
                            let (nx, ny, _) = self.npc_tile(*n).unwrap();
                            ((nx - x).abs().max((ny - y).abs()), *n)
                        })
                        .map_or(NULL, npc_ref)
                }
            }

            "npcs.nearbyAt" => {
                let t = a.v(0);
                let (x, y) = (
                    num(&t["x"]).ok_or_else(|| a.bad(0, "a tile"))?,
                    num(&t["y"]).unwrap_or(0),
                );
                let level = num(&t["level"]).unwrap_or(0);
                let view = a.int(1)?;
                let found = self.npcs_near(x as i32, y as i32, level as i32, a.int(2)?);
                json!(
                    found
                        .into_iter()
                        .filter(|id| self
                            .world
                            .content
                            .npcs
                            .get(id)
                            .map_or(-1, |npc| npc.world_view)
                            == view)
                        .map(npc_ref)
                        .collect::<Vec<_>>()
                )
            }
            "hooks.provider" | "hooks.gamemode" => {
                let key = match method {
                    "hooks.provider" => format!("provider.{}", a.str(0)?),
                    m => m.to_string(),
                };
                let value = if method == "hooks.provider" {
                    a.v(1)
                } else {
                    a.v(0)
                };
                self.world.content.hooks.insert(key, value.clone());
                NULL
            }
            "hooks.widgetClose" => {
                let (group, f) = (a.int(0)?, a.handle(1)?);
                self.world.content.widget_close.insert(group, f);
                NULL
            }

            "gathering.registerTracker" => {
                let name = a.str(0)?.to_string();
                let on_expire = a.handle(1).ok();
                // A fresh content runtime rebinds the callback without dropping
                // persisted resource deadlines or their restoration payloads.
                self.world
                    .content
                    .trackers
                    .entry(name)
                    .and_modify(|tracker| tracker.on_expire = on_expire)
                    .or_insert_with(|| crate::host::Tracker {
                        on_expire,
                        nodes: BTreeMap::new(),
                    });
                NULL
            }
            "gathering.tracker" => json!(self.world.content.trackers.contains_key(a.str(0)?)),
            "gathering.unregisterTracker" => {
                self.world.content.trackers.remove(a.str(0)?);
                NULL
            }
            "gathering.tileKey" => {
                let t = a.v(0);
                let (x, y, level) = (
                    num(&t["x"]).unwrap_or(0),
                    num(&t["y"]).unwrap_or(0),
                    a.int(1)?,
                );
                json!(format!("{x},{y},{level},{}", a.int_or(2, -1)?))
            }
            m if m.starts_with("gathering.tracker.") => self.tracker(m, a)?,

            _ => return self.services(method, a),
        })
    }

    /// `gathering.tracker.<op>(name, ...)`: host-owned nodes keyed by string, with Json data.
    fn tracker(&mut self, method: &str, a: Args) -> HostResult<Json> {
        let name = a.str(0)?;
        let t = self
            .world
            .content
            .trackers
            .get_mut(name)
            .ok_or_else(|| format!("no tracker {name}"))?;
        let a = a.shift();
        let tile_of = |tile: &Json, level: i64| (num(&tile["x"]), num(&tile["y"]), level);
        let on_tile = |n: &Json, tile: &Json, level: i64| {
            (
                num(&n["tile"]["x"]),
                num(&n["tile"]["y"]),
                num(&n["level"]).unwrap_or(0),
            ) == tile_of(tile, level)
        };
        Ok(match &method["gathering.tracker.".len()..] {
            "add" => {
                let key = a.str(0)?.to_string();
                let world_view = num(&a.v(5)["worldViewId"])
                    .or_else(|| num(&a.v(4)["worldViewId"]))
                    .unwrap_or(-1);
                let node = json!({ "key": key, "tile": a.v(1), "level": a.int(2)?, "worldViewId": world_view, "expiryTick": a.int(3)?, "data": a.v(4) });
                t.nodes.insert(key, node);
                NULL
            }
            "get" => t.nodes.get(a.str(0)?).cloned().unwrap_or(NULL),
            "has" => json!(t.nodes.contains_key(a.str(0)?)),
            "remove" => json!(t.nodes.remove(a.str(0)?).is_some()),
            "setExpiry" => {
                if let Some(n) = t.nodes.get_mut(a.str(0)?) {
                    n["expiryTick"] = json!(a.int(1)?);
                }
                NULL
            }
            "getByTile" | "hasTile" => {
                let (tile, level) = (a.v(0), a.int(1)?);
                let world_view = a.int_or(2, -1)?;
                let found = t
                    .nodes
                    .values()
                    .find(|n| {
                        on_tile(n, tile, level)
                            && num(&n["worldViewId"])
                                .or_else(|| num(&n["data"]["worldViewId"]))
                                .unwrap_or(-1)
                                == world_view
                    })
                    .cloned();
                if method.ends_with("hasTile") {
                    json!(found.is_some())
                } else {
                    found.unwrap_or(NULL)
                }
            }
            _ => return Err(not_implemented(method)),
        })
    }
}

/// Every tracker node due at `tick`, removed, with its tracker's `onExpire`.
pub(crate) fn expire_trackers(world: &mut World, tick: u64) {
    let c = &mut world.content;
    let mut due = Vec::new();
    for t in c.trackers.values_mut() {
        let expired: Vec<String> = t
            .nodes
            .iter()
            .filter(|(_, n)| num(&n["expiryTick"]).is_some_and(|e| e <= tick as i64))
            .map(|(k, _)| k.clone())
            .collect();
        for k in expired {
            let node = t.nodes.remove(&k).unwrap();
            if let Some(f) = t.on_expire {
                due.push((f, vec![node]));
            }
        }
    }
    c.deferred.extend(due);
}
