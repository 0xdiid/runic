// @test-environment: unit
// The hello game's authored cache (kit-cache-build, docs/CACHE-AUTHORING.md) read
// through the client's own loaders.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { IndexType } from "@runic/cache/IndexType";
import { getCacheLoaderFactory } from "../rs/cache/loader/CacheLoaderFactory";
import { Cs2Vm } from "../rs/cs2/Cs2Vm";
import { computeTextureCoords } from "../rs/model/TextureMapper";
import { NpcModelLoader } from "../rs/config/npctype/NpcModelLoader";
import type { TextureLoader } from "../rs/texture/TextureLoader";
import { parseScriptFromBytes } from "../rs/cs2/Script";
import { Scene } from "../rs/scene/Scene";
import type { UnderlayFloorType } from "../rs/config/floortype/UnderlayFloorType";
import { SceneBuilder } from "../rs/scene/SceneBuilder";
import { SpriteLoader } from "../rs/sprite/SpriteLoader";
import { BitmapFont } from "../rs/font/BitmapFont";
import { SoundEffectLoader } from "../rs/audio/SoundEffectLoader";
import { MusicPatch } from "../game/audio/music/patch/MusicPatch";
import { MusicTrack } from "../game/audio/music/patch/MusicTrack";
import { SoundCache } from "../game/audio/music/patch/SoundCache";
import { WidgetLoader } from "../widgets/WidgetLoader";
import { ConfigType } from "@runic/cache/ConfigType";
import { ArchiveHealthBarDefinitionLoader } from "../rs/config/healthbar/HealthBarDefinitionLoader";
import { ArchiveHitSplatTypeLoader } from "../rs/config/hitsplat/HitSplatTypeLoader";
import { buildAuthoredCache, helloSource as source } from "./authoredCache";

const built = buildAuthoredCache(source);
const f = getCacheLoaderFactory(built.info, built.cacheSystem);
const read = (name: string) => JSON.parse(fs.readFileSync(path.join(source, `${name}.json`), "utf8"));

for (const d of read("obj")) {
    const o = f.getObjTypeLoader().load(d.id);
    if (d.name) assert.equal(o.name, d.name, `obj ${d.id}`);
    if (d.cost !== undefined) assert.equal(o.price, d.cost);
    if (d.iops) assert.deepEqual(o.inventoryActions, d.iops);
    if (d.model !== undefined) assert.deepEqual([o.model, o.zoom2d, o.xan2d, o.yan2d], [d.model, d.zoom2d, d.xan2d, d.yan2d]);
    assert.equal(o.examine, d.examine);
    for (const [k, v] of Object.entries(d.params ?? {})) assert.equal(o.params?.get(Number(k)), v);
    if (d.resize) {
        assert.deepEqual([o.zan2d, o.resizeX, o.resizeY, o.resizeZ], [d.zan2d, ...d.resize]);
        assert.deepEqual([o.ambient, o.contrast], [d.ambient, d.contrast * 5]);
    }
}
for (const d of read("spotanim")) {
    const sp = f.getSpotAnimTypeLoader().load(d.id);
    assert.deepEqual([sp.modelId, sp.sequenceId, sp.widthScale, sp.heightScale], [d.model, d.seq, d.scale_xz, d.scale_y]);
    assert.deepEqual([sp.ambient, sp.contrast], [d.ambient, d.contrast]);
    if (d.recolor) assert.deepEqual([sp.recolorFrom, sp.recolorTo], [d.recolor.map((r: number[]) => r[0]), d.recolor.map((r: number[]) => r[1])]);
}
for (const d of read("idk")) {
    const k = f.getIdkTypeLoader().load(d.id);
    assert.deepEqual([k.bodyPartyId, k.modelIds, k.ifModelIds[0], k.nonSelectable], [d.body_part, d.models, d.chathead_models?.[0] ?? -1, false]);
}
// Every IdkType field, from a source of its own.
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idk-src-"));
    fs.writeFileSync(path.join(dir, "cache.json"), JSON.stringify({ name: "k" }));
    fs.writeFileSync(path.join(dir, "idk.json"), JSON.stringify([
        { id: 7, body_part: 9, models: [300, 301], chathead_models: [-1, 302], recolor: [[1, 2]], retexture: [[3, 4]], non_selectable: true },
    ]));
    const kits = buildAuthoredCache(dir);
    const k = getCacheLoaderFactory(kits.info, kits.cacheSystem).getIdkTypeLoader().load(7);
    assert.deepEqual([k.bodyPartyId, k.modelIds, k.ifModelIds, k.nonSelectable], [9, [300, 301], [-1, 302, -1, -1, -1], true]);
    assert.deepEqual([k.recolorFrom, k.recolorTo, k.retextureFrom, k.retextureTo], [[1], [2], [3], [4]]);
    kits.dispose();
    fs.rmSync(dir, { recursive: true });
}
// Health bars and hitsplats: hello's, and every field from a source of its own.
const hud = (c: typeof built) => {
    const configs = c.cacheSystem.getIndex(IndexType.DAT2.configs);
    return {
        bar: new ArchiveHealthBarDefinitionLoader(c.info, configs.getArchive(ConfigType.OSRS.healthBar)),
        splat: new ArchiveHitSplatTypeLoader(c.info, configs.getArchive(ConfigType.OSRS.hitSplat)),
    };
};
{
    const [bar] = read("healthbar"), [splat] = read("hitsplat");
    const h = hud(built), b = h.bar.load(bar.id), t = h.splat.load(splat.id);
    assert.deepEqual([b.frontSpriteId, b.backSpriteId, b.width, b.int5], [bar.front_sprite, bar.back_sprite, bar.width, bar.duration]);
    assert.deepEqual([t.fontId, t.middleSpriteId, t.textPattern, t.displayCycles], [splat.font, splat.middle_sprite, splat.text, splat.duration]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hud-src-"));
    fs.writeFileSync(path.join(dir, "cache.json"), JSON.stringify({ name: "h" }));
    fs.writeFileSync(path.join(dir, "healthbar.json"), JSON.stringify([
        { id: 3, front_sprite: 300, back_sprite: 40000, width: 40, width_padding: 2, duration: 90, fade_start: 20, priority: 250, evict_priority: 9 },
    ]));
    fs.writeFileSync(path.join(dir, "hitsplat.json"), JSON.stringify([
        { id: 7, font: 494, color: 0xff00ff, left_sprite: 1, left_sprite2: 2, middle_sprite: 3, right_sprite: 4, text: "-%1",
          x_offset: -5, y_offset: 6, text_offset_y: 1, duration: 50, fade_start: 30, compare: 1 },
    ]));
    const own = buildAuthoredCache(dir), o = hud(own);
    const b2 = o.bar.load(3), t2 = o.splat.load(7);
    assert.deepEqual([b2.frontSpriteId, b2.backSpriteId, b2.width, b2.widthPadding, b2.int5, b2.int3, b2.int1, b2.int2], [300, 40000, 40, 2, 90, 20, 250, 9]);
    assert.deepEqual([t2.fontId, t2.textColor, t2.leftSpriteId, t2.leftSpriteId2, t2.middleSpriteId, t2.rightSpriteId], [494, 0xff00ff, 1, 2, 3, 4]);
    assert.deepEqual([t2.textPattern, t2.xOffset, t2.yOffset, t2.textOffsetY, t2.displayCycles, t2.fadeStartCycle, t2.compareType], ["-%1", -5, 6, 1, 50, 30, 1]);
    own.dispose();
    fs.rmSync(dir, { recursive: true });
}
for (const d of read("npc")) {
    const n = f.getNpcTypeLoader().load(d.id);
    assert.equal(n.name, d.name);
    assert.equal(n.size, d.size ?? 1);
    if (d.actions) assert.deepEqual([...n.actions].map((a) => a ?? null), d.actions);
    assert.equal(n.desc, d.examine);
    assert.deepEqual(n.modelIds, d.models);
    if (d.chathead_models) assert.deepEqual(n.chatheadModelIds, d.chathead_models);
    assert.deepEqual([n.idleSeqId, n.walkSeqId], [d.idle_anim ?? -1, d.walk_anim ?? -1]);
    if (d.recolor) assert.deepEqual([n.recolorFrom, n.recolorTo], [d.recolor.map((r: number[]) => r[0]), d.recolor.map((r: number[]) => r[1])]);
}
for (const d of read("loc")) {
    const l = f.getLocTypeLoader().load(d.id);
    assert.equal(l.name, d.name);
    assert.equal(l.sizeX, d.size_x ?? 1);
    assert.equal(l.clipType, d.clip_type ?? 2);
    assert.equal(l.desc, d.examine);
}
for (const d of read("enum")) {
    const e = f.getEnumTypeLoader()!.load(d.id);
    assert.deepEqual([...e.keys], Object.keys(d.values).map(Number));
    assert.deepEqual([...(e.stringValues ?? e.intValues)], Object.values(d.values));
}
const s = read("struct")[0];
assert.deepEqual(Object.fromEntries(f.getStructTypeLoader()!.load(s.id).params!), s.params);
const v = read("varbit")[0];
const varbit = f.getVarBitTypeLoader().load(v.id);
assert.deepEqual([varbit.baseVar, varbit.startBit, varbit.endBit], [v.base_var, v.start_bit, v.end_bit]);
const maps = f.getMapFileLoader();
assert(maps.getTerrainData(50, 50), "terrain for square 50,50");

// Floors and the square's terrain through the client's own terrain decoder.
const [underlay] = read("underlay"), [overlay] = read("overlay");
assert.equal((f.getUnderlayTypeLoader().load(underlay.id) as UnderlayFloorType).rgbColor, underlay.rgb);
const o = f.getOverlayTypeLoader().load(overlay.id);
assert.deepEqual([o.primaryRgb, o.secondaryRgb, o.hideUnderlay], [overlay.rgb, overlay.secondary_rgb, true]);
const square = JSON.parse(fs.readFileSync(path.join(source, "maps/50_50.json"), "utf8"));
const scene = new Scene(Scene.MAX_LEVELS, 64, 64);
new SceneBuilder(built.info, maps, f.getUnderlayTypeLoader(), f.getOverlayTypeLoader(), f.getLocTypeLoader(), undefined as any, new Map())
    .decodeTerrain(scene, maps.getTerrainData(50, 50)!, 0, 0, 50 * 64, 50 * 64, 50, 50);
for (let x = 0; x < 64; x++) {
    for (let y = 0; y < 64; y++) {
        const paint = square.legend[square.tiles[63 - y][x]] ?? {};
        const got = [scene.tileUnderlays[0][x][y], scene.tileOverlays[0][x][y], scene.tileRenderFlags[0][x][y]];
        const want = [square.underlay, paint.overlay ?? 0, square.walk[63 - y][x] === "#" ? 1 : 0];
        assert.deepEqual(got, want, `tile ${x},${y}`);
        if (paint.overlay) assert.deepEqual([scene.tileShapes[0][x][y], scene.tileRotations[0][x][y]], [paint.shape ?? 0, paint.rotation ?? 0]);
        assert.equal(scene.tileUnderlays[1][x][y], 0);
    }
}
assert(maps.getLocData(50, 50, new Map()), "locs for square 50,50");
// Model 65000 from models/65000.obj: (x, -y, -z) * 128, one face per triangle.
const obj = fs.readFileSync(path.join(source, "models/65000.obj"), "utf8").split("\n").map((l) => l.trim().split(/\s+/));
const verts = obj.filter((l) => l[0] === "v").map((l) => l.slice(1).map(Number)).map(([x, y, z]) => [x * 128, -y * 128, -z * 128].map((v) => Math.round(v) || 0));
const tris = obj.filter((l) => l[0] === "f").flatMap((l) => l.slice(2, -1).map((_, k) => [l[1], l[k + 2], l[k + 3]].map((i) => Number(i) - 1)));
const model = f.getModelLoader().getModel(65000)!;
assert.deepEqual([...Array(model.verticesCount).keys()].map((i) => [model.verticesX[i], model.verticesY[i], model.verticesZ[i]]), verts);
assert.deepEqual([...Array(model.faceCount).keys()].map((i) => [model.indices1[i], model.indices2[i], model.indices3[i]]), tris);
assert.equal(new Set(model.faceColors).size, 3, "one colour per material");
assert.equal(model.faceAlphas.filter((a) => a !== 0).length, 12, "the hat's d 0.9");

// Model 65001 (models/65001.obj, sign.mtl): texture 250 mapped by the board's vt, the
// board drawn at priority 10, and the groups' labels on vertices and faces.
const sign = f.getModelLoader().getModel(65001)!;
assert.deepEqual([...sign.faceTextures!], [-1, -1, 250, 250]);
assert.deepEqual([...sign.faceRenderPriorities], [0, 0, 10, 10]);
assert.deepEqual([...sign.faceSkins!], [1, 1, 2, 2]);
assert.deepEqual([...sign.vertexSkins!], [1, 1, 1, 1, 2, 2, 2, 2, 2]);
const corner = (i: number) => [sign.verticesX[i], sign.verticesY[i], sign.verticesZ[i]];
// P, M and N are the points at uv (0, 0), (1, 0) and (0, 1); OBJ's v is up, OSRS's down.
assert.deepEqual([sign.textureMappingP[0], sign.textureMappingM[0], sign.textureMappingN[0]].map(corner), [
    [-51, -154, -1],
    [0, -154, -1],
    [-51, -102, -1],
]);
// Model 65002 (models/65002.glb) is the sign exported as glTF: the client reads it the same.
const glb = f.getModelLoader().getModel(65002)!;
for (const k of ["verticesX", "verticesY", "verticesZ", "indices1", "indices2", "indices3", "faceColors",
    "faceTextures", "faceRenderPriorities", "faceSkins", "vertexSkins", "textureMappingP", "textureMappingM",
    "textureMappingN"] as const) {
    assert.deepEqual(Array.from(glb[k] as ArrayLike<number>), Array.from(sign[k] as ArrayLike<number>), `glb ${k}`);
}
const uvs = computeTextureCoords({ isSd: () => true } as unknown as TextureLoader, sign)!;
assert.deepEqual([...uvs.subarray(12, 18)].map((x) => Math.round(x * 100) / 100 + 0), [0, 1, 2, 1, 2, 0], "the board's first triangle");

// Seq 30000 (seq.json, anims/30000.gltf) on the Greeter (npc 0, model 65000, labels robe 1 and
// head 2): at 0.6 s the head has turned 12 degrees about the vertical through its node, the robe still.
const greeterType = f.getNpcTypeLoader().load(0);
const npcModels = new NpcModelLoader(f.getNpcTypeLoader(), f.getModelLoader(), f.getTextureLoader(),
    f.getSeqTypeLoader(), f.getSeqFrameLoader(), f.getSkeletalSeqLoader(), undefined as never);
const idle = f.getSeqTypeLoader().load(greeterType.idleSeqId);
assert.deepEqual([greeterType.idleSeqId, idle.frameIds.length, idle.frameLengths[0]], [30000, 20, 6]);
assert.equal(idle.frameIds[5], (30000 << 16) | 5);
const still = npcModels.getModel(greeterType, -1, -1)!;
const turned = npcModels.getModel(greeterType, 30000, 5)!;
const at = (m: typeof still, i: number) => [m.verticesX[i], m.verticesY[i], m.verticesZ[i]];
for (let i = 0; i < 8; i++) assert.deepEqual(at(turned, i), at(still, i), `robe vertex ${i}`);
for (let i = 8; i < 24; i++) {
    const [[x0, y0, z0], [x1, y1, z1]] = [at(still, i), at(turned, i)];
    assert.equal(y1, y0, `head vertex ${i} keeps its height`);
    assert(Math.abs(Math.hypot(x1, z1) - Math.hypot(x0, z0)) <= 2, `head vertex ${i} turns about the axis`);
    const angle = (Math.atan2(z1, x1) - Math.atan2(z0, x0) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
    // 9/256 of a turn (glTF's +x toward -z is model +x toward +z), give or take the rounding at this radius.
    assert(Math.abs(angle - (9 * Math.PI) / 128) < 1.5 / Math.hypot(x0, z0), `head vertex ${i} turns, ${angle}`);
}
assert.deepEqual(at(npcModels.getModel(greeterType, 30000, 0)!, 20), at(still, 20), "frame 0 is the rest pose");

// Sprite 8001 (sprites/8001.json): two trimmed frames, the second a coin inside a 16 px cell.
const frames = SpriteLoader.loadIntoIndexedSprites(built.cacheSystem.getIndex(IndexType.DAT2.sprites), 8001)!;
assert.equal(frames.length, 2);
assert.deepEqual([frames[1].xOffset, frames[1].yOffset, frames[1].subWidth, frames[1].subHeight], [5, 3, 4, 6]);
assert.deepEqual([frames[1].width, frames[1].height], [64, 64], "the group is the largest frame");

// Sprite 8000 from sprites/8000.png, pixel for pixel (8-bit RGBA PNG).
const png = readPng(fs.readFileSync(path.join(source, "sprites/8000.png")));
const sprite = SpriteLoader.loadIntoIndexedSprite(built.cacheSystem.getIndex(IndexType.DAT2.sprites), 8000)!;
assert.deepEqual([sprite.subWidth, sprite.subHeight], [png.width, png.height]);
for (let i = 0; i < png.width * png.height; i++) {
    const [r, g, b, a] = png.rgba.subarray(i * 4, i * 4 + 4);
    const alpha = sprite.alpha ? sprite.alpha[i] : sprite.pixels[i] === 0 ? 0 : 255;
    assert.equal(alpha, a, `alpha ${i}`);
    if (a !== 0) assert.equal(sprite.palette[sprite.pixels[i]], Math.max(1, (r << 16) | (g << 8) | b), `pixel ${i}`);
}
// Sprite 8002 carries an archive name (sprites/8002.json `name`), found the way the login looks up title sprites.
assert.equal(built.cacheSystem.getIndex(IndexType.DAT2.sprites).getArchiveId("hello_titlebox"), 8002);
const textures = f.getTextureLoader();
assert(textures.getTextureIds().includes(250));
assert.notEqual(textures.getAverageHsl(250), 0);

// Interface 1000: the component tree, depth first.
const group = new WidgetLoader(built.cacheSystem).loadWidgetGroup(1000)!;
const widgets = [...group.widgets.values()];
assert.deepEqual(widgets.map((w) => w.type), [0, 3, 5, 4, 6, 4]);
assert.deepEqual(widgets.map((w) => w.parentUid), [-1, ...Array(5).fill(1000 << 16)]);
assert.equal(widgets[2].spriteId, 8000);
assert.deepEqual([widgets[3].text, widgets[3].fontId, widgets[3].textShadowed], ["Hello!", 8102, true]);
assert.deepEqual([widgets[4].modelId, widgets[4].modelZoom], [65000, 700]);
assert.deepEqual([widgets[5].actions, widgets[5].onOp, widgets[5].flags], [["Close"], [20000, 1], 2]);

// Fonts 8100 to 8102, rasterized from fonts/PixelifySans.ttf: 1-bit glyphs on the baseline.
const plain = BitmapFont.tryLoad(built.cacheSystem, 8101)!;
const bold = BitmapFont.tryLoad(built.cacheSystem, 8102)!;
assert.equal(plain.ascent, 12);
assert.equal(BitmapFont.tryLoad(built.cacheSystem, 8100)!.ascent, 11);
const H = "H".charCodeAt(0);
assert.equal(plain.topBearings[H] + plain.heights[H], plain.ascent, "H sits on the baseline");
assert.equal(plain.kerning, undefined);
assert.equal(plain.measure("Hello, world!"), 68);
assert.equal(bold.measure("Hello, world!"), 68 + 13, "bold is a pixel wider a glyph");
assert(plain.glyphPixels[H]!.some((p) => p !== 0));

// Script 20000 decodes to its source and runs: one int arg plus one.
const scriptFile = built.cacheSystem.getIndex(IndexType.DAT2.clientScript).getArchive(20000).getFile(0)!;
const script = parseScriptFromBytes(20000, scriptFile.data);
assert.deepEqual([script.name, script.intArgCount, script.localIntCount], ["hello_add_one", 1, 1]);
assert.deepEqual([...script.instructions], [33, 0, 4000, 21]);
assert.deepEqual([...script.intOperands], [0, 1, 0, 0]);
const vm = new Cs2Vm({ widgetManager: { beginBatch() {}, endBatch() {} } } as any);
vm.execute(script, [41]);
assert.equal(vm.lastError, null);
assert.equal(vm.intStack[vm.intStackSize - 1], 42);

// Audio: sound 20000 (sounds/20000.wav, 16-bit) through the sound effect loader, the track as
// its MIDI file, and patch 0: sound 20001 at its own pitch on middle C below key 67, and above
// it sound 20002 (an OGG with a loop) looped on key 72.
const wav = fs.readFileSync(path.join(source, "sounds/20000.wav"));
const sounds = new SoundEffectLoader(built.info, built.cacheSystem);
const chime = sounds.load(20000)!;
assert.equal(chime.sampleRate, 22050);
assert.equal(chime.samples.length, (wav.length - 44) / 2);
assert.deepEqual([...chime.samples.subarray(100, 110)], [...Array(10).keys()].map((i) => wav.readInt16LE(44 + (100 + i) * 2) >> 8));
assert.deepEqual([chime.start, chime.end], [0, 0], "no loop");
const tone = sounds.load(20002)!;
assert.equal(tone.sampleRate, 22050);
assert.deepEqual([tone.start, tone.end], read("sounds/20002").loop);
const mid = fs.readFileSync(path.join(source, "music/9000.mid"));
const track = built.cacheSystem.getIndex(IndexType.DAT2.musicTracks).getFileSmart(9000)!.data;
assert.deepEqual(Buffer.from(MusicTrack.toMidi(track)!), mid);
const patch = MusicPatch.tryLoad(built.cacheSystem, 0)!;
assert.deepEqual(new Set(patch.sampleIds.subarray(0, 67)), new Set([(20001 << 2) + 1]));
assert.deepEqual(new Set(patch.sampleIds.subarray(67)), new Set([(20002 << 2) + 2 + 1]));
assert.equal((60 << 8) - patch.pitchOffsets[60], 0, "native pitch on the root key, not looped");
assert(patch.pitchOffsets[72] < 0, "looped");
assert.equal((72 << 8) - (patch.pitchOffsets[72] & 32767), -15, "tuned down 15/256 of a semitone");
assert.deepEqual([patch.volumes[60], patch.globalVolume, patch.pans[60], patch.exclusiveClasses[60]], [32, 40, 64, -1]);
assert.equal(patch.volumes[72], 24);
assert.equal(patch.envelopes[60].releaseEnvelope, undefined);
assert.deepEqual([...patch.envelopes[72].releaseEnvelope!], [0, 64, 8, 32, 24, 0]);
void new SoundCache(built.cacheSystem).method881(20001).then((raw) => {
    assert.equal(raw?.samples.length, 22050 * 1.2);
});
// Every patch field, from a source of its own: the layout kit-cache's audio.rs tests byte for byte.
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "patch-src-"));
    fs.writeFileSync(path.join(dir, "cache.json"), JSON.stringify({ name: "p" }));
    fs.mkdirSync(path.join(dir, "patches"));
    const envelope = {
        volume: [[0, 64], [10, 32]], volume_rate: 5, release: [[4, 16], [9, 0]], release_rate: 6,
        decay: 7, decay_modifier: 8, vibrato_rate: 9, vibrato_depth: 10, vibrato_delay: 11,
    };
    fs.writeFileSync(path.join(dir, "patches/3.json"), JSON.stringify({
        samples: [
            { keys: [0, 29], sound: 1, volume: 100 },
            { keys: [30, 59], sound: 2, root_key: 72, loop: true, pan: -64, exclusive_class: 3, envelope },
            { keys: [60, 89], sound: 1, pan: 64 },
            { keys: [100, 127], sound: 3, envelope: { vibrato_rate: 2 } },
        ],
        volume_curve: [[0, 64], [30, 64], [127, 32]],
        pan_curve: [[100, -4]],
    }));
    const c = buildAuthoredCache(dir);
    const p = MusicPatch.tryLoad(c.cacheSystem, 3)!;
    const at = (k: number) => [p.sampleIds[k], p.pitchOffsets[k], p.pans[k], p.exclusiveClasses[k]];
    // The one pan curve point shifts every key by -4.
    assert.deepEqual(at(0), [(1 << 2) + 1, 60 << 8, 60, -1]);
    assert.deepEqual(at(30), [(2 << 2) + 2 + 1, (72 << 8) - 32768, 0, 3], "clamped left");
    assert.deepEqual(at(60), [(1 << 2) + 1, 60 << 8, 124, -1]);
    assert.equal(p.sampleIds[95], 0, "silent");
    assert.deepEqual(at(127), [(3 << 2) + 1, 60 << 8, 60, -1]);
    // Volumes scale by the curve: 64 / 64 to key 30, 32 / 64 on key 127.
    assert.deepEqual([p.volumes[0], p.volumes[30], p.volumes[127], p.globalVolume], [100, 32, 16, 40]);
    const e = p.envelopes[30];
    assert.deepEqual([...e.volumeEnvelope!], [0, 64, 10, 32]);
    assert.deepEqual([...e.releaseEnvelope!], [0, 64, 4, 16, 9, 0]);
    assert.deepEqual(
        [e.volumeEnvelopeRate, e.releaseEnvelopeRate, e.decayRate, e.decayModifier, e.vibratoRate, e.vibratoDepth, e.vibratoDelay],
        [5, 6, 7, 8, 9, 10, 11],
    );
    assert.equal(p.envelopes[0], p.envelopes[60], "one node for the same envelope");
    assert.deepEqual([p.envelopes[0].volumeEnvelope, p.envelopes[0].decayRate], [undefined, 0]);
    assert.deepEqual([p.envelopes[127].vibratoRate, p.envelopes[127].vibratoDepth], [2, 0]);
    c.dispose();
    fs.rmSync(dir, { recursive: true });
}
built.dispose();
console.log("authored hello cache reads through the client loaders");

/** Non-interlaced 8-bit RGBA PNG to pixels. */
function readPng(file: Buffer): { width: number; height: number; rgba: Uint8Array } {
    const width = file.readUInt32BE(16), height = file.readUInt32BE(20);
    assert.deepEqual([file[24], file[25], file[28]], [8, 6, 0], "8-bit RGBA, not interlaced");
    const idat: Buffer[] = [];
    for (let at = 8; at < file.length; ) {
        const len = file.readUInt32BE(at);
        if (file.toString("latin1", at + 4, at + 8) === "IDAT") idat.push(file.subarray(at + 8, at + 8 + len));
        at += len + 12;
    }
    const raw = zlib.inflateSync(Buffer.concat(idat)), stride = width * 4, rgba = new Uint8Array(stride * height);
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        for (let x = 0; x < stride; x++) {
            const v = raw[y * (stride + 1) + 1 + x], i = y * stride + x;
            const a = x >= 4 ? rgba[i - 4] : 0, b = y > 0 ? rgba[i - stride] : 0, c = x >= 4 && y > 0 ? rgba[i - stride - 4] : 0;
            const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
            const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
            rgba[i] = (v + pred) & 0xff;
        }
    }
    return { width, height, rgba };
}
