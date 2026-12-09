// @test-environment: unit
import assert from 'node:assert/strict';
import { decodeUpstream, type Intent } from '@runic/protocol/wire';
import { decodeWith } from '@runic/protocol/wireRuntime';
import { ClientState } from '../game/ClientState';
import { MenuTargetType } from '../rs/MenuEntry';
import { worldEntriesToSimple } from '../ui/menu/MenuBridge';
import { MenuState, MenuOpcode } from '../ui/menu/MenuState';
import { menuAction, invokeMenuAction } from '../ui/menu/MenuAction';
import { flushIntents, resetIntents } from '../network/serverConnection/intents';
import { state } from '../network/serverConnection/state';
import { sendSpellCast } from '../network/serverConnection/outgoing/inventoryChat';
const sent:Intent[]=[];
const previous=state.socket;
state.socket={readyState:WebSocket.OPEN,send(bytes:Uint8Array){
    const packet=decodeWith(decodeUpstream,bytes);
    assert.equal(packet.type,'envelope');
    if(packet.type==='envelope')sent.push(...packet.payload.intents);
}} as unknown as WebSocket;
try {
    resetIntents();ClientState.baseX=3200;ClientState.baseY=3200;
    ClientState.isItemSelected=0;ClientState.isSpellSelected=false;
    const menu=new MenuState();
    const rows=worldEntriesToSimple(['one','two'].map(sourceKey=>({
        option:'Open',targetType:MenuTargetType.LOC,targetId:9700,targetName:'Chest',targetLevel:-1,
        actionIndex:0,mapX:24,mapY:20,sourceKey,
    })),{menuState:menu});
    assert.equal(rows.length,2);
    for(const row of rows)menu.invoke(row.menuStateIndex!);
    const entry=menu.getEntry(rows[0].menuStateIndex!)!;
    invokeMenuAction(entry,0,0);
    ClientState.selectedItemSlot=0;ClientState.selectedItemId=995;
    menuAction(24,20,MenuOpcode.ItemUseOnGameObject,9700,-1,'Use','Chest',0,0,'two');
    sendSpellCast((218<<16)|1,{kind:'loc',id:9700,x:3224,y:3220,sourceKey:'garden:樹'});
    flushIntents();
    const targets=sent.map(intent=>intent.kind==='op'?intent.target:intent.kind==='use'||intent.kind==='cast'?intent.on:undefined);
    assert.deepEqual(targets.map(target=>target?.kind==='loc'?target.sourceKey:undefined),[...rows.map(row=>row.sourceKey),rows[0].sourceKey,'two','garden:樹']);
    assert(targets.every(target=>target?.kind==='loc'&&target.id===9700&&target.x===3224&&target.y===3220));
    menu.reset();menu.insert('Open','Chest',MenuOpcode.GameObjectFirstOption,9700,24,20);
    menu.invoke(0);flushIntents();
    const legacy=sent.at(-1)!;assert(legacy.kind==='op'&&legacy.target.kind==='loc');
    assert.equal(legacy.target.sourceKey,undefined,'menu reuse cannot leak a named source into an unnamed click');
} finally {resetIntents();state.socket=previous;}
console.log('Named location op/item/spell targets survive menu state and actual binary envelopes');
