// @test-environment: unit
import assert from "node:assert/strict";
import { NpcUpdateDecoder } from "../game/sync/NpcUpdateDecoder";

// Prime the real decoder with one visible Torag. Its subsequent stationary
// SEQUENCE packet is asserted directly by native real-crypt acceptance.
const bits:number[]=[];
const put=(n:number,v:number)=>{for(let i=n-1;i>=0;i--)bits.push((v>>>i)&1);};
put(8,0);put(16,5);put(1,0);put(1,0);put(1,0);
put(5,0);put(5,0);put(3,0);put(14,1676);put(16,0xffff);
while(bits.length%8)bits.push(0);
const spawn=new Uint8Array(bits.length/8);
for(let i=0;i<bits.length;i++)spawn[i>>>3]|=bits[i]<<(7-(i&7));
const decoder=new NpcUpdateDecoder();
const options={large:false,loopCycle:0,clientCycle:0,localTileX:3568,localTileY:9684,level:3};
const first=decoder.decode(spawn,options);
assert.equal(first.spawns[0]?.npcId,5);
assert.equal(first.spawns[0]?.typeId,1676);
const attack=decoder.decode(Uint8Array.from([1,0x9f,0xff,0xe0,0x10,0x08,0x14,0]),{...options,loopCycle:1,clientCycle:30});
assert.deepEqual(attack.removals,[]);
assert.deepEqual(attack.spawns,[]);
assert.deepEqual(attack.updateBlocks.get(5)?.seq,{id:2068,delay:0});
