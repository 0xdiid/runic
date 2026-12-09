import {boundedKey, boundedText as text, snapshotJson} from './jsonSnapshot';
import type {GroundStoragePlan} from './content';
import type {Json} from './wire';

const invalid=():never=>{throw new TypeError('Invalid ground storage plan');};
const keys=(v:unknown,allowed:string[]):v is Record<string,Json>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>allowed.includes(k));
const integer=(v:unknown,low:number,high=2147483647):v is number=>Number.isSafeInteger(v)&&Number(v)>=low&&Number(v)<=high;
function stateValue(v:unknown):boolean {
    return keys(v,['kind','value'])&&(v.kind==='missing'?Object.keys(v).length===1:v.kind==='value'&&Object.prototype.hasOwnProperty.call(v,'value'));
}
export function normalizeGroundStoragePlan(raw:unknown):GroundStoragePlan {
    const v=snapshotJson(raw,invalid);
    if(!keys(v,['quantity','inventory','state','message'])||!integer(v.quantity,1)||
        v.message!==undefined&&!text(v.message,1000)||!Array.isArray(v.state)||v.state.length<1||v.state.length>64||
        !v.state.some(e=>keys(e,['key','expected','next'])&&e.next!==undefined))return invalid();
    const stateKeys=new Set<string>();
    for(const e of v.state){
        if(!keys(e,['key','expected','next'])||!boundedKey(e.key)||stateKeys.has(e.key)||!stateValue(e.expected)||e.next!==undefined&&!stateValue(e.next))return invalid();
        stateKeys.add(e.key);
    }
    if(v.inventory!==undefined){
        if(!Array.isArray(v.inventory)||v.inventory.length>4096)return invalid();
        const slots=new Set<number>();
        for(const e of v.inventory){
            if(!keys(e,['slot','itemId','quantity','state'])||!integer(e.slot,0,65535)||slots.has(e.slot)||!integer(e.itemId,-1)||!integer(e.quantity,0))return invalid();
            slots.add(e.slot);
            if(e.itemId===-1?e.quantity!==0||e.state!==undefined:e.itemId===0||e.quantity===0)return invalid();
            if(e.state!==undefined){
                const s=e.state;
                if(e.quantity!==1||!keys(s,['version','charges','instanceId','consumedCharges','compostType'])||s.version!==1||
                    s.charges!==undefined&&!integer(s.charges,0)||s.consumedCharges!==undefined&&!integer(s.consumedCharges,0)||
                    s.compostType!==undefined&&![1,2,3].includes(s.compostType as number)||
                    s.instanceId!==undefined&&(typeof s.instanceId!=='string'||!/^[0-9a-f]{32}$/.test(s.instanceId)))return invalid();
            }
        }
    }
    return v as unknown as GroundStoragePlan;
}
