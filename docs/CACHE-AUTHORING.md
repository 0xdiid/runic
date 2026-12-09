# Cache authoring

Runic has no native asset format: a new game ships its own dat2 cache (engine README, "kit-cache"). `kit-cache-build` builds one from a directory of JSON definitions and map squares. Open gaps are in [BACKLOG.md](BACKLOG.md).

## Build

```sh
cargo run --release -p kit-cache-build --bin kit-cache-build -- <source dir> <out dir> [--base <cache dir>]
```

It writes `<out>/caches.json` and `<out>/<name>/` (`main_file_cache.dat2`, `.idx2`, `.idx5`, `.idx255`, an empty `keys.json`), the layout `Definitions::open_dat2` and `kit-server --cache <out>` read. Output is deterministic: the same source gives the same bytes.

The example is the hello game's source, `games/hello/cache/` (map square 50,50, world tiles 3200..3263 on both axes):

```sh
cargo run -p kit-cache-build --bin kit-cache-build -- games/hello/cache /tmp/hello-cache
cargo run -p kit-server -- --cache /tmp/hello-cache ...
```

## What it writes

- Configs (index 2): obj, npc, loc, enum, struct, varbit, underlay, overlay, spotanim, identity kit, health bar, hitsplat and seq groups, encoded with the opcodes `kit-cache`'s readers decode (`obj.rs`, `npc.rs`, `loc.rs`; spotanims, kits, health bars, hitsplats and seqs, which the engine never reads, with the client's `SpotAnimType`, `IdkType`, `HealthBarDefinition`, `HitSplatType` and `SeqType` opcodes). One archive per group, one file per id.
- Maps (index 5): a named `m{x}_{y}` terrain archive and `l{x}_{y}` loc archive per square, as OSRS names them; over a base that keeps squares unnamed in archive `(x << 8) | y` (terrain file 0, locs file 1), the base's layout.
- Interfaces (index 3): one group per `interfaces/<group>.json`, one IF3 file per component.
- Models (index 7): one archive per `models/<id>.obj`, `.glb` or `.gltf`.
- Animations: per `anims/<id>.glb` or `.gltf`, framemap `<id>` (index 1) and frame group `<id>` (index 0), sampled for the `seq.json` seqs that play it.
- Sprites (index 8): one archive per `sprites/<id>.png` (one frame) or `sprites/<id>.json` (frames, optionally trimmed, optionally named). A `name` is written as the archive's name hash in the reference table.
- Textures (index 9): `texture.json` entries in archive 0, one file per id.
- Clientscripts (index 12): one archive per `scripts/<id>.json`.
- Fonts (indices 8 and 13): one sprite group of 256 glyphs and one metrics archive per `fonts/<id>.json`, rasterized from a TrueType or OpenType file.
- Audio: sounds (index 4) from `sounds/<id>.wav` or `.ogg`, music tracks (index 6) and jingles (index 11) from `music/<id>.mid` and `jingles/<id>.mid`, and instrument patches (index 15) from `patches/<id>.json`, one archive each.
- The reference tables (index 255, protocol 7, with CRCs) the engine's and the client's readers need.

Containers are gzip, deterministic. A square with an `xtea` key gets its loc file encrypted and the key written to `keys.json`.

The engine reads only configs, maps and the binary index's `huffman` table. Alone (no `--base`), the builder writes only what the source has, and the result is playable in the client: an index the cache lacks reads as one with no archives (`CacheSystem.getIndex`), a config group it lacks as one with no files (`Dat2CacheLoaderFactory`), so an id the source never authors loads the type's defaults (a seq with no frames, a loc with no models) and a missing model is skipped. With no Huffman table kit-server sends public chat uncompressed and the client reads it so (a ruleset's own table, as the OSRS ruleset has, needs the same table in the cache). An id the cache lacks draws or plays nothing, so a standalone game ships every asset it names; hello does, and `hello_ships_every_asset_it_names` checks it.

## Over a base cache

`--base <cache dir>` (a folder with `main_file_cache.*` and `keys.json`) layers the authored source over a copy of that cache, so an authored game renders in the client today:

- Every index the source does not touch is copied verbatim, reference table included. An index it touches keeps the base's archives (and archive names) and gains or replaces the authored ones: a model, sprite, font, interface group, script, framemap or frame group replaces the base's archive of that id whole (keeping its name unless the sprite names its own; a base archive with the authored name loses it); a texture replaces one file of archive 0.
- Config groups the source touches are unpacked and the authored ids replace or add to the base's; untouched groups are copied as they are. Authored ids that collide with the base's replace them (obj 0 in hello replaces the base's obj 0).
- Authored map squares replace the base's square of the same coordinates (and drop its XTEA key); every other square, and its key, is the base's.

```sh
cargo run --release -p kit-cache-build --bin kit-cache-build -- \
  games/hello/cache /tmp/hello-over-osrs --base caches/osrs-237_2026-03-25
```

The output is a full cache (about the base's size). Floor ids (`underlay`), model, sprite, seq and font ids not authored refer to the base's.

## Playing it in the client

A game names its authored cache in `game.json`:

```json
"cache": { "name": "hello", "game": "oldschool", "source": "cache", "base": "osrs-237_2026-03-25" }
```

`source` is the source directory (relative to the game dir) and `base` the optional base cache under `caches/`. Hello itself declares no `base` and builds standalone. With `RUNIC_GAME=<game dir>`:

- `ensure-cache` downloads and verifies the base when the game pins it in its own `cache-lock.json`, then builds the source into `<data dir>/caches/<game>/` (`.runecopy/` or `$RUNECOPY_DATA_DIR`), a caches root of its own (`caches.json` plus the cache folder). A `source.sha256` stamp over the source, the base name and the builder skips the build when nothing changed. The shared `caches/` folder and its pinned catalog are never written.
- The client's dev server (`vite.config.mjs`) serves that root as `/caches`, and the client opens the cache `cache.name` names.
- `dev.mjs` passes it to kit-server as `--cache`, with the game's `defaultGamemode`.

```sh
RUNIC_GAME=games/hello corepack yarn dev
```

The client keeps a cache's files in browser storage by cache name; when the served dat2 changes (a rebuilt authored cache), it drops the stored idx files with the persisted ranges (`loadCacheFilesSparse`).

`RUNIC_CACHE_BASE` overrides `cache.base` for one run: another base cache's name, or `none` to build the game standalone (ensure-cache then needs no OSRS cache at all). The stamp covers the base, so switching rebuilds:

```sh
RUNIC_GAME=games/hello RUNIC_CACHE_BASE=none RUNIC_PORT=43711 RUNIC_CLIENT_PORT=3711 node tools/dev.mjs
```

The login screen finds its title sprites by archive name. game.json `client.login.titleSprites` maps a role (`logo`, `titlebox`, `titlebutton`, `titlebuttonLarge`, `playNowText`, `runes`, `titleMute`, `radioButtons`, `leftArrow`, `rightArrow`, `worldButton`, `worldBack`, `worldFlags`, `worldStars`, `worldArrows`; `TitleSprite` in `apps/client/game/modules/ClientModule.ts`) to a name, replacing the client modules' map; hello names its sprites 8002 and 8003 `hello_titlebox` and `hello_titlebutton` and points `titlebox` and `titlebutton` at them. A role with no sprite draws plain. `client.login.background` and `client.login.logo` are image files in the game dir, served at `/game/<path>`.

game.json `client.render` sets how the world looks, over the OSRS client's values (`apps/client/render/RenderSettings.ts`, `OSRS_RENDER`); every field is optional and a field left out keeps the OSRS look exactly:

| Field | OSRS value | Meaning |
|---|---|---|
| `sky` | `"#b9d6ff"` | The clear colour |
| `fog` | the `sky` value | The fog colour |
| `fogStart` | `0.85` | Where fog starts, as a fraction of the draw distance (0 to 1); fog is full at the draw distance |
| `drawDistance` | `25` | The default draw distance in tiles (25 to 90) |
| `brightness` | `0.8` | The gamma on vertex colours and the multiplier on textured surfaces |
| `textureFilter` | `"nearest"` | `nearest`, `bilinear`, `trilinear`, `anisotropic2x` to `anisotropic16x` |
| `light.world` | `[-50, -10, -50]` | The light vector (x, y, z; y down) on the scene, locs and ground items; its length sets the intensity |
| `light.actor` | `[-30, -50, -30]` | The same for players, NPCs, spot animations and chatheads |
| `light.ambient.world`, `light.ambient.actor` | `64`, `64` | The base ambient, which each config's own `ambient` adds to; world also lights widget models that set none |
| `light.contrast.world`, `light.contrast.actor` | `768`, `850` | The base contrast (at least 1), which each config's own `contrast` adds to |

Hello sets `"render": { "sky": "#3b2a5c", "fog": "#d9824b", "fogStart": 0.3 }`, a dusk sky with an orange haze from a third of the draw distance. A bad value stops the client with the field's name. What stays hard-coded, and why, is under "Deliberately not doing" in [BACKLOG.md](BACKLOG.md).

A game can also declare `client.environments`, an ordered list of regions in absolute world-tile coordinates. Each entry has `bounds: { x, y, width, height, level? }`, a `sky` colour, optional `fog` (defaults to sky), and optional `tint` (defaults to white). Colours are six-digit hex strings. The first matching region applies to the controlled player's tile and raw floor level; bounds include their lower edges and exclude their upper edges. Outside all regions the game-wide sky/fog and a neutral tint return. The tint multiplies world geometry, actors, sky, and fog without changing interface colours or the cached model lighting. Existing games without regions retain their current rendering. Restart the client dev server after changing manifest settings.

The client renders whatever models the authored configs name, so over a base they can mix authored models with the base's (hello's Greeter wears its authored model 65000 and plays its authored seqs, its signpost, fence, flowers, rug, table, coin and hat its authored 65001 and 65020 to 65025, so they need no base model). The engine refuses ground items with id 0 and items with no item rule (`engine.items`).

## Source layout

Every file is optional except `cache.json`. Unknown fields are errors. Strings are Latin-1.

`cache.json`: `{ "name": "hello", "revision": 237 }`. `name` is the cache folder; `revision` (default 237) is the client revision the cache claims, which picks the client's decoders.

`obj.json`, `npc.json`, `loc.json`, `enum.json`, `struct.json`, `varbit.json`, `underlay.json`, `overlay.json`, `texture.json`, `spotanim.json`, `idk.json`, `healthbar.json`, `hitsplat.json`, `seq.json`: arrays of definitions with an `id`. Omitted fields keep the reader's default.

| Type | Fields |
|---|---|
| obj | `name`, `examine`, `stackable`, `cost`, `members`, `tradable`, `weight`, `wear_pos` (3 slots), `iops` and `ops` (5 labels, `null` hides), `cert_link`, `cert_template`, `bought_link`, `bought_template`, `placeholder_link`, `placeholder_template`, `params`, `model`, `zoom2d`, `xan2d`, `yan2d`, `zan2d`, `offset_x2d`, `offset_y2d`, `resize` (`[x, y, z]`, 128 is 1x), `ambient` and `contrast` (-128 to 127, added to the client's base lighting; contrast is multiplied by 5), `count_objs` (`[[obj, count], ...]`, at most 10: the obj whose model and icon show from that stack size up), `male_models` and `female_models` (1 or 2 each), `worn_offset`, `recolor`, `retexture`, `raw` |
| npc | `name`, `examine`, `size`, `actions` (5), `transform`, `models`, `chathead_models`, `idle_anim`, `walk_anim`, `recolor`, `retexture`, `raw` |
| loc | `name`, `examine`, `size_x`, `size_y`, `clip_type` (0 none, 1 floor decoration, 2 solid), `blocks_projectile`, `actions` (5), `models` (`[{ "model", "shape" }]`), `anim`, `transform`, `support_items`, `block_access`, `recolor`, `retexture`, `raw` |
| enum | `key_type`, `value_type` (cs2 type chars), `default_int`, `default_str`, `values` (key to int, or key to string) |
| struct | `params` |
| varbit | `base_var`, `start_bit`, `end_bit` |
| idk | `body_part` (0 head, 1 jaw, 2 torso, 3 arms, 4 hands, 5 legs, 6 feet; 7 to 13 the female parts), `models`, `chathead_models` (at most 5, -1 for none), `recolor`, `retexture`, `non_selectable` |
| seq | `anim` and `animation` (required: the `anims/<id>` file and the glTF animation's name; see Animations), `frame_length`, `frame_step`, `forced_priority`, `max_loops`, `precedence_animating`, `priority`, `replay_mode`, `raw` |
| healthbar | `front_sprite` and `back_sprite` (the filled part over the empty part), `width` (pixels the ratio maps onto), `width_padding`, `duration` and `fade_start` (client cycles, 20 ms), `priority` (bars sort highest first), `evict_priority` (a fifth bar evicts the highest) |
| hitsplat | `font`, `color` (24-bit RGB), `left_sprite`, `left_sprite2`, `middle_sprite` (tiled) and `right_sprite`, `text` (`%1` is the damage), `x_offset` and `y_offset` (drift over its life), `text_offset_y`, `duration` and `fade_start` (client cycles), `compare` (with four up: 0 replaces the oldest, 1 the lowest damage) |
| spotanim | `model` (required), `seq`, `scale_xz` and `scale_y` (128 is 1x), `rotation` (degrees, 0 to 359), `ambient` and `contrast` (0 to 255, added to the client's base 64 and 850), `recolor`, `retexture` |

- `params`: `{ "<key>": <int or string> }`.
- Identity kits (config group 3) are the body parts a player's appearance names by kit id: rules.json `appearance.kits` lists one kit per `appearanceSchema` kit slot, and the client draws every kit slot, finding a kit's body part from its `body_part` (less `appearanceSchema.kits` per body type), which equipment hides and default kits fill by (`PlayerModelLoader`). `appearanceSchema.recolors` lists the body recolours: colour byte `color` picks `to[byte]` to replace HSL `from` on every kit model, in order; without it a game gets OSRS's five palettes. A worn item hides the kit its schema slot pairs with its equipment slot, and the kits of the appearance slots its `wear_pos` 2 and 3 name (the osrs client module keeps OSRS's rule instead: any body hides the arms, head items hide hair and jaw by name). Default kits are each body type's first selectable kit per kit slot; the chathead draws the kits whose body parts have `chathead_models` anywhere in the cache, a worn item's chathead models replacing the lowest such part; the design widget cycles each colour's first recolour. Hello's kits 10, 20, 30 and 40 are a head, a scarf, a tunic over legs and arms (models 65010 to 65013), which over a base replace the base's kits of those ids.
- Health bars (config group 33) and hitsplats (group 32) are what NPC spawn types' `healthBarDef` and the hitsplat ids the engine sends (rules.json `combat.hitsplats`, 0 when unset) name. The client draws a splat with its own def's sprites and font; game.json `client.ids` `HITSPLAT_DEFAULT` names the def whose font and sprites stand in for an id with none, `FONT_PLAIN_11` the font when that has none either, and `HITSPLAT_SPRITE_DAMAGE` and `HITSPLAT_SPRITE_BLOCK` the sprites (the OSRS module's are its `hitmark` frames). Hello's health bar 0 (sprites 8004 and 8005) and hitsplat 0 (sprite 8006 in font 8100) are its own.
- Item icons are drawn from the obj's model with its `zoom2d`, `xan2d`, `yan2d`, `zan2d`, offsets, `resize`, `ambient`, `contrast` and recolours; a spotanim's model plays its `seq` and lasts as long as it (a spotanim with no `seq` never ends). Content plays one with `host.animation.playerSpot(player, id)` or `host.npcs.spotAnim(npc, id)`.
- `transform` (multiloc, multinpc): `{ "varbit": -1, "varp": -1, "states": [ids], "default": -1 }`; state `i` shows for var value `i`, `default` past the end, -1 shows nothing.
- `recolor` / `retexture`: `[[from, to], ...]`, colours as the client's 16-bit HSL (6 bits hue, 3 saturation, 7 lightness), textures as ids.
- `raw`: hex of extra encoded opcodes, written before the terminator, for client fields with no encoder. They must be opcodes the readers know, or decoding stops there.

`underlay.json` and `overlay.json`: floor configs (config groups 1 and 4). Underlay: `id`, `rgb` (`0xRRGGBB` as a number). Overlay: `id`, `rgb`, `texture` (a texture id, 0 to 255), `show_underlay` (draw the underlay under a shaped overlay's cut-away part), `secondary_rgb` (the minimap colour).

`maps/<x>_<y>.json`, one 64x64 square each:

```json
{
  "x": 50, "y": 50,
  "height": 0,
  "underlay": 301,
  "walk": ["####...", "..."],
  "tiles": ["....pp..", "..."],
  "legend": { "p": { "overlay": 301 }, "<": { "overlay": 301, "shape": 1, "rotation": 0 } },
  "levels": { "1": { "tiles": ["..."], "legend": { "b": { "blocked": true, "bridge": true } } } },
  "locs": [{ "id": 1, "x": 24, "y": 18, "level": 0, "shape": 10, "rotation": 0 }]
}
```

Every grid is 64 rows of 64, north row (y = 63) first, x left to right. The top-level terrain fields are level 0; `levels` holds levels 1 to 3 with the same fields, and a level left out is empty.

- `walk`: `#` sets the blocked render flag (floor collision); anything else is open. `walk_png` instead names a 64x64 PNG next to the square's JSON (top row north): dark opaque pixels are blocked.
- `height` (flat) or `heights` (bytes) set the terrain height byte. On level 0 it is the height (default 0); on an upper level it is the drop below the level beneath, and leaving both out gives the client's default storey height.
- `underlay`: one underlay for every tile, as the terrain stores it: floor config id + 1, 0 for none.
- `tiles` and `legend`: each char of `tiles` paints its tile with its `legend` entry; `.` and space paint nothing, any other char must be in the legend. An entry sets `underlay` (overrides the level's), `overlay` (config id + 1) with `shape` 0..11 and `rotation` 0..3, and render flags: `blocked`, `bridge` (on a level 1 tile: the column's collision moves down a level, as under a bridge), `roof` (roofs above hide while the player stands here) and `flags` for other bits (8 draws on level 0, 16 hides above the player's level). Flags OR together and must stay within 1 to 32.
- `locs`: placements with `x`/`y` in 0..63, `level` 0..3, `shape` (`LocModelType`, default 10) and `rotation` 0..3. Collision comes from the loc type (`clip_type`, sizes) the way `kit-world`'s scene builder reads it; loc id 0 is skipped by collision, so start loc ids at 1.
- `xtea`: optional `[a, b, c, d]` key for the loc file.

### Models

`models/<id>.obj`, Wavefront OBJ, ids 0 to 65534. Read: `v`, `vt`, `f` (polygons are fanned into triangles; `v/vt/vn` takes the vertex and texture coordinate; negative indices count back), `g` and `o`, `mtllib` (a file next to the OBJ) and `usemtl`. From the material library, `newmtl`, `Kd` (the face colour, converted to 16-bit HSL), `d` (opacity, written as face alpha), `map_Kd <texture id>.png` (the face draws that cache texture; only the file name's number is read) and `priority` (0 to 11, the face's draw order within the model; one value for every face is written once). A face with no material is grey.

A textured face is mapped by its `vt` coordinates (OBJ's v is up): the model gets a texture triangle whose P, M and N are the face's points at uv (0, 0), (1, 0) and (0, 1), adding a vertex where no existing one sits there. Faces with the same mapping share a triangle; the old format holds 64. A textured face without `vt` maps by its own corners. A `g` or `o` name that is a number or ends in `_<number>` (`head_3`) labels the vertices defined and the faces drawn after it (0 to 255), the labels a seq's frame base moves; a model with any label labels the rest 0.

OBJ is y-up and measured in tiles: vertex `(x, y, z)` becomes `(x, -y, -z) * 128` model units (OSRS is y-down, 128 units a tile), the inverse of the usual OSRS-to-OBJ exporters, so winding and front faces carry over. Put the model's origin at its feet, centred on its tile. The output is the client's footer-only model format.

`models/<id>.glb`, or `models/<id>.gltf` with its buffers in files beside it, is glTF 2.0 read the same way (one file per id). Read: the default scene's node tree (`translation`, `rotation`, `scale` or `matrix`), each mesh's triangle primitives (`POSITION`, `TEXCOORD_0`, `indices`), and per material `pbrMetallicRoughness.baseColorFactor` (linear, converted to sRGB then HSL; its alpha is the face alpha), `baseColorTexture` whose image `uri` is `<texture id>.png`, and `extras.priority` (0 to 11). A node or mesh name labels its vertices and faces as an OBJ group name does. Units and axes match OBJ: y up, one unit a tile. A skinned mesh (`skin`, `JOINTS_n`, `WEIGHTS_n`) is posed by its joints at the scene's rest pose, ignoring the mesh node's own transform, and each vertex takes the label of its highest-weight joint: the joint's name labels it as a node name does, and a joint named without a number labels as its index in the skin's `joints` plus 1. A face takes its first corner's joint. Frames move whole labels rigidly, so blended weights shape only the rest pose: a vertex shared by two bones follows the heavier one. Not read: data URIs (export `.glb` or a separate `.bin`), sparse accessors and morph targets. `models/65002.glb` in the hello game is the sign of `65001.obj` and writes the same model.

### Animations

`anims/<id>.glb`, or `anims/<id>.gltf` with its buffers beside it, is a glTF whose node animations (translation, rotation and scale channels; `LINEAR` and `STEP`, `CUBICSPLINE` read as linear between its keys) move the labelled vertices of any model: a node's name labels it as a model's group or node name does (`leg_left_3` is label 3), so the anim file can be the model's own export or a skeleton of empty nodes whose names match the model's groups. Each animated node moves every label at or under it, about its rest position (the default scene's pose), children before parents, so a parent's motion carries its children as in the glTF. Label 0 is every unlabelled vertex; leave it still. An animated node that labels nothing is an error.

Anim `<id>` (0 to 65535) is framemap `<id>` in index 1 (per animated node an origin, rotate, scale and translate entry, at most 63 nodes) and frame group `<id>` in index 0. Its frames are written for the seqs in `seq.json` that name it:

```json
{ "id": 30003, "anim": 30001, "animation": "walk", "frame_length": 4 }
```

`frame_length` (default 4) is client cycles (20 ms) per frame: the animation is sampled every `frame_length * 20` ms from 0 up to, not at, its last key, so a loop whose last key equals its first plays without a doubled frame. The other fields are the client's `SeqType` opcodes: `frame_step` (2, frames to step back on a loop), `forced_priority` (5), `max_loops` (8), `precedence_animating` (9), `priority` (10), `replay_mode` (11), and `raw` for the rest. Rotations are written in the client's 256ths of a turn (about 1.4 degrees) and positions in model units. A skin's joints are nodes like any other and label as the model's skinned vertices do, so a usual Blender character rig animates without re-rigging, each joint moving its vertices rigidly. Not read: morph targets and node `matrix` transforms on animated nodes; non-uniform scale on a rotated node is approximate (the client scales on the model's axes).

Point configs at the seqs by id: npc `idle_anim` and `walk_anim`, loc `anim`, spotanim `seq`, an interface model's `anim`, and rules.json `anim` (the player's idle, walk, run and turn seqs; HELLO-WORLD.md). Hello's `anims/30000.gltf` moves the Greeter (labels robe 1, head and hat 2; seqs 30000 idle, 30001 walk) and `anims/30001.gltf` its player's kits (head 1, scarf and tunic 2, legs 3 and 4, arms 5 and 6; seqs 30002 idle, 30003 walk), and `anims/30002.gltf` its wave burst (spotanim 8000's model 65030, seq 30004). Hello ships every asset its configs name: its fence, flowers, rug, table, coin and hat are `models/65020.obj` to `65025.obj` (`props.mtl`). Over a base, pick anim and seq ids the base does not use (the OSRS cache's frame groups stop near 14300, its framemaps near 2600) or the authored ones replace the base's.

### Sprites and textures

`sprites/<id>.png`: any PNG the `png` crate reads (palette, grey, RGB, RGBA, 16-bit, interlaced). Fully transparent pixels become palette slot 0; any partly transparent pixel adds an alpha plane. At most 255 distinct colours; black is written as `0x000001` (the client reads palette 0 as 1 anyway). A `sprites/<id>.json` of `{ "frames": ["a.png", "frames/b.png"], "trim": true }` (paths from `sprites/`; keep frame PNGs that are not numbered sprites in a subfolder) makes a group of frames sharing one palette (255 colours in all); `trim` crops each frame to its visible pixels and writes the crop's offset, and the group's size is the largest frame's. `"name": "hello_titlebox"` names the archive (the djb2 hash the client's `getArchiveId` looks up); use a json with one frame to name a single PNG.

`texture.json`, revision 233 on: `[{ "id", "sprite", "opaque" (default true), "anim_direction" (0 still, 1 to 4), "anim_speed", "average_hsl" }]`. `average_hsl` (the colour at low detail) defaults to the mean colour of the sprite when that sprite is authored here. Use a 64 or 128 pixel square sprite.

### Fonts

`fonts/<id>.json`: `{ "file": "PixelifySans.ttf", "size": 12, "bold": false }`. `file` is a `.ttf` or `.otf` next to it, `size` the pixels per em. Each CP-1252 character (the client's text encoding; 0x80 to 0x9f are the Windows additions) is rasterized at that size and thresholded to one colour, since the client draws glyphs 1-bit in the text colour: pick a pixel font, or a size where the face stays legible. Glyphs sit on a baseline `ceil(ascent)` pixels below the line's top. `bold` thickens each glyph a pixel to the right and widens its advance by one, for a face with no bold file. A character the font lacks, and every control character, draws nothing.

Font `<id>` is sprite group `<id>` (index 8; 256 trimmed frames, one per character code) plus archive `<id>` of index 13, whose file 0 is the client's short metrics form: 256 advances and the ascent (`BitmapFont.readMetrics`). The short form has no kerning. A font id is also a sprite id, so it cannot be a `sprites/` id too. Point text at it by id: an interface's `font`, a custom widget's `font`, and game.json `client.ids` (`FONT_PLAIN_11`, `FONT_PLAIN_12`, `FONT_BOLD_12`, `FONT_VERDANA_*`) for the client's own text (login, chat, menus). Hello rasterizes Pixelify Sans (SIL OFL, [THIRD_PARTY.md](../THIRD_PARTY.md)) at 11 and 12 pixels as fonts 8100 to 8102.

### Interfaces

`interfaces/<group>.json`: an array of root components, each with `children`. Components are numbered depth first from 0 (the file id the client's `(group << 16) | file` uid uses); each child's parent is its enclosing component.

| Field | Kinds | Meaning |
|---|---|---|
| `type` | all | `layer`, `rectangle`, `text`, `graphic`, `model`, `line` (IF3 types 0, 3, 4, 5, 6, 9) |
| `x`, `y`, `width`, `height`, `x_mode`, `y_mode`, `width_mode`, `height_mode`, `hidden`, `content_type` | all | position and size as IF3 stores them |
| `scroll_width`, `scroll_height`, `no_click_through` | layer | |
| `color`, `filled`, `opacity` | rectangle | RGB, 0 opaque to 255 invisible |
| `font` (sprite id), `text`, `line_height`, `x_align`, `y_align`, `shadow`, `color` | text | |
| `sprite`, `angle`, `tiling`, `opacity`, `border`, `shadow_color`, `flip_v`, `flip_h` | graphic | |
| `model`, `offset_x`, `offset_y`, `rot_x`, `rot_y`, `rot_z`, `zoom` (default 100), `anim`, `orthographic` | model | |
| `line_width`, `color`, `line_direction` | line | |
| `flags` (24 bits), `ops`, `data_text`, `target_verb`, `drag_zone_size`, `drag_threshold`, `scrollbar` | all | click and transmit flags, op labels |
| `listeners` | all | `{ "on_load": [script, args...] }`; names `on_load`, `on_mouse_over`, `on_mouse_leave`, `on_target_leave`, `on_target_enter`, `on_var_transmit`, `on_inv_transmit`, `on_stat_transmit`, `on_timer`, `on_op`, `on_mouse_repeat`, `on_click`, `on_click_repeat`, `on_release`, `on_hold`, `on_drag`, `on_drag_complete`, `on_scroll` |
| `var_triggers`, `inv_triggers`, `stat_triggers` | all | int lists |

Fields of other kinds are ignored. An authored group id that the base has replaces that whole group.

### Clientscripts

`scripts/<id>.json`, assembled into the bytecode the client's `parseScriptFromBytes` reads:

```json
{ "name": "hello_add_one", "int_args": 1, "int_locals": 1,
  "code": [["iload", 0], ["iconst", 1], [4000, 0], ["return", 0]] }
```

Header fields (all default 0): `int_args`, `obj_args`, `long_args`, `int_locals`, `obj_locals`, `long_locals` (locals include the args), optional `name`, and `switches` (per table, `[[key, jump], ...]`). Each instruction is `[op, operand]`: `op` is a name or an opcode number. Names are the core ops (`iconst`, `sconst`, `jump`, `if_icmpeq`, `iload`, `invoke`, `switch`, `return` and the rest of `kit_cache_build::cs2::NAMES`) and every command of the client's VM table (`engine/kit-cache-build/src/cs2_opcodes.json`, kept equal to `apps/client/rs/cs2/Opcodes.ts` by `apps/client/tests/cs2-opcodes.test.ts`, `CS2_OPCODES_WRITE=1` regenerates it), lowercased (`add`, `cc_create`, `cc_settext`, ...). `sconst` takes a string, `lconst` a 64-bit int, the rest an int (a byte for `return`, the pops, `push_null` and every command). A bare string in `code` is a label for the next instruction; a jump (`jump`, the `if_*cmp*` ops) or a switch case takes a label or a relative instruction count, as in the bytecode. The assembler refuses an unknown or duplicate label, a jump or switch case outside the script, a missing switch table, a local index past its locals count, a script whose last instruction neither returns nor jumps, and an opcode the client's table does not have (`cs2::reassemble` skips that last check for scripts taken from an existing cache). It also checks the int, object and long stacks: no instruction pops more than is on its stack, and every path into an instruction arrives with the same depths. Command effects come from `engine/kit-cache-build/src/cs2_stack.json`, measured from the client's handlers by `apps/client/rs/cs2/StackEffects.ts` (`CS2_STACK_WRITE=1` on `apps/client/tests/cs2-stack-table.test.ts` regenerates it); after an op whose effect the table cannot know (`invoke`, `enum`, an event setter's argument list) the check stops on that path. `kit_cache_build::cs2::disassemble` gives this form back for any script, with names and jump counts.

### Audio

`sounds/<id>.wav`: PCM WAV, 8, 16, 24 or 32-bit integer, any channels and sample rate (not float, not compressed). `sounds/<id>.ogg`: Ogg Vorbis, decoded at build time (one or the other per id). Either is mixed down to mono 8-bit, which is what the client plays, and stored as a WAV the client's sound loader reads beside OSRS's synth sounds. `host.sound.play(player, id)` plays it (hello's wave plays `sounds/20000.wav`). A loop comes from the WAV's `smpl` chunk (its first loop) or from `sounds/<id>.json`, `{ "loop": [start, end] }` in frames with `end` exclusive, which wins; it is kept as a `smpl` chunk, and a patch sample with `loop` holds its note by repeating it. hello's `sounds/20002.ogg` loops through `sounds/20002.json`.

`music/<id>.mid`: a standard MIDI file (format 0 or 1), stored as it is; the client's track loader takes a file starting `MThd` as MIDI, and an OSRS track it converts. `host.sound.song(player, id)` plays it (hello plays `music/9000.mid` from login). `jingles/<id>.mid` is the same for `host.sound.jingle`.

`patches/<id>.json`: the instrument for MIDI program `id` (bank * 128 + program; 128 is channel 10's drum kit). A program with no patch is silent, so a standalone cache needs a patch for every program its tracks use (hello's tune uses program 0, `patches/0.json`). Over a base, an authored patch replaces the base's instrument for that program in every track.

```json
{
  "samples": [
    { "keys": [0, 66], "sound": 20001, "root_key": 60 },
    { "keys": [67, 127], "sound": 20002, "root_key": 72, "tune": -15, "loop": true, "volume": 24,
      "envelope": { "release": [[8, 32], [24, 0]] } }
  ],
  "volume_curve": [[0, 64], [127, 48]],
  "pan_curve": [[0, -8], [127, 8]]
}
```

- `samples`: key ranges (`keys`, first and last, inclusive, not overlapping), each playing authored sound `sound`; keys in no range are silent. `root_key` (default 60, middle C) plays the sound at its own pitch, other keys transpose it; `tune` shifts it by 1/256 semitones (positive is sharper). `loop` repeats the sound's loop while the note is held. `volume` 1 to 255 (default 32, about OSRS's). `pan` -64 (left) to 64 (right) in steps of 4, default centre. `exclusive_class` 0 to 126: a note cuts the channel's sounding notes of the same class (a hi-hat pair).
- `envelope` (per sample; equal envelopes share one node): amplitudes 0 to 64 (64 is full), times 0 to 255 in synth ticks / 256. `volume`: `[time, amp]` points while held, the first at time 0; `volume_rate`. `release`: points after note-off from an implicit `[0, 64]`, the last at amp 0; `release_rate`; without one a released note fades linearly. `decay` (exponential fade while held) and `decay_modifier`. `vibrato_rate`, `vibrato_depth` (needs a rate) and `vibrato_delay` (needs a depth).
- `volume_curve`: `[key, amp]` points scaling each key's volume by amp / 64, linear between points and held past the ends. `pan_curve`: `[key, offset]` points adding an even offset, -128 to 128, to each key's pan, the same way.

## Tests

- `engine/kit-cache-build/tests/build.rs` builds the hello source, reads every definition back through `Definitions` against the JSON, checks the loc placements and builds the square's collision with `kit-world` (floor flags from the walk mask, object, wall and floor decoration flags from the locs). `map_levels_bridges_and_png_walk` checks a PNG walk mask, an upper level and a bridge through `kit-world`'s collision.
- The same file builds hello over the local OSRS cache and checks that authored defs and square 50,50 win while base configs, neighbouring (encrypted) squares and every other index's archives are the base's; and that an `xtea` loc file decodes with its key and not without.
- It also checks the client assets land in their indices and that the authored script disassembles back to its source; `visual_fields_skip_in_engine_readers` encodes every visual config field and checks the engine's readers step over them; `spotanims_and_obj_icons_encode` checks the spotanim and obj icon opcodes byte for byte; `health_bars_and_hitsplats_encode` checks every health bar and hitsplat opcode byte for byte; `hello_ships_every_asset_it_names` checks that every model, seq, anim, sprite, texture, font, script, sound, track, spotanim, health bar, hitsplat, obj, npc, varbit and floor hello's configs, data, game.json and pack.ts name is in its standalone cache; `seqs_frames_and_framemaps_encode` checks a one-node glTF's framemap, frames and seq byte for byte and that hello's seqs play its anims; `idks_encode` checks every kit opcode byte for byte and that hello's kits are the ones its rules.json appearance names, each with its slot's body part.
- `hello_cache_round_trips` also checks the sound, track and patch archives and the OGG's loop; `audio.rs`'s unit tests check the WAV mixdown and its `smpl` loop, the OGG decode, and the patch layout byte for byte (key ranges, envelopes, curves, envelope node numbering) and its errors.
- `apps/client/tests/authored-cache.test.ts` builds the same source and reads it through the client's loaders: the sound through `SoundEffectLoader` against the WAV, the track through `MusicTrack.toMidi`, the patch through `MusicPatch` (both key ranges, the loop, tune and release) and its sound through the synth's `SoundCache`, the OGG's loop through `SoundEffectLoader`, a patch with every field from a source of its own, configs with their visual fields (obj icon fields, the spotanim, hello's kits and a kit with every `IdkType` field), hello's health bar and hitsplat and every `HealthBarDefinition` and `HitSplatType` field from a source of their own, floor configs, the square's terrain through `SceneBuilder.decodeTerrain` (underlays, overlays with shape and rotation, render flags), the model against the OBJ vertex for vertex, the Greeter posed by seq 30000 through `NpcModelLoader` (its head turned about its node, its robe still), the signpost model's texture mapping (through the client's `computeTextureCoords`), priorities and labels, the trimmed frames of sprite 8001, sprite 8002 found by its archive name, the sprite against the PNG pixel for pixel, the texture, the interface through `WidgetLoader`, and the script through `parseScriptFromBytes` and a run on `Cs2Vm`.
- `apps/client/tests/authored-cache.test.ts` also loads fonts 8100 to 8102 through `BitmapFont` and measures a string; `hello-client.test.ts` loads hello's login fonts from its standalone cache, opens the loaders phased loading opens on it (an index it lacks reads as empty), builds its player's body from its own kits through `PlayerModelLoader`, poses it with rules.json's idle and walk seqs, builds the hitsplat overlay from its hitsplat 0 and font 8100 with no warning, and checks it has no Huffman table.
- `apps/client/tests/render-settings.test.ts` checks that `client.render` reaches the renderer's fields and resolves to the old hard-coded values when unset; `hello-client.test.ts` checks hello's.
- `authored-cache-overlay.test.ts` in the OSRS game's client tests (cache environment, not part of this repository) builds hello over the OSRS cache and checks through the client's loaders that authored entries win and the base's models, map scene sprites, textures, interfaces, CS2, sprites, sounds, tracks and patches are intact.
- `games/hello/engine/tests/hello.rs` checks that hello's player gets its authored idle, walk and run seqs, and that hello's pack sends the tune (`PlaySong` 9000) at login and the chime (`Sound` 20000) on each wave.

## Original encoded asset records

Procedural authoring tools can write `records/<index>/<archive>/<file>.bin` under an authored cache source. The builder merges these uncompressed record payloads into the standalone cache after the typed sources. Supported indices are frames (0), skeletons (1), definitions (2), models (7), sprites (8), and textures (9). Records intentionally replace a typed definition at the same address; numeric aliases for the same record are rejected. This is an import path for original assets, not a requirement to supply a base cache.

Maps and interfaces still use Runic's typed authoring format.
