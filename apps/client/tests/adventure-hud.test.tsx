// @test-environment: unit
import assert from 'node:assert/strict';
import {renderToStaticMarkup} from 'react-dom/server';
import {salvageHud} from '@runic/kit/testing';
import {readAdventureHud,hudActions} from '@runic/protocol/adventureHud';
import {readHudSnapshot,hudActionFields} from '../game/hud/HudTransport';
import {AdventureHudSurface} from '../game/hud/AdventureHudSurface';
for(const page of ['briefing','hold','survey','report']){
    const view=salvageHud(page),envelope={revision:'pilot:41',view};
    const text=JSON.stringify(envelope);
    const manager={interfaceParents:new Map([[5,{group:943}]]),findWidget:(group:number,component:number)=>group===943&&component===7?{text}:undefined};
    assert.deepEqual(readHudSnapshot(manager,{groups:[943],component:7}),envelope);
    assert.equal(readHudSnapshot(manager,{groups:[930],component:7}),undefined);
    assert.equal(readHudSnapshot(manager,{groups:[943],component:85}),undefined);
    const decoded=readAdventureHud(text)!;
    const html=renderToStaticMarkup(<AdventureHudSurface view={decoded.view} onChoose={()=>{}} onChat={()=>{}}/>);
    assert.match(html,/Helix Reach/);assert.match(html,/Restore the relay/);
    assert.doesNotMatch(html,/One more Monday|Satchel|Cinder|Field notes/);
    if(page==='hold'){assert.match(html,/Cargo cells/);assert.match(html,/Basalt sample/);assert.equal((html.match(/satchel-slot/g)??[]).length,6);}
    if(page==='briefing')assert.match(html,/Dockmaster transmission/);
    if(page==='survey'){assert.match(html,/6 of 8 Probes/);assert.match(html,/Battery/);}
    for(const action of hudActions(view)) assert.equal(!!hudActionFields(decoded,action.id),!action.disabled);
    assert.equal(hudActionFields(decoded,'forged'),undefined);
}
const valid={revision:'pilot:1',view:salvageHud('hold')};
for(const patch of [{version:2},{modal:'yes'},{navigation:[{id:'bad id',label:'x'}]},{identity:{...valid.view.identity,progress:101}},
    {navigation:[{id:'a',label:'A',key:'H'},{id:'b',label:'B',key:'h'}]},
    {panel:{...valid.view.panel,kind:'unsupported'}},
    {panel:{...valid.view.panel,inventory:{...valid.view.panel!.inventory,capacity:0}}},
    {panel:{...valid.view.panel,inventory:{...valid.view.panel!.inventory,items:[{name:'x',quantity:1,image:'javascript:alert(1)',action:{id:'x',label:'x'}}]}}}])
    assert.equal(readAdventureHud(JSON.stringify({...valid,view:{...valid.view,...patch}})),undefined);
for(const raw of ['null','[]','{',JSON.stringify({...valid,revision:''})])assert.equal(readAdventureHud(raw),undefined);
console.log('Independent salvage game renders all typed HUD surfaces through arbitrary bindings; unknown and malformed actions/models reject.');

for(const quantity of [0,-1,1.5,2147483648]) {
    const view=salvageHud('hold');view.panel!.inventory!.items[0].quantity=quantity;
    assert.equal(readAdventureHud(JSON.stringify({revision:'x',view})),undefined);
}
const creator=salvageHud();creator.modal=true;
creator.panel={id:'new-pilot',kind:'creator',title:'Choose your pilot',eyebrow:'Registration',description:'Select a portrait.',prose:'',notice:'',pageLabel:'',actions:[{id:'confirm',label:'Ready'}],preview:{src:'ui/pilots.png',columns:3,rows:2,index:5}};
const creation=readAdventureHud(JSON.stringify({revision:'creator:1',view:creator}))!;
assert.ok(creation);
const markup=renderToStaticMarkup(<AdventureHudSurface view={creation.view} onChoose={()=>{}} onChat={()=>{}}/>);
assert.match(markup,/creating-character/);assert.match(markup,/page-creator/);assert.match(markup,/Choose your pilot/);assert.match(markup,/url\(&quot;\/game\/ui\/pilots\.png&quot;\)/);
creator.panel.preview!.index=6;
assert.equal(readAdventureHud(JSON.stringify({revision:'creator:2',view:creator})),undefined);
