// @test-environment: unit
import assert from 'node:assert/strict';
import { readEncounter, type EncounterView } from '@runic/protocol/adventureHud';

const spar: EncounterView = {version:1,
    participants:[{name:'Adventurer',label:'health',value:39,max:39},{name:'Cinder',label:'health',value:30,max:30}],
    resources:[{label:'Stamina',value:4,max:4,display:'pips'}],
    status:'Your move · take your time',hint:'Brace for the sweep.',note:'Your move.',prose:''};
assert.deepEqual(readEncounter(JSON.stringify(spar)),spar);
// A different game chooses different actors, resource range and vocabulary without client changes.
const salvage: EncounterView = {version:1,
    participants:[{name:'Survey drone',label:'integrity',value:0,max:120},{name:'Vault',label:'seal strength',value:18,max:80},{name:'Relay',label:'signal',value:0.4,max:1}],
    resources:[{label:'Battery',value:72.5,max:100,display:'meter'},{label:'Probes',value:6,max:8,display:'pips'}],
    status:'Extraction paused',hint:'Restore the relay.',note:'The seal holds.',prose:'The drone awaits instructions.'};
assert.deepEqual(readEncounter(JSON.stringify(salvage)),salvage);
for (const raw of ['', '{', 'null', '[]']) assert.equal(readEncounter(raw),undefined);
for (const patch of [{version:2},{participants:[]},{participants:[{name:'X',label:'HP',value:2,max:1}]},
    {participants:[{name:'X',label:'HP',value:0,max:0}]},{resources:[{label:'X',value:1.5,max:4,display:'pips'}]},
    {resources:[{label:'X',value:1,max:1000000,display:'pips'}]},{resources:[{label:'X',value:-1,max:4,display:'meter'}]},
    {resources:[{label:'X',value:1,max:4,display:'unknown'}]},{note:null},{status:23},{prose:[]},
    {participants:Array(17).fill(spar.participants[0])},{resources:Array(17).fill(spar.resources[0])}]) {
    assert.equal(readEncounter(JSON.stringify({...spar,...patch})),undefined,JSON.stringify(patch));
}
assert.equal(readEncounter(JSON.stringify(spar).replace('39','1e999')),undefined);
assert.equal(readEncounter(JSON.stringify({...spar,note:'x'.repeat(4097)})),undefined);
console.log('Shared encounter presentation accepts two game models and rejects unsupported, invalid and unbounded metadata.');
