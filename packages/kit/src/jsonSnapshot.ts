import type {Json} from './wire';

/** The engine's rule for content keys and names: 1 to `max` UTF-16 units, no NUL (kit_core::bounded_text). */
export const boundedText=(v:unknown,max:number):v is string=>typeof v==='string'&&v.length>0&&v.length<=max&&!v.includes('\0');
/** The longest content key or name, in UTF-16 units (the engine's `kit_core::MAX_KEY_UNITS`). */
export const MAX_KEY_UNITS=256;
export const boundedKey=(v:unknown):v is string=>boundedText(v,MAX_KEY_UNITS);

/** Snapshot getters once; functions, promises, non-JSON numbers and cycles may
 * never turn into host capabilities or silently different stored values. */
export function snapshotJson(v:unknown,invalid:()=>never,depth=0):Json {
    if(depth>64)return invalid();
    if(v===null||typeof v==='string'||typeof v==='boolean')return v;
    if(typeof v==='number'&&Number.isFinite(v))return v;
    if(Array.isArray(v)){
        const indices=Object.keys(v);
        if(indices.length!==v.length||indices.some((key,index)=>key!==String(index)))return invalid();
        return v.map(x=>snapshotJson(x,invalid,depth+1));
    }
    if(v&&typeof v==='object'&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null))
        return Object.fromEntries(Object.keys(v).map(k=>[k,snapshotJson((v as Record<string,unknown>)[k],invalid,depth+1)]));
    return invalid();
}
