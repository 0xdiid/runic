// @test-environment: unit
// The hello game in the client (CLI-14): its game.json alone gives the login screen a world
// and its own fonts, and its entry frames (welcome, handshake, client layout, custom widgets) and the
// sign's top-level open (ENG-65) reach the client as kit-server sends them, and its game messages
// get the plain chat a game without a gameframe chatbox shows (CLI-15). Its sky and fog are its own (ENG-76).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { encodeDownstream } from "@runic/protocol/wire";
import { encodeWith } from "@runic/protocol/wireRuntime";
import { clientGame } from "../tooling/vite-plugins.mjs";
import type { LoginRendererHost } from "../game/login/renderer/host";
import type { Gender } from "../rs/config/player/PlayerAppearance";
import { buildAuthoredCache, helloSource } from "./authoredCache";

const hello = JSON.parse(readFileSync(new URL("../../../games/hello/game.json", import.meta.url), "utf8"));
// What vite.config.mjs defines for RUNIC_GAME=games/hello.
(globalThis as any).__RUNIC_GAME__ = clientGame(hello);

// Imported after the define: ClientIds reads the game config at load.
async function main(): Promise<void> {
    const ids = await import("../common/gamemode/ClientIds");
    const { ClientState } = await import("../game/ClientState");
    const { getClientLayout, layoutRoot } = await import("../common/gamemode/ClientLayout");
    const { handleDownstream } = await import("../network/serverConnection/handlers/frame");
    const { subscribeWelcome, subscribeWidgetEvents } = await import("../network/serverConnection/subscriptions/ui");
    const { drawChatLine, fallbackChatLines, needsFallbackChat } = await import("../game/chat/FallbackChat");
    const { chatHistory } = await import("../rs/cs2/ChatHistory");
    const { loadCustomWidgetGroup } = await import("../widgets/custom/CustomWidgetGroups");
    const pack = await import("../../../games/hello/pack");

    // Login screen: no client module, one world named for the game, the fonts game.json names.
    assert.deepEqual(hello.client.modules, undefined);
    assert.deepEqual(ids.clientData.login?.worlds, [{ id: 1, population: 0, location: 0, activity: "Hello", properties: 0 }]);
    assert.equal(ClientState.worldId, 1);
    assert.deepEqual([ids.FONT_PLAIN_11, ids.FONT_PLAIN_12, ids.FONT_BOLD_12], [8100, 8101, 8102]);
    assert.equal(ids.INVENTORY_GROUP, -1);
    // No helm varbit, so the picker and minimap never read OSRS varbit 19105 (CLI-29).
    assert.equal(ids.VARBIT_HELM_DESTINATION, -1);
    // Its own login art, served from the game dir.
    assert.equal(ids.clientData.login?.background, "/game/login/background.png");
    assert.equal(ids.clientData.login?.music, 9000);
    assert.equal(ids.clientData.login?.logo, "/game/login/logo.png");
    // Its own sky and fog (game.json client.render), the rest the OSRS look.
    const { OSRS_RENDER, renderSettings } = await import("../render/RenderSettings");
    assert.deepEqual(renderSettings, { ...OSRS_RENDER, sky: [0x3b, 0x2a, 0x5c], fog: [0xd9, 0x82, 0x4b], fogStart: 0.3 });
    // Its title box and button are its own authored sprites, found by the names game.json gives.
    const { loadFonts, loadTitleSprites } = await import("../game/login/renderer/assets");
    const built = buildAuthoredCache(helloSource);
    const host = {} as LoginRendererHost;
    assert.equal(loadTitleSprites(host, built.cacheSystem), true);
    assert.deepEqual([host.titleboxSprite?.subWidth, host.titleboxSprite?.subHeight], [360, 200]);
    assert.deepEqual([host.titlebuttonSprite?.subWidth, host.titlebuttonSprite?.subHeight], [147, 41]);
    assert.equal(host.runesSprites, undefined);
    // Its login fonts are its own, rasterized from its TTF into the standalone cache.
    assert.equal(loadFonts(host, built.cacheSystem), true);
    assert.deepEqual([host.fontPlain11?.ascent, host.fontPlain12?.ascent, host.fontBold12?.ascent], [11, 12, 12]);
    assert(host.fontPlain12!.measure("Hello") > 0);
    // The loaders phased loading opens all open on the standalone cache (ENG-78): a config group or
    // index it does not author reads as empty, and a seq it lacks is a default with no frames.
    const { getCacheLoaderFactory } = await import("../rs/cache/loader/CacheLoaderFactory");
    const { IndexType } = await import("@runic/cache/IndexType");
    const { initPlayerSyncHuffman, getPlayerSyncHuffman } = await import("../game/sync/HuffmanProvider");
    const factory = getCacheLoaderFactory(built.info, built.cacheSystem);
    const seqs = factory.getSeqTypeLoader();
    assert.equal(seqs.load(808).getFrameLength(factory.getSeqFrameLoader(), 0), 0);
    // Counts are id ranges, so 0..count scans reach sparse authored ids (CLI-28): seqs 30000 to 30004.
    assert.deepEqual([seqs.getCount(), factory.getSpotAnimTypeLoader().getCount(), factory.getOverlayTypeLoader().getCount()], [30005, 8001, 301]);
    factory.getSkeletalSeqLoader?.();
    factory.getParamTypeLoader();
    factory.getVarcIntTypeLoader();
    assert.equal(factory.getLocTypeLoader().load(1).name, "Signpost");
    assert.equal(built.cacheSystem.indexExists(IndexType.DAT2.animations), true);
    assert.equal(built.cacheSystem.indexExists(IndexType.OSRS.graphicDefaults), false);
    assert.equal(built.cacheSystem.getIndex(IndexType.OSRS.graphicDefaults).getArchiveCount(), 0);
    // Its player wears its own kits (ENG-73): rules.json appearance kits, by the schema's kit slots.
    const rules = JSON.parse(readFileSync(new URL("../../../games/hello/data/rules.json", import.meta.url), "utf8"));
    const { PlayerAppearance } = await import("../rs/config/player/PlayerAppearance");
    const { PlayerModelLoader } = await import("../rs/config/player/PlayerModelLoader");
    const kits = rules.appearance.kits as number[];
    assert.deepEqual(kits.map((id) => factory.getIdkTypeLoader().load(id).modelIds), [[65010], [65011], [65012], [65013]]);
    const body = new PlayerModelLoader(factory.getIdkTypeLoader(), factory.getObjTypeLoader(), factory.getModelLoader(), factory.getTextureLoader());
    const model = body.buildStaticModel(new PlayerAppearance(0, rules.appearance.colors, kits));
    assert(model, "hello's player has a body");
    assert.equal(model.verticesCount, (2 + 1 + 3 + 2) * 8, "boxes: head 2, jaw 1, torso 3, arms 2");
    // It animates on its own seqs (ENG-72): rules.json anim names hello's idle and walk, whose
    // frames move its kits' labelled parts; the idle's first frame is the rest pose.
    const { Model } = await import("../rs/model/Model");
    const frames = factory.getSeqFrameLoader();
    const posed = (seq: number, frame: number) => {
        const m = Model.copyAnimated(model, false, true);
        m.animate(frames.load(seqs.load(seq).frameIds[frame])!, undefined, false);
        return [...m.verticesX, ...m.verticesY, ...m.verticesZ];
    };
    const rest = [...model.verticesX, ...model.verticesY, ...model.verticesZ];
    assert.deepEqual([rules.anim.idle, rules.anim.walk, rules.anim.run], [30002, 30003, 30003]);
    assert.deepEqual(posed(rules.anim.idle, 0), rest);
    const stride = posed(rules.anim.walk, 2);
    assert(stride.some((v, i) => v !== rest[i]), "a walk frame moves the body");
    assert.notDeepEqual(stride, posed(rules.anim.walk, 7), "the legs swap");
    // Its own schema (CLI-24): four kit slots, drawn by each kit's body part, and its own palettes.
    const { setAppearanceSchema, OSRS_APPEARANCE_SCHEMA } = await import("../game/sync/AppearanceSchema");
    setAppearanceSchema(rules.appearanceSchema);
    const own = body.buildStaticModel(new PlayerAppearance(0, rules.appearance.colors, kits))!;
    // Colour 0 (hair 9161) picks 6696, colour 1 (tunic 25011) picks 43698; the rest stay.
    assert.deepEqual([...new Set(own.faceColors)].sort((a, b) => a - b), [700, 4515, 4694, 6696, 43698]);
    // A kit slot missing a body part another slot wears gets no default: one head, not two.
    const moved = body.buildStaticModelFromEquipment(new PlayerAppearance(0, [0, 0, 0], [-1, 10, 30, 40]))!;
    assert.equal(moved.verticesCount, (2 + 3 + 2) * 8);
    // Its body follows its schema and data, not OSRS's (CLI-25). The hat (equip 0) hides kit 0,
    // which its schema slot pairs with it; wear_pos 2 and 3 name more appearance slots to hide.
    const { coveredParts } = await import("../rs/config/player/PlayerModelLoader");
    const hat = factory.getObjTypeLoader().load(1);
    assert.deepEqual(coveredParts(hat, 0), [0]);
    assert.deepEqual(coveredParts({ ...hat, wearPos2: 1, wearPos3: 5 } as typeof hat, 3), [1, 3]);
    const hatted = body.buildStaticModelFromEquipment(new PlayerAppearance(0, [0, 0, 0], kits), [1, -1, -1, -1, -1, -1])!;
    assert.equal(hatted.verticesCount, (1 + 3 + 2) * 8, "the hat hides the head kit");
    // Defaults: per kit slot, gender g's parts are g * 4 + slot; three colours.
    const male = PlayerAppearance.defaults(factory.getIdkTypeLoader(), 0);
    assert.deepEqual([male.kits, male.colors], [[10, 20, 30, 40], [0, 0, 0]]);
    assert.deepEqual(PlayerAppearance.defaults(factory.getIdkTypeLoader(), 2 as Gender).kits, [-1, -1, -1, -1]);
    // The chathead draws the kits whose parts have chathead models (head and jaw), defaulted when missing.
    const { PlayerChatheadFactory } = await import("../render/PlayerChatheadFactory");
    const heads = new PlayerChatheadFactory(factory.getModelLoader(), factory.getTextureLoader(), factory.getIdkTypeLoader(), factory.getObjTypeLoader());
    assert.equal(heads.get(new PlayerAppearance(0, [0, 0, 0], kits))?.verticesCount, (2 + 1) * 8);
    assert.equal(heads.get(new PlayerAppearance(0, [1, 0, 0], [-1, -1, 30, 40]))?.verticesCount, (2 + 1) * 8);
    // A worn item's chathead models come from the equip slots its schema names (CLI-27): a hood in
    // equip slot 4 with the tunic's model (three cubes) replaces the head kit, over the scarf's one.
    const hood = { ...factory.getObjTypeLoader().load(1), maleHeadModel: 65012 };
    const hoodLoader = { load: () => hood, getCount: () => 2, clearCache() {} } as any;
    const hooded = new PlayerChatheadFactory(factory.getModelLoader(), factory.getTextureLoader(), factory.getIdkTypeLoader(), hoodLoader);
    assert.equal(hooded.get(new PlayerAppearance(0, [0, 0, 0], kits, [-1, -1, -1, -1, 1, -1]))?.verticesCount, (3 + 1) * 8);
    // The design widget cycles its schema's palettes.
    const { paletteLength } = await import("../rs/config/player/PlayerDesignColors");
    assert.deepEqual([0, 1, 2].map(paletteLength), [2, 3, 0]);
    setAppearanceSchema(OSRS_APPEARANCE_SCHEMA);
    // No Huffman table: chat goes uncompressed both ways (the engine reads the same cache).
    initPlayerSyncHuffman(built.cacheSystem);
    assert.equal(getPlayerSyncHuffman(), undefined);
    // Its hitsplats (CLI-26): the overlay takes hitsplat 0 (HITSPLAT_DEFAULT), its sprite and its
    // font from the standalone cache, with no OSRS font or sprite to fall back on.
    assert.deepEqual([ids.HITSPLAT_DEFAULT, ids.HITSPLAT_SPRITE_DAMAGE, ids.HITSPLAT_SPRITE_BLOCK], [0, -1, -1]);
    (globalThis as any).self ??= globalThis; // PicoGL's bundle reads it at load
    const { HitsplatOverlay } = await import("../ui/devoverlay/HitsplatOverlay");
    const warnings: unknown[][] = [];
    const warn = console.warn;
    console.warn = (...a: unknown[]) => void warnings.push(a);
    const splats = new HitsplatOverlay({} as any, {
        getCacheSystem: () => built.cacheSystem,
        getLoadedCacheInfo: () => built.info,
        getVarValue: () => -1,
    }) as any;
    // No GL here: textures are stubs, the atlas keeps the font it was built from.
    splats.createTextureFromIndexedSprite = () => ({});
    splats.createDigitsAtlas = (font: unknown) => ({ font });
    splats.initAssetsFromCache();
    console.warn = warn;
    assert.deepEqual(warnings, []);
    assert.equal(splats.type?.fontId, 8100);
    assert.equal(splats.digits?.font.ascent, 11, "digits from font 8100");
    assert.equal(splats.getDefinitionSingleSprite(splats.type)?.w, 24, "its own badge, sprite 8006");
    assert.equal(splats.getDefinition(0)?.middleSpriteId, 8006);
    built.dispose();

    const send = (msg: unknown) => handleDownstream(encodeWith(encodeDownstream, msg as any), () => true);

    let tickMs = 0;
    subscribeWelcome((w) => (tickMs = w.tickMs));
    send({ type: "welcome", payload: { tickMs: 400, serverTime: 0 } });
    assert.equal(tickMs, 400);

    const widgets: any[] = [];
    subscribeWidgetEvents((w) => widgets.push(w));
    assert.equal(needsFallbackChat(), true, "no gameframe before the server sends its layout");
    const layout = pack.clientLayout();
    send({
        type: "frame",
        payload: {
            tick: 1,
            time: 0,
            vars: [],
            ui: [{ type: "widget", payload: { action: "set_root", groupId: 900 } }],
            chat: [],
            world: [],
            receipts: [],
            inventories: [],
            events: [
                { type: "handshake", payload: { id: 1, world: 1 } },
                { type: "client_layout", payload: layout },
                { type: "custom_widgets", payload: { groups: pack.customWidgets() } },
            ],
        },
    });
    assert.equal(ClientState.worldId, 1);
    assert.deepEqual(getClientLayout(), layout, "no OSRS gameframe or chatbox");
    assert.equal(layoutRoot(161), undefined);
    const sign = loadCustomWidgetGroup(900)!;
    assert.equal(sign.widgets.get((900 << 16) | 1)!.text, "Where to?");
    assert.deepEqual(
        widgets,
        [{ action: "set_root", groupId: 900, varps: {}, varbits: {}, hiddenUids: [], preScripts: [], postScripts: [] }],
        "the sign is the top-level interface",
    );
    assert.equal(needsFallbackChat(), true, "no chatbox in hello's layout");
    // OsrsClient files game messages and player sync's public chat into the chat history.
    let changes = 0;
    chatHistory.subscribe(() => changes++);
    chatHistory.addMessage("game", "Welcome to Hello.");
    chatHistory.addMessage(2, "<col=ff0000>hi</col>", "<img=1>Will");
    assert.deepEqual(fallbackChatLines(), ["Welcome to Hello.", "Will: hi"]);
    assert.equal(changes, 2);
    // The plain chat draws its lines in hello's FONT_PLAIN_12, its Pixelify bitmap font (CLI-23).
    (globalThis as any).OffscreenCanvas = class {
        constructor(readonly width: number, readonly height: number) {}
        getContext() {
            return { createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} };
        }
    };
    const drawn: number[][] = [];
    const canvas = { getContext: () => ({ drawImage: (_: unknown, x: number, y: number) => drawn.push([x, y]) }) } as any;
    drawChatLine(canvas, host.fontPlain12!, "Will: hi");
    assert.deepEqual([canvas.width, canvas.height], [host.fontPlain12!.measure("Will: hi") + 1, 12 + host.fontPlain12!.maxDescent + 1]);
    assert.equal(drawn.length, 2 * "Will: hi".length, "each glyph and its shadow");
    console.log("hello boots in the client");
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
