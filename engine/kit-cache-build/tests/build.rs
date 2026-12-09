//! Round trip: build the fixture cache source (`engine/fixtures/cache-source`, a copy of the
//! hello game's) with `kit_cache::build`, read it back through `Definitions`, and check every
//! definition and the map square's collision.

use std::path::{Path, PathBuf};

use kit_cache::{AssetSource, config_group};
use kit_cache::{Definitions, EnumType, LocType, NpcType, ObjType, Param, StructType, VarbitType};
use kit_cache_build::build::{CacheWriter, Source, Transform, build_dir};
use kit_cache_build::cs2;
use kit_world::flag::{FLOOR, FLOOR_DECORATION, OBJECT, WALL_EAST, WALL_WEST};
use kit_world::{
    CollisionSquare, CollisionWorld, LocShape, SceneSource, build_collision_file, loc_placements,
};

fn hello() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../fixtures/cache-source")
}

fn transforms(t: &Option<Transform>) -> (i32, i32, Vec<i32>) {
    t.as_ref().map_or((-1, -1, Vec::new()), |t| {
        let mut states = t.states.clone();
        states.push(t.default);
        (t.varbit, t.varp, states)
    })
}

#[test]
fn hello_cache_round_trips() {
    let out = std::env::temp_dir().join(format!("kit-cache-build-{}", std::process::id()));
    build_dir(&hello(), &out, None).unwrap();
    let defs = Definitions::open_dat2(&out).unwrap();
    let src = Source::read(&hello()).unwrap();
    let raw = |group, id| defs.source().config(group, id).unwrap();

    for d in &src.objs {
        let mut want = ObjType::default();
        want.name = d.name.clone().unwrap_or(want.name);
        want.stackable = d.stackable;
        want.cost = d.cost.unwrap_or(want.cost);
        want.members = d.members;
        want.tradable = d.tradable;
        want.weight = d.weight.unwrap_or(0);
        want.wear_pos = d.wear_pos;
        want.cert_link = d.cert_link;
        want.cert_template = d.cert_template;
        want.bought_link = d.bought_link;
        want.bought_template = d.bought_template;
        want.placeholder_link = d.placeholder_link;
        want.placeholder_template = d.placeholder_template;
        want.params = d.params.clone();
        want.iops = d.iops.clone().unwrap_or(want.iops);
        want.ops = d.ops.clone().unwrap_or(want.ops);
        let got = ObjType::decode(raw(config_group::OBJ, d.id).as_deref());
        assert_eq!(got, want, "obj {}", d.id);
    }
    assert_eq!(defs.objs().len(), src.objs.len());
    // The noted hat takes its name from the hat through the loader.
    let noted = defs.obj(2).unwrap();
    assert_eq!((noted.name.as_str(), noted.stackable), ("Hello hat", true));

    for d in &src.npcs {
        let (transform_varbit, transform_varp, transforms) = transforms(&d.transform);
        let want = NpcType {
            name: d.name.clone().unwrap_or("null".into()),
            size: d.size.unwrap_or(1),
            actions: d.actions.clone().unwrap_or_default(),
            transform_varbit,
            transform_varp,
            transforms,
        };
        assert_eq!(defs.npcs()[&d.id], want, "npc {}", d.id);
    }

    for d in &src.locs {
        let (transform_varbit, transform_varp, transforms) = transforms(&d.transform);
        let clip_type = d.clip_type.unwrap_or(2);
        let want = LocType {
            size_x: d.size_x.unwrap_or(1),
            size_y: d.size_y.unwrap_or(1),
            clip_type,
            blocks_projectile: d.blocks_projectile.unwrap_or(clip_type != 0),
            name: d.name.clone().unwrap_or("null".into()),
            actions: d.actions.clone().unwrap_or_default(),
            transform_varbit,
            transform_varp,
            transforms,
            support_items: d.support_items.map_or(-1, i32::from),
            types: d.models.iter().map(|m| m.shape).collect(),
            block_access: d.block_access.unwrap_or(0),
        };
        assert_eq!(defs.loc(d.id).unwrap(), Some(want), "loc {}", d.id);
    }

    for d in &src.enums {
        let mut want = EnumType {
            default_int: d.default_int.unwrap_or(0),
            default_str: d.default_str.clone().unwrap_or("null".into()),
            ..EnumType::default()
        };
        for (&k, v) in &d.values {
            want.keys.push(k);
            match v {
                Param::Int(v) => want.int_values.push(*v),
                Param::Str(s) => want.str_values.push(s.clone()),
            }
        }
        assert_eq!(defs.enum_type(d.id).unwrap(), Some(want), "enum {}", d.id);
    }
    for d in &src.structs {
        let want = StructType {
            params: d.params.clone(),
        };
        assert_eq!(
            defs.struct_type(d.id).unwrap(),
            Some(want),
            "struct {}",
            d.id
        );
    }
    for d in &src.varbits {
        let want = VarbitType {
            base_var: d.base_var,
            start_bit: d.start_bit,
            end_bit: d.end_bit,
        };
        assert_eq!(defs.varbit(d.id).unwrap(), Some(want), "varbit {}", d.id);
    }

    for m in &src.maps {
        check_map(&defs, m);
    }

    // Client assets: one archive each, a script that disassembles back to its source.
    let cache = kit_cache::Dat2Cache::open(&out.join("hello")).unwrap();
    let ids = |index| cache.index(index).unwrap().into_keys().collect::<Vec<_>>();
    assert_eq!(
        ids(7),
        [
            65000, 65001, 65002, 65010, 65011, 65012, 65013, 65020, 65021, 65022, 65023, 65024,
            65025, 65030
        ]
    );
    assert_eq!(
        ids(8),
        [8000, 8001, 8002, 8003, 8004, 8005, 8006, 8100, 8101, 8102]
    );
    // fonts/<id>.json: 256 glyph frames in sprite group <id>, 257 bytes of metrics in index 13.
    assert_eq!(ids(13), [8100, 8101, 8102]);
    let fonts = cache.index(13).unwrap();
    let sprites = cache.index(8).unwrap();
    for id in [8100, 8101, 8102] {
        let metrics = &fonts[&id][&0];
        assert_eq!(metrics.len(), 257, "font {id}");
        let g = &sprites[&id][&0];
        assert_eq!(u16::from_be_bytes([g[g.len() - 2], g[g.len() - 1]]), 256);
    }
    let (plain, bold) = (&fonts[&8101][&0], &fonts[&8102][&0]);
    assert!(plain[usize::from(b'A')] > 0 && plain[usize::from(b' ')] > 0);
    assert_eq!(plain[usize::from(b'\n')], 0);
    assert_eq!(bold[usize::from(b'A')], plain[usize::from(b'A')] + 1);
    assert_eq!((fonts[&8100][&0][256], plain[256]), (11, 12), "ascents");
    // sprites/8002.json's `name` is the archive's name hash, which the client's login finds.
    assert_eq!(
        cache.archive_named(8, "hello_titlebox").unwrap(),
        Some(8002)
    );
    assert_eq!(
        cache.archive_named(8, "hello_titlebutton").unwrap(),
        Some(8003)
    );
    assert_eq!(cache.archive_named(8, "titlebox").unwrap(), None);
    let interfaces = cache.index(3).unwrap();
    fn count(c: &[kit_cache_build::interface::Component]) -> usize {
        c.iter().map(|c| 1 + count(&c.children)).sum()
    }
    assert_eq!(interfaces[&1000].len(), count(&src.interfaces[0].1));
    let scripts = cache.index(12).unwrap();
    let (id, script) = &src.scripts[0];
    let back = cs2::disassemble(&scripts[id][&0]).unwrap();
    assert_eq!(&back, script);
    // Audio: sounds as mono 8-bit WAV, the track as its MIDI file, the patch on program 0.
    assert_eq!(ids(4), [20000, 20001, 20002]);
    assert_eq!(ids(6), [9000]);
    assert_eq!(ids(15), [0]);
    let file = |index, id| cache.index(index).unwrap()[&id][&0].clone();
    let wav = std::fs::read(hello().join("sounds/20000.wav")).unwrap();
    let sound = kit_cache_build::audio::encode_wav(&wav).unwrap();
    assert_eq!(file(4, 20000), sound);
    let frames = (wav.len() as u32 - 44) / 2;
    assert_eq!(
        sound[40..44],
        frames.to_le_bytes(),
        "16-bit to 8-bit, frame for frame"
    );
    // The OGG decoded to mono 8-bit, with its loop from sounds/20002.json as a smpl chunk.
    let ogg = file(4, 20002);
    let frames = u32::from_le_bytes(ogg[40..44].try_into().unwrap()) as usize;
    let smpl = 44 + frames + (frames & 1);
    assert_eq!(&ogg[smpl..smpl + 4], b"smpl");
    assert_eq!(
        ogg[smpl + 8 + 44..smpl + 8 + 52],
        [4410u32.to_le_bytes(), 8399u32.to_le_bytes()].concat()
    );
    let mid = std::fs::read(hello().join("music/9000.mid")).unwrap();
    assert_eq!(file(6, 9000), mid);
    let patch = src.audio.patches[0].1.clone();
    assert_eq!(file(15, 0), patch);
    std::fs::remove_dir_all(&out).unwrap();
}

fn check_map(defs: &Definitions, m: &kit_cache_build::build::MapSquare) {
    let mut got: Vec<_> = loc_placements(&defs.map_locs(m.x, m.y).unwrap())
        .iter()
        .map(|p| (p.id, p.x, p.y, p.level, p.shape, p.rotation))
        .collect();
    let mut want: Vec<_> = m
        .locs
        .iter()
        .map(|l| {
            let v = |b: u8| i32::from(b);
            (
                l.id as i32,
                v(l.x),
                v(l.y),
                v(l.level),
                v(l.shape),
                v(l.rotation),
            )
        })
        .collect();
    got.sort();
    want.sort();
    assert_eq!(got, want, "locs of {},{}", m.x, m.y);

    let (mx, my) = (m.x as i32, m.y as i32);
    let file = build_collision_file(mx, my, &mut Scene(defs)).unwrap();
    let mut world = CollisionWorld::new();
    world.insert(mx, my, CollisionSquare::decode(&file).unwrap());
    let flag = |x: i32, y: i32| world.flag_at(mx * 64 + x, my * 64 + y, 0).unwrap();
    let walk = m.walk.as_ref().unwrap();
    for (row, line) in walk.iter().enumerate() {
        for (x, c) in line.chars().enumerate() {
            let (x, y) = (x as i32, 63 - row as i32);
            assert_eq!(flag(x, y) & FLOOR != 0, c == '#', "floor at {x},{y}");
        }
    }
    // Signpost, fence (west wall, no projectile bits), flowers, rug, rotated 2x1 table.
    assert_eq!(flag(24, 18), OBJECT | 0x20000);
    assert_eq!(flag(10, 10), WALL_WEST);
    assert_eq!(flag(9, 10), WALL_EAST);
    assert_eq!(flag(20, 25), 0);
    assert_eq!(flag(21, 25), FLOOR_DECORATION);
    assert_eq!(
        (flag(26, 20), flag(26, 21), flag(27, 20)),
        (OBJECT | 0x20000, OBJECT | 0x20000, 0)
    );
}

struct Scene<'a>(&'a Definitions);

impl SceneSource for Scene<'_> {
    fn terrain(&mut self, x: i32, y: i32) -> Option<Vec<u8>> {
        self.0.map_terrain(x as u32, y as u32)
    }
    fn locs(&mut self, x: i32, y: i32) -> Option<Vec<u8>> {
        self.0.map_locs(x as u32, y as u32)
    }
    fn loc_type(&mut self, id: u32) -> LocShape {
        let t = self
            .0
            .loc(id)
            .unwrap()
            .unwrap_or_else(|| LocType::decode(None));
        LocShape {
            size_x: t.size_x.into(),
            size_y: t.size_y.into(),
            clip_type: t.clip_type.into(),
            blocks_projectile: t.blocks_projectile,
        }
    }
}

#[test]
fn rejects_bad_source() {
    let dir = std::env::temp_dir().join(format!("kit-cache-bad-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("obj.json"), r#"[{ "id": 0, "name": "Snow ☃" }]"#).unwrap();
    assert!(
        Source::read(&dir)
            .unwrap()
            .encode_into(&mut CacheWriter::default())
            .is_err()
    );
    std::fs::write(dir.join("obj.json"), r#"[{ "id": 0, "nmae": "typo" }]"#).unwrap();
    assert!(Source::read(&dir).is_err());
    std::fs::remove_file(dir.join("obj.json")).unwrap();
    // A font file that is missing, or not a font.
    std::fs::create_dir_all(dir.join("fonts")).unwrap();
    std::fs::write(
        dir.join("fonts/1.json"),
        r#"{ "file": "x.ttf", "size": 12 }"#,
    )
    .unwrap();
    assert!(Source::read(&dir).is_err());
    std::fs::write(dir.join("fonts/x.ttf"), "not a font").unwrap();
    assert!(Source::read(&dir).is_err());
    std::fs::remove_dir_all(dir.join("fonts")).unwrap();
    for (path, bytes) in [
        ("sounds/1.wav", &b"not a wav"[..]),
        ("music/1.mid", b"RIFF0000WAVE"),
        ("sounds/1.ogg", b"OggS not really"),
        ("sounds/1.json", br#"{ "loop": [0, 1] }"#),
        (
            "patches/0.json",
            br#"{ "samples": [{ "keys": [0, 127], "sound": 1, "root_key": 128 }] }"#,
        ),
    ] {
        let file = dir.join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, bytes).unwrap();
        assert!(Source::read(&dir).is_err(), "{path}");
        std::fs::remove_file(&file).unwrap();
    }
    std::fs::remove_dir_all(Path::new(&dir)).unwrap();
}

/// An authored name moves to its archive: a base archive of the same name loses it.
#[test]
fn an_authored_name_replaces_another_archives() {
    let mut w = CacheWriter::default();
    for id in [1, 2] {
        w.put_archive(8, id, [(0, vec![id as u8])].into()).unwrap();
    }
    w.set_name(8, 1, "logo").unwrap();
    w.set_name(8, 1, "title").unwrap();
    w.set_name(8, 2, "logo").unwrap();
    assert!(w.set_name(8, 3, "missing").is_err());
    let out = std::env::temp_dir().join(format!("kit-cache-names-{}", std::process::id()));
    std::fs::create_dir_all(&out).unwrap();
    w.write(&out).unwrap();
    let cache = kit_cache::Dat2Cache::open(&out).unwrap();
    let named = |name| cache.archive_named(8, name).unwrap();
    assert_eq!((named("logo"), named("title")), (Some(2), Some(1)));
    std::fs::remove_dir_all(&out).unwrap();
}

#[test]
fn encrypts_loc_files_with_their_key() {
    let dir = std::env::temp_dir().join(format!("kit-cache-xtea-{}", std::process::id()));
    let (src, out) = (dir.join("src"), dir.join("out"));
    std::fs::create_dir_all(src.join("maps")).unwrap();
    std::fs::write(src.join("cache.json"), r#"{ "name": "x" }"#).unwrap();
    let square = r#"{ "x": 3, "y": 4, "xtea": [1, -2, 3, 4],
        "locs": [{ "id": 7, "x": 1, "y": 2 }, { "id": 40000, "x": 63, "y": 63, "level": 3 }] }"#;
    std::fs::write(src.join("maps/3_4.json"), square).unwrap();
    build_dir(&src, &out, None).unwrap();

    let cache = out.join("x");
    let read = || kit_cache::Dat2Cache::open(&cache).unwrap().map_locs(3, 4);
    let ids: Vec<i32> = loc_placements(&read().unwrap().unwrap())
        .iter()
        .map(|p| p.id)
        .collect();
    assert_eq!(ids, [7, 40000]);
    // The key is served by map square, for a region rebuild.
    let opened = kit_cache::Dat2Cache::open(&cache).unwrap();
    assert_eq!(opened.map_key(3, 4), Some([1, -2, 3, 4]));
    assert_eq!(opened.map_key(3, 5), None);
    // Without its key the loc file does not decode.
    std::fs::write(cache.join("keys.json"), "{}").unwrap();
    assert!(read().is_err());
    std::fs::remove_dir_all(&dir).unwrap();
}

/// Every visual field encodes in a layout the engine's readers step over: the fields
/// written after them still decode.
#[test]
fn visual_fields_skip_in_engine_readers() {
    let dir = std::env::temp_dir().join(format!("kit-cache-visual-{}", std::process::id()));
    let (src, out) = (dir.join("src"), dir.join("out"));
    std::fs::create_dir_all(&src).unwrap();
    std::fs::write(src.join("cache.json"), r#"{ "name": "v" }"#).unwrap();
    let recolors = r#""recolor": [[1, 2], [3, 4]], "retexture": [[5, 6]]"#;
    std::fs::write(
        src.join("obj.json"),
        format!(
            r#"[{{ "id": 0, "name": "Cape", "examine": "A cape.", "model": 7, "zoom2d": 1, "xan2d": 2, "yan2d": 3,
            "offset_x2d": -4, "offset_y2d": 5, "male_models": [8, 9], "female_models": [10], "worn_offset": 6,
            "zan2d": 7, "resize": [64, 128, 256], "ambient": -10, "contrast": 3, "count_objs": [[1, 2], [3, 4]],
            {recolors}, "tradable": true, "params": {{ "1": 2 }} }}]"#
        ),
    )
    .unwrap();
    std::fs::write(
        src.join("npc.json"),
        format!(
            r#"[{{ "id": 0, "name": "Guard", "examine": "On guard.", "models": [1, 2], "chathead_models": [3],
            "idle_anim": 4, "walk_anim": 5, {recolors}, "transform": {{ "varp": 7, "states": [1] }} }}]"#
        ),
    )
    .unwrap();
    std::fs::write(
        src.join("loc.json"),
        format!(
            r#"[{{ "id": 1, "name": "Well", "examine": "Deep.", "anim": 9, {recolors}, "block_access": 3,
            "support_items": 1 }}]"#
        ),
    )
    .unwrap();
    build_dir(&src, &out, None).unwrap();
    let defs = Definitions::open_dat2(&out).unwrap();
    let raw = |group, id| defs.source().config(group, id).unwrap();

    let obj = ObjType::decode(raw(config_group::OBJ, 0).as_deref());
    assert_eq!((obj.name.as_str(), obj.tradable), ("Cape", true));
    assert_eq!(obj.params.get(&1), Some(&Param::Int(2)));
    let npc = defs.npcs()[&0].clone();
    assert_eq!((npc.name.as_str(), npc.transform_varp), ("Guard", 7));
    let loc = defs.loc(1).unwrap().unwrap();
    assert_eq!(
        (loc.name.as_str(), loc.block_access, loc.support_items),
        ("Well", 3, 1)
    );
    std::fs::remove_dir_all(&dir).unwrap();
}

/// Upper levels, bridge flags and a PNG walk mask reach the engine's collision.
#[test]
fn map_levels_bridges_and_png_walk() {
    let dir = std::env::temp_dir().join(format!("kit-cache-levels-{}", std::process::id()));
    let (src, out) = (dir.join("src"), dir.join("out"));
    std::fs::create_dir_all(src.join("maps")).unwrap();
    std::fs::write(src.join("cache.json"), r#"{ "name": "l" }"#).unwrap();
    // Walk mask: one black pixel at x 3, y 3 (PNG row 60), the rest white.
    let mut pixels = vec![255u8; 64 * 64 * 3];
    pixels[(60 * 64 + 3) * 3..][..3].fill(0);
    let mut png_bytes = Vec::new();
    let mut enc = png::Encoder::new(&mut png_bytes, 64, 64);
    enc.set_color(png::ColorType::Rgb);
    enc.write_header()
        .unwrap()
        .write_image_data(&pixels)
        .unwrap();
    std::fs::write(src.join("maps/walk.png"), png_bytes).unwrap();
    let mut rows = vec![".".repeat(64); 64];
    rows[63 - 7].replace_range(7..8, "b");
    rows[63 - 8].replace_range(8..9, "x");
    let square = serde_json::json!({
        "x": 1, "y": 1, "walk_png": "walk.png",
        "levels": { "1": { "tiles": rows, "legend": {
            "b": { "blocked": true, "bridge": true }, "x": { "blocked": true } } } }
    });
    std::fs::write(src.join("maps/1_1.json"), square.to_string()).unwrap();
    build_dir(&src, &out, None).unwrap();

    let defs = Definitions::open_dat2(&out).unwrap();
    let file = build_collision_file(1, 1, &mut Scene(&defs)).unwrap();
    let mut world = CollisionWorld::new();
    world.insert(1, 1, CollisionSquare::decode(&file).unwrap());
    let floor = |x: i32, y: i32, level| world.flag_at(64 + x, 64 + y, level).unwrap() & FLOOR != 0;
    assert!(floor(3, 3, 0) && !floor(4, 3, 0));
    // A blocked level 1 tile stays on level 1; over a bridge it blocks the tile below.
    assert!(floor(8, 8, 1) && !floor(8, 8, 0));
    assert!(floor(7, 7, 0));
    std::fs::remove_dir_all(&dir).unwrap();
}

/// Identity kits (config group 3) carry the opcodes the client's `IdkType` decodes; hello's
/// four kits are the ones its appearance names.
#[test]
fn idks_encode() {
    let dir = std::env::temp_dir().join(format!("kit-cache-idk-{}", std::process::id()));
    let (src, out) = (dir.join("src"), dir.join("out"));
    std::fs::create_dir_all(&src).unwrap();
    std::fs::write(src.join("cache.json"), r#"{ "name": "k" }"#).unwrap();
    std::fs::write(
        src.join("idk.json"),
        r#"[{ "id": 7, "body_part": 2, "models": [300, 301], "chathead_models": [-1, 302],
            "recolor": [[1, 2]], "retexture": [[3, 4]], "non_selectable": true },
            { "id": 8 }]"#,
    )
    .unwrap();
    build_dir(&src, &out, None).unwrap();
    let defs = Definitions::open_dat2(&out).unwrap();
    let raw = |id| {
        defs.source()
            .config(config_group::IDK, id)
            .unwrap()
            .unwrap()
    };
    #[rustfmt::skip]
    let full = [1, 2, 2, 2, 1, 44, 1, 45, 3, 40, 1, 0, 1, 0, 2, 41, 1, 0, 3, 0, 4, 61, 1, 46, 0];
    assert_eq!(raw(7), full);
    assert_eq!(raw(8), [0]);
    std::fs::write(
        src.join("idk.json"),
        r#"[{ "id": 1, "chathead_models": [1, 2, 3, 4, 5, 6] }]"#,
    )
    .unwrap();
    assert!(build_dir(&src, &dir.join("bad"), None).is_err());

    std::fs::remove_dir_all(&dir).unwrap();
}

/// Spot animations (config group 13) carry the opcodes the client's `SpotAnimType` decodes,
/// in hello and in a fuller one; obj icon fields encode as the client's `ObjType` reads them.
#[test]
fn spotanims_and_obj_icons_encode() {
    let dir = std::env::temp_dir().join(format!("kit-cache-spot-{}", std::process::id()));
    let (src, out) = (dir.join("src"), dir.join("out"));
    std::fs::create_dir_all(&src).unwrap();
    std::fs::write(src.join("cache.json"), r#"{ "name": "s" }"#).unwrap();
    std::fs::write(
        src.join("spotanim.json"),
        r#"[{ "id": 5, "model": 300, "seq": 2, "scale_xz": 64, "scale_y": 256, "rotation": 90,
            "ambient": 10, "contrast": 20, "recolor": [[1, 2]], "retexture": [[3, 4]] },
            { "id": 6, "model": 7 }]"#,
    )
    .unwrap();
    std::fs::write(
        src.join("obj.json"),
        r#"[{ "id": 0, "zan2d": 7, "resize": [64, 128, 256], "ambient": -10, "contrast": 3, "count_objs": [[1, 2]] }]"#,
    )
    .unwrap();
    build_dir(&src, &out, None).unwrap();
    let defs = Definitions::open_dat2(&out).unwrap();
    let raw = |group, id| defs.source().config(group, id).unwrap().unwrap();
    #[rustfmt::skip]
    let full = [1, 1, 44, 2, 0, 2, 4, 0, 64, 5, 1, 0, 6, 0, 90, 7, 10, 8, 20, 40, 1, 0, 1, 0, 2, 41, 1, 0, 3, 0, 4, 0];
    assert_eq!(raw(config_group::SPOTANIM, 5), full);
    assert_eq!(raw(config_group::SPOTANIM, 6), [1, 0, 7, 0]);
    #[rustfmt::skip]
    let obj = [95, 0, 7, 100, 0, 1, 0, 2, 110, 0, 64, 111, 0, 128, 112, 1, 0, 113, 246, 114, 3, 0];
    assert_eq!(raw(config_group::OBJ, 0), obj);

    std::fs::write(
        src.join("spotanim.json"),
        r#"[{ "id": 1, "model": 1, "rotation": 360 }]"#,
    )
    .unwrap();
    assert!(build_dir(&src, &dir.join("bad"), None).is_err());
    let hello = Source::read(&hello()).unwrap();
    assert_eq!(hello.spotanims.len(), 1);
    std::fs::remove_dir_all(&dir).unwrap();
}

/// Health bars (group 33) and hitsplats (group 32): every opcode byte for byte.
#[test]
fn health_bars_and_hitsplats_encode() {
    let dir = std::env::temp_dir().join(format!("kit-cache-hud-{}", std::process::id()));
    let (src, out) = (dir.join("src"), dir.join("out"));
    std::fs::create_dir_all(&src).unwrap();
    std::fs::write(src.join("cache.json"), r#"{ "name": "h" }"#).unwrap();
    std::fs::write(
        src.join("healthbar.json"),
        r#"[{ "id": 3, "front_sprite": 300, "back_sprite": 40000, "width": 30, "width_padding": 2,
            "duration": 70, "fade_start": 20, "priority": 250, "evict_priority": 9 },
            { "id": 4 }]"#,
    )
    .unwrap();
    std::fs::write(
        src.join("hitsplat.json"),
        r#"[{ "id": 7, "font": 494, "color": 16711935, "left_sprite": 1, "left_sprite2": 2,
            "middle_sprite": 3, "right_sprite": 4, "text": "-%1", "x_offset": -5, "y_offset": 6,
            "text_offset_y": 1, "duration": 50, "fade_start": 30, "compare": 1 }]"#,
    )
    .unwrap();
    build_dir(&src, &out, None).unwrap();
    let defs = Definitions::open_dat2(&out).unwrap();
    let raw = |group, id| defs.source().config(group, id).unwrap().unwrap();
    #[rustfmt::skip]
    let bar = [2, 250, 3, 9, 5, 0, 70, 7, 1, 44, 8, 0x80, 0, 0x9c, 0x40, 11, 0, 20, 14, 30, 15, 2, 0];
    assert_eq!(raw(config_group::HEALTHBAR, 3), bar);
    assert_eq!(raw(config_group::HEALTHBAR, 4), [0]);
    #[rustfmt::skip]
    let splat = [
        1, 1, 238, 2, 255, 0, 255, 3, 0, 1, 4, 0, 2, 5, 0, 3, 6, 0, 4, 7, 255, 251,
        8, 0, b'-', b'%', b'1', 0, 9, 0, 50, 10, 0, 6, 12, 1, 13, 0, 1, 14, 0, 30, 0,
    ];
    assert_eq!(raw(config_group::HITSPLAT, 7), splat);

    std::fs::write(
        src.join("hitsplat.json"),
        r#"[{ "id": 1, "color": 16777216 }]"#,
    )
    .unwrap();
    assert!(build_dir(&src, &dir.join("bad"), None).is_err());
    std::fs::remove_dir_all(&dir).unwrap();
}

/// A glTF node animation becomes a framemap (index 1), frames (index 0) and a seq (config
/// group 12), byte for byte; hello's seqs play its own anims over its labelled models.
#[test]
fn seqs_frames_and_framemaps_encode() {
    let dir = std::env::temp_dir().join(format!("kit-cache-seq-{}", std::process::id()));
    let (src, out) = (dir.join("src"), dir.join("out"));
    std::fs::create_dir_all(src.join("anims")).unwrap();
    std::fs::write(src.join("cache.json"), r#"{ "name": "q" }"#).unwrap();
    // Node arm_5 at (0, 1, 0) turns 90 degrees about z over 0.08 s.
    let h = std::f32::consts::FRAC_1_SQRT_2;
    let bin: Vec<u8> = [0.0, 0.08, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, h, h]
        .iter()
        .flat_map(|f: &f32| f.to_le_bytes())
        .collect();
    std::fs::write(src.join("anims/7.bin"), &bin).unwrap();
    std::fs::write(
        src.join("anims/7.gltf"),
        r#"{ "scenes": [{ "nodes": [0] }], "nodes": [{ "name": "arm_5", "translation": [0, 1, 0] }],
        "animations": [{ "name": "swing", "samplers": [{ "input": 0, "output": 1 }],
            "channels": [{ "sampler": 0, "target": { "node": 0, "path": "rotation" } }] }],
        "accessors": [
            { "bufferView": 0, "componentType": 5126, "count": 2, "type": "SCALAR" },
            { "bufferView": 1, "componentType": 5126, "count": 2, "type": "VEC4" }],
        "bufferViews": [{ "buffer": 0, "byteLength": 8 }, { "buffer": 0, "byteOffset": 8, "byteLength": 32 }],
        "buffers": [{ "uri": "7.bin" }] }"#,
    )
    .unwrap();
    std::fs::write(
        src.join("seq.json"),
        r#"[{ "id": 3, "anim": 7, "animation": "swing", "frame_length": 2, "frame_step": 1,
            "max_loops": 2, "replay_mode": 1 }]"#,
    )
    .unwrap();
    build_dir(&src, &out, None).unwrap();
    let defs = Definitions::open_dat2(&out).unwrap();
    // Two frames of 2 cycles, file ids 0 and 1 of group 7; step back 1, 2 loops, replay 1.
    #[rustfmt::skip]
    let seq = [1, 0, 2, 0, 2, 0, 2, 0, 0, 0, 1, 0, 7, 0, 7, 2, 0, 1, 8, 2, 11, 1, 0];
    assert_eq!(
        defs.source().config(config_group::SEQ, 3).unwrap().unwrap(),
        seq
    );
    let cache = kit_cache::Dat2Cache::open(&out.join("q")).unwrap();
    // Origin, rotate, scale, translate; the origin has no labels, the rest label 5.
    let framemap = [4, 0, 2, 3, 1, 0, 1, 1, 1, 5, 5, 5];
    assert_eq!(cache.index(1).unwrap()[&7][&0], framemap);
    let frames = cache.index(0).unwrap().remove(&7).unwrap();
    assert_eq!(
        frames[&0],
        [0, 7, 4, 0, 0, 0, 0],
        "the rest pose moves nothing"
    );
    // At 0.04 s: origin y -128 (one tile up), roll 45 degrees (32 of 256), smart2 encoded.
    assert_eq!(frames[&1], [0, 7, 4, 2, 4, 0, 0, 0xbf, 0x80, 32 + 64]);

    std::fs::write(
        src.join("seq.json"),
        r#"[{ "id": 3, "anim": 7, "animation": "wave" }]"#,
    )
    .unwrap();
    let e = build_dir(&src, &dir.join("bad"), None).unwrap_err();
    assert!(e.to_string().contains("no animation"), "{e}");
    std::fs::write(
        src.join("seq.json"),
        r#"[{ "id": 3, "anim": 8, "animation": "swing" }]"#,
    )
    .unwrap();
    let e = build_dir(&src, &dir.join("bad"), None).unwrap_err();
    assert!(e.to_string().contains("no anims/8"), "{e}");
    std::fs::remove_dir_all(&dir).unwrap();

    // Hello: the Greeter's and the player's idle and walk.
    let out = std::env::temp_dir().join(format!("kit-cache-seq-hello-{}", std::process::id()));
    build_dir(&hello(), &out, None).unwrap();
    let defs = Definitions::open_dat2(&out).unwrap();
    let src = Source::read(&hello()).unwrap();
    let greeter = src.npcs.iter().find(|n| n.id == 0).unwrap();
    assert_eq!(
        (greeter.idle_anim, greeter.walk_anim),
        (Some(30000), Some(30001))
    );
    let cache = kit_cache::Dat2Cache::open(&out.join("hello")).unwrap();
    let frames = cache.index(0).unwrap();
    for (seq, group, count) in [
        (30000, 30000, 20),
        (30001, 30000, 10),
        (30002, 30001, 20),
        (30003, 30001, 10),
    ] {
        let raw = defs
            .source()
            .config(config_group::SEQ, seq)
            .unwrap()
            .unwrap();
        assert_eq!(u16::from_be_bytes([raw[1], raw[2]]), count, "seq {seq}");
        let high = 3 + 4 * count as usize;
        assert_eq!(
            u16::from_be_bytes([raw[high], raw[high + 1]]),
            group,
            "seq {seq}"
        );
        assert!(frames[&u32::from(group)].len() >= count as usize);
    }
    std::fs::remove_dir_all(&out).unwrap();
}

#[test]
fn original_encoded_records_build_without_base_cache() {
    let temp = std::env::temp_dir().join(format!("kit-native-records-{}", std::process::id()));
    let source = temp.join("source");
    let out = temp.join("out");
    std::fs::create_dir_all(source.join("records/2/6")).unwrap();
    std::fs::write(
        source.join("cache.json"),
        br#"{"name":"native-records","revision":237}"#,
    )
    .unwrap();
    // A complete authored loc record: name opcode, zero-terminated string, end.
    let loc = b"\x02Imported desk\0\0";
    std::fs::write(source.join("records/2/6/61010.bin"), loc).unwrap();
    build_dir(&source, &out, None).unwrap();
    let defs = Definitions::open_dat2(&out).unwrap();
    assert_eq!(
        defs.source()
            .config(config_group::LOC, 61010)
            .unwrap()
            .unwrap(),
        loc
    );
    // Numeric aliases must not silently replace another authored record.
    std::fs::write(source.join("records/2/6/061010.bin"), loc).unwrap();
    assert!(
        Source::read(&source)
            .err()
            .unwrap()
            .to_string()
            .contains("duplicate")
    );
    std::fs::remove_file(source.join("records/2/6/061010.bin")).unwrap();
    std::fs::create_dir_all(source.join("records/255")).unwrap();
    assert!(
        Source::read(&source)
            .err()
            .unwrap()
            .to_string()
            .contains("unsupported")
    );
    std::fs::remove_dir_all(temp).unwrap();
}
