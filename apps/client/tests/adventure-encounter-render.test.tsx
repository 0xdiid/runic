// @test-environment: unit
import assert from 'node:assert/strict';
import {renderToStaticMarkup} from 'react-dom/server';
import {EncounterPanel} from '../game/hud/EncounterPanel';
import {readEncounter} from '@runic/protocol/adventureHud';
const view = readEncounter(JSON.stringify({version:1,
    participants:[{name:'Drone',label:'integrity',value:90,max:120},{name:'Gate',label:'seal',value:12,max:80},{name:'Relay',label:'signal',value:0.5,max:1}],
    resources:[{label:'Battery',value:72.5,max:100,display:'meter'},{label:'Probes',value:6,max:8,display:'pips'}],
    status:'Waiting for signal',hint:'<script>not executable</script>',note:'No energy spent.',prose:''}))!;
const html = renderToStaticMarkup(<EncounterPanel view={view}/>);
assert.match(html,/aria-label="Drone integrity"/);
assert.match(html,/aria-label="Relay signal"/);
assert.match(html,/aria-label="Battery" min="0" max="100" value="72.5"/);
assert.match(html,/aria-label="6 of 8 Probes"/);
assert.equal((html.match(/class="filled"/g)??[]).length,6);
assert.match(html,/Waiting for signal/);
assert.match(html,/&lt;script&gt;not executable&lt;\/script&gt;/);
assert.doesNotMatch(html,/Cinder|Stamina|Your move|<script>/);
console.log('Encounter renderer consumes authored actors, resource ranges and text without game rules.');
