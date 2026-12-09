// @test-environment: unit
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { decodeAppearanceBinary } from "../game/sync/AppearanceDecoder";
import { PlayerSyncContext } from "../game/sync/PlayerSyncContext";
import { PlayerUpdateDecoder } from "../game/sync/PlayerUpdateDecoder";
import { npcPlayerMotion } from "../game/sync/NpcPlayerMotion";
import { PlayerAppearance } from "../rs/config/player/PlayerAppearance";
import { PlayerEcs } from "../game/ecs/PlayerEcs";
import { NpcModelLoader } from "../rs/config/npctype/NpcModelLoader";
import { getCacheLoaderFactory } from "../rs/cache/loader/CacheLoaderFactory";
import { buildAuthoredCache, helloSource } from "./authoredCache";

function decode(file: string) {
    const f = JSON.parse(readFileSync(path.join(__dirname,"../../../engine/fixtures",file),"utf8"));
    const bytes = Uint8Array.from(Buffer.from(f.packet,"hex"));
    const ctx = new PlayerSyncContext();ctx.setBase(f.baseX,f.baseY);ctx.setLocalIndex(f.id);
    const frame = new PlayerUpdateDecoder().decode(bytes,ctx,{packetSize:bytes.length,loopCycle:1});
    return decodeAppearanceBinary(frame.updateBlocks.get(f.id)!.appearance!.payload,f.schema)!;
}
const a = decode("player-npc-body.json");
assert.equal(a.npcTypeId,0,"NPC zero is a form, not an empty value");
assert.equal(a.name,"pip");assert.equal(a.combatLevel,3);
assert.equal(a.equipment[0],4151);assert.equal(a.equipment[11],1038);
assert.deepEqual(a.colors,[7,12]);assert.deepEqual(a.headIcons,{prayer:4});
const normal = decode("appearance-slot-bases.json");assert.equal(normal.npcTypeId,undefined);
assert.deepEqual(normal.kits,[300,2000,50]);assert.deepEqual(normal.equipment,a.equipment);
const human = new PlayerAppearance(0,[0],[1],[2]);
const body = new PlayerAppearance(0,[0],[1],[2],undefined,0);
assert.notEqual(human.getCacheKey(),body.getCacheKey());
assert.notEqual(body.getCacheKey(),new PlayerAppearance(0,[0],[1],[2],undefined,1).getCacheKey());
assert.equal(new PlayerAppearance(0,[0],[1],[2],undefined,-1).npcTypeId,undefined);
assert.deepEqual(npcPlayerMotion({idle:5,walk:6,run:-1}).run,6);
assert.equal(npcPlayerMotion({idle:5,walk:6,walkBack:-1}).walkBack,6);
assert.equal(npcPlayerMotion({idle:5,walk:6}).turnRight,5);
assert.equal(npcPlayerMotion({}).walk,-1,"missing template never uses humanoid sequences");

// The actual renderer's shared base-model path, using a non-OSRS authored body.
const built = buildAuthoredCache(helloSource);
try {
    const f = getCacheLoaderFactory(built.info,built.cacheSystem);
    const deps = {idkTypeLoader:f.getIdkTypeLoader(),objTypeLoader:f.getObjTypeLoader(),modelLoader:f.getModelLoader(),textureLoader:f.getTextureLoader(),
        npcTypeLoader:f.getNpcTypeLoader(),seqTypeLoader:f.getSeqTypeLoader(),seqFrameLoader:f.getSeqFrameLoader(),skeletalSeqLoader:f.getSkeletalSeqLoader(),varManager:undefined};
    const ecs = new PlayerEcs();const index=ecs.allocatePlayer(42);
    const npc = new PlayerAppearance(0,[],[],[123],undefined,0);
    ecs.setAppearance(index,npc);
    const model = ecs.ensureBaseForIndex(index,deps)!;assert.ok(model);
    const npcModels = new NpcModelLoader(deps.npcTypeLoader,deps.modelLoader,deps.textureLoader,deps.seqTypeLoader,deps.seqFrameLoader,deps.skeletalSeqLoader,undefined as never);
    const expected=npcModels.getModel(deps.npcTypeLoader.load(0),-1,-1)!;
    assert.equal(model.baseModel.verticesCount,expected.verticesCount);
    assert.deepEqual([...model.baseModel.verticesY],[...expected.verticesY],"NPC baseline is not translated to a human");
    assert.equal(ecs.ensureBaseForIndex(index,deps)!.baseModel,model.baseModel,"stable override reuses its geometry");
    const rules=JSON.parse(readFileSync(path.join(helloSource,"../data/rules.json"),"utf8"));
    ecs.setAppearance(index,new PlayerAppearance(0,rules.appearance.colors,rules.appearance.kits));
    const restored=ecs.ensureBaseForIndex(index,deps)!;assert.ok(restored);assert.notEqual(restored.baseModel,model.baseModel);
    assert.equal(ecs.getServerIdForIndex(index),42,"rendered body does not replace player identity");
    const motion = npcPlayerMotion(deps.npcTypeLoader.load(0).getMovementSeqSet(undefined as never));
    assert.equal(motion.idle,30000);assert.equal(motion.walk,30001);assert.equal(motion.run,30001);
    const animated=npcModels.getModel(deps.npcTypeLoader.load(0),motion.walk,2)!;
    assert.notDeepEqual([...animated.verticesX,...animated.verticesY,...animated.verticesZ], [...expected.verticesX,...expected.verticesY,...expected.verticesZ],"NPC walk animates its own skin groups");
    assert.deepEqual([...model.baseModel.verticesY],[...expected.verticesY],"animated frame leaves cached base untouched");
} finally { built.dispose(); }
