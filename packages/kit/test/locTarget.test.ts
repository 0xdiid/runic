// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Host, Player } from '../src';
import { captureLocTarget, isLocTarget, resolveLocTarget, resolveLocInScene, captureLocSource, resolveLocSource, isLocSourceTarget } from '../src/locTarget';
function fixture(){let reachable=true,visible=true,identity='a'.repeat(64);
  const position={level:0,worldViewId:-1};
  const player={position} as Player;
  const host={locs:{livePlacement:(_:unknown,tile:unknown,level:number,id:number)=>visible?{id,resolvedId:id,level,worldViewId:player.position.worldViewId,identity}:undefined,isAdjacentToLoc:()=>reachable}} as unknown as Host;
  const capture=(level=1)=>captureLocTarget(player,host,7,{x:100,y:100},level);
  return{player,host,capture,far:()=>{reachable=false;},hide:()=>{visible=false;},replace:()=>{identity='b'.repeat(64);}};
}
test('native-projected sources retain both source and actor planes across serialization',()=>{const f=fixture(),target=f.capture()!;
  assert.equal(target.level,1);assert.equal(target.actorLevel,0);assert.ok(resolveLocTarget(JSON.parse(JSON.stringify(target)),f.player,f.host));
  Object.assign(f.player.position,{level:1});assert.equal(resolveLocTarget(target,f.player,f.host),undefined);
});
test('ordinary captures keep their legacy shape and legacy serialized targets remain valid',()=>{const f=fixture(),target=f.capture(0)!;
  assert.equal('actorLevel'in target,false);assert.ok(resolveLocTarget(target,f.player,f.host));Object.assign(f.player.position,{level:1});assert.equal(resolveLocTarget(target,f.player,f.host),undefined);
});
for(const mode of ['reach','visibility','identity','world'])test(`projected target rejects changed ${mode}`,()=>{const f=fixture(),target=f.capture()!;
  if(mode==='reach')f.far();if(mode==='visibility')f.hide();if(mode==='identity')f.replace();if(mode==='world')f.player.position.worldViewId=5;
  assert.equal(resolveLocTarget(target,f.player,f.host),undefined);
});
test('native reach remains authoritative for unrelated planes and malformed actor planes reject',()=>{const f=fixture();f.far();assert.equal(f.capture(),undefined);
  const g=fixture(),target=g.capture()!;for(const n of [NaN,1.5,2147483648,-2147483649,null])assert.equal(isLocTarget({...target,actorLevel:n}),false);
});

function sourceFixture(){
  const position={level:0,worldViewId:-1};
  const player={position} as Player;
  let visible=true,near=true,sourceIdentity='b'.repeat(64),identity='a'.repeat(64),resolvedId=8,world=-1,level=0,key:string|undefined='fixture';
  const host={locs:{livePlacement:()=>visible?{id:7,resolvedId,level,worldViewId:world,identity,sourceIdentity,sourceKey:key}:undefined,isAdjacentToLoc:()=>near}} as unknown as Host;
  return {player,host,capture:()=>captureLocSource(player,host,7,{x:100,y:100},0,'fixture'),
    change(mode:string){
      if(mode==='transform'){identity='c'.repeat(64);resolvedId=9;}
      if(mode==='source')sourceIdentity='d'.repeat(64);
      if(mode==='hidden')visible=false;if(mode==='far')near=false;
      if(mode==='world')world=5;if(mode==='source-plane')level=1;
      if(mode==='actor-plane')position.level=1;if(mode==='key')key='other';
      if(mode==='missing-source')sourceIdentity=undefined as any;
    },
  };
}
test('source capture survives an allowed visible transform while ordinary targets refuse it',()=>{
  const f=sourceFixture(),target=f.capture()!;assert.ok(target);
  f.change('transform');assert.equal(resolveLocTarget(target,f.player,f.host),undefined);
  assert.equal(resolveLocSource(JSON.parse(JSON.stringify(target)),f.player,f.host)?.resolvedId,9);
});
for(const mode of ['source','hidden','far','world','source-plane','actor-plane','key','missing-source'])test(`source-bound continuation rejects ${mode}`,()=>{
  const f=sourceFixture(),target=f.capture()!;f.change(mode);assert.equal(resolveLocSource(target,f.player,f.host),undefined);
});
test('source captures refuse unsupported hosts and malformed identities',()=>{
  const f=sourceFixture(),target=f.capture()!;f.change('missing-source');assert.equal(f.capture(),undefined);
  for(const sourceIdentity of [null,undefined,'', 'g'.repeat(64),'a'.repeat(63),12])assert.equal(isLocSourceTarget({...target,sourceIdentity}),false);
});
test('source capture refuses a source swapped between its two reads',()=>{
  const f=sourceFixture(),read=f.host.locs.livePlacement;let n=0;
  f.host.locs.livePlacement=(...args)=>{if(n++===1)f.change('transform');return read(...args);};
  assert.equal(f.capture(),undefined);
});

test('scene identity resolution survives authorized plane travel and departure from interaction reach',()=>{
  const f=fixture(),target=f.capture(0)!;f.far();Object.assign(f.player.position,{level:2});
  assert.ok(resolveLocInScene(JSON.parse(JSON.stringify(target)),f.player,f.host));
  assert.equal(resolveLocTarget(target,f.player,f.host),undefined);
  assert.equal(f.capture(0),undefined,'capture still requires an authorized interaction approach');
});
for(const mode of ['identity','hide','world','source-plane','key','malformed'])test(`scene identity resolution rejects ${mode}`,()=>{
  const f=fixture(),target=f.capture(0)!;
  if(mode==='identity')f.replace();if(mode==='hide')f.hide();if(mode==='world')f.player.position.worldViewId=5;
  const read=f.host.locs.livePlacement;
  if(mode==='source-plane'||mode==='key')f.host.locs.livePlacement=(...args)=>{const v=read(...args)!;return {...v,...(mode==='key'?{sourceKey:'other'}:{level:1})};};
  const value=mode==='key'?{...target,sourceKey:'wanted'}:mode==='malformed'?{...target,identity:'invalid'}:target;
  assert.equal(resolveLocInScene(value,f.player,f.host),undefined);
});

test('an intermediary can bind a source outside actor reach while ordinary interaction capture refuses it',async()=>{
  const {observeLocSource,resolveLocSourceInScene}=await import('../src/locTarget');
  const f=sourceFixture();f.change('far');assert.equal(f.capture(),undefined);
  const target=observeLocSource(f.player,f.host,7,{x:100,y:100},0,'fixture')!;assert.ok(target);
  f.change('transform');f.change('actor-plane');assert.equal(resolveLocSourceInScene(target,f.player,f.host)?.resolvedId,9);
  assert.equal(resolveLocSource(target,f.player,f.host),undefined,'scene observation does not grant reach or actor-plane authority');
  f.change('source');assert.equal(resolveLocSourceInScene(target,f.player,f.host),undefined);
});
for(const mode of ['hidden','world','source-plane','key','missing-source'])test(`intermediary source resolution rejects ${mode}`,async()=>{
  const {observeLocSource,resolveLocSourceInScene}=await import('../src/locTarget');
  const f=sourceFixture(),target=observeLocSource(f.player,f.host,7,{x:100,y:100},0,'fixture')!;
  f.change(mode);assert.equal(resolveLocSourceInScene(target,f.player,f.host),undefined);
});
