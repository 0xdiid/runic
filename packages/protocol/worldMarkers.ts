/** Presentation-only, per-recipient fixed tile sprites. Keys belong to content namespaces. */
export const worldMarkerMessage = {name:'world_marker',fields:{key:'string',marker:{optional:{record:{
    x:'int',y:'int',level:'int',worldViewId:'int',height:'int',archiveId:'int',frame:'int',
    blinkCycles:'int',expiresTick:'int',
}}}}} as const;
export interface WorldMarker {
    x:number;y:number;level:number;worldViewId:number;
    /** Height in 1/128 tile units. Sprite's bottom centre is anchored here. */
    height:number;archiveId:number;frame:number;
    /** Zero means steady; otherwise alternate equal on/off client-cycle intervals (20 ms each). */
    blinkCycles:number;
    /** Absolute server tick; zero means until explicitly cleared or connection reset. */
    expiresTick:number;
}
const int=(v:unknown,min:number,max:number):v is number=>Number.isSafeInteger(v)&&(v as number)>=min&&(v as number)<=max;
export const validWorldMarkerKey=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9_.:-]{1,128}$/.test(v);
export function readWorldMarker(v:unknown):WorldMarker|undefined{
    if(!v||typeof v!=='object'||Array.isArray(v))return;
    const m=v as WorldMarker;
    if(!int(m.x,-2147483648,2147483647)||!int(m.y,-2147483648,2147483647)||!int(m.level,0,3)||!int(m.worldViewId,-1,2147483647)||
        !int(m.height,0,4096)||!int(m.archiveId,0,2147483647)||!int(m.frame,0,65535)||!int(m.blinkCycles,0,1000)||!int(m.expiresTick,0,Number.MAX_SAFE_INTEGER))return;
    return {x:m.x,y:m.y,level:m.level,worldViewId:m.worldViewId,height:m.height,archiveId:m.archiveId,frame:m.frame,blinkCycles:m.blinkCycles,expiresTick:m.expiresTick};
}
