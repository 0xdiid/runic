import type { Npc, NpcSpawn } from '../index';
import { createFakeWorld } from './fakeHost';

export function worldTransactionFixture(){
  const world=createFakeWorld(),player=world.player(1,{x:10,y:20,level:0,worldViewId:-1});
  world.host.data.npcs.load=id=>({id,name:"NPC",size:1,actions:[],transforms:undefined,transformVarbit:-1,transformVarp:-1});
  const npcs=new Map<number,Npc>();let next=9000;
  player.worn.push(...Array(14).fill(-1));
  Object.defineProperties(player,{
    inventory:{value:{entries:()=>structuredClone(player.inv),setSlot:(slot:number,itemId:number,quantity:number,state?:typeof player.inv[number]['state'])=>{
      player.inv[slot]={slot,itemId,quantity,...(state?{state}:{})};
    }}},equipment:{value:{ids:player.worn}},appearance:{value:{gender:0}},
  });
  const place=(config:NpcSpawn,id=next++,generation=1)=>{
    const npc={id,typeId:config.id,ownerPlayerId:config.ownerPlayerId,interactionGeneration:generation,combat:{isDying:false},
      position:{x:config.x,y:config.y,level:config.level,worldViewId:config.worldViewId??-1}} as Npc;
    Object.assign(npc.combat,{engage:()=>{}});
    npcs.set(id,npc);return npc;
  };
  world.host.movement.teleport=(_p,x,y,level)=>{Object.assign(player.position,{x,y,level});player.movement.teleportGeneration++;};
  world.host.npcs.get=id=>npcs.get(id);
  world.host.npcs.nearbyAt=(tile,scope,radius)=>[...npcs.values()].filter(n=>n.position.level===tile.level&&n.position.worldViewId===scope&&Math.max(Math.abs(n.position.x-tile.x),Math.abs(n.position.y-tile.y))<=radius);
  world.host.npcs.spawn=config=>place(config);
  world.host.npcs.remove=id=>npcs.delete(id);
  return {world,player,npcs,place};
}
