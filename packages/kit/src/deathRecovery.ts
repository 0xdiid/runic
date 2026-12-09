import type {DeathRecoveryPlan} from './content';
import {boundedKey, snapshotJson} from './jsonSnapshot';
import type {Json} from './wire';

const invalid=():never=>{throw new TypeError('Invalid death recovery plan');};
const keys=(v:unknown,allowed:string[]):v is Record<string,Json>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>allowed.includes(k));
const stateValue=(v:unknown):boolean=>keys(v,['kind','value'])&&(v.kind==='missing'?Object.keys(v).length===1:v.kind==='value'&&Object.prototype.hasOwnProperty.call(v,'value'));

export function normalizeDeathRecoveryPlan(raw:unknown):DeathRecoveryPlan|undefined {
    if(raw===undefined)return;
    const v=snapshotJson(raw,invalid);
    if(!keys(v,['disposition','state'])||!['default','redirect'].includes(v.disposition as string))return invalid();
    const state=v.state??[];
    if(v.state===null||!Array.isArray(state)||state.length>64)return invalid();
    const seen=new Set<string>();
    for(const e of state){
        if(!keys(e,['key','expected','next'])||!boundedKey(e.key)||seen.has(e.key)||
            !stateValue(e.expected)||e.next!==undefined&&!stateValue(e.next))return invalid();
        seen.add(e.key);
    }
    if(v.disposition==='redirect'&&!state.some(e=>keys(e,['key','expected','next'])&&e.next!==undefined))return invalid();
    return v as unknown as DeathRecoveryPlan;
}
