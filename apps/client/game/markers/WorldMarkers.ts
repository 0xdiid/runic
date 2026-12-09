import {readWorldMarker,validWorldMarkerKey,type WorldMarker} from '@runic/protocol/worldMarkers';
export interface ProjectedWorldMarker {key:string;x:number;y:number;archiveId:number;frame:number}
/** A connection-local presentation cache. No game progress or target authority lives here. */
export class WorldMarkers {
    private markers=new Map<string,WorldMarker>();
    receive(fields:Record<string,unknown>):void{
        if(!validWorldMarkerKey(fields.key))return;
        if(fields.marker===undefined){this.markers.delete(fields.key);return;}
        const m=readWorldMarker(fields.marker);if(!m)return;
        if(!this.markers.has(fields.key)&&this.markers.size>=32)return;
        this.markers.set(fields.key,m);
    }
    clear():void{this.markers.clear();}
    visible(tick:number,worldViewId:number,level:number,cycle=0):Array<WorldMarker&{key:string}>{
        const result:Array<WorldMarker&{key:string}>=[];
        for(const [key,m]of this.markers){
            if(m.expiresTick!==0&&tick>=m.expiresTick){this.markers.delete(key);continue;}
            if(m.worldViewId!==worldViewId||m.level!==level||m.blinkCycles>0&&Math.floor(cycle/m.blinkCycles)%2!==0)continue;
            result.push({...m,key});
        }
        return result;
    }
}

/** Homogeneous clipping prevents markers behind the camera or outside the scene. */
export function projectMarkerPoint(point:readonly number[],width:number,height:number):{x:number;y:number}|undefined{
    const [x,y,z,w]=point;
    if(![x,y,z,w,width,height].every(Number.isFinite)||width<=0||height<=0||w<=0||Math.abs(x)>w||Math.abs(y)>w||Math.abs(z)>w)return;
    return {x:(x/w+1)*width/2,y:(1-y/w)*height/2};
}
