import type { FxInput } from "./vfx/config";
/** Declarative local environments in world-tile coordinates. First matching region wins. */
export type EnvironmentRegion = {
    bounds: { x: number; y: number; width: number; height: number; level?: number };
    sky: string;
    fog?: string;
    /** RGB multiplier over the scene, actors, sky and fog; UI is unaffected. */
    tint?: string;
    /** Renderer VFX for this region (render/vfx/config.ts): a look name, or fx fields layered over game.json client.fx. */
    fx?: FxInput | string;
    /** The music track (an id in the game's audio catalog) that plays in this region; the game's default when absent. */
    music?: string;
};
type Colours = { sky: Float32Array; fog: Float32Array; tint: Float32Array };
export type ResolvedEnvironment = Colours & { bounds?: EnvironmentRegion['bounds']; fx?: EnvironmentRegion['fx']; music?: string };
function rgb(value: string): number[] {
    if (!/^#[0-9a-f]{6}$/i.test(value)) throw Error(`Invalid environment colour: ${value}`);
    const n = parseInt(value.slice(1),16);
    return [(n>>16)&255,(n>>8)&255,n&255];
}
function colours(sky: number[], fog: number[], tint: number[]): Colours {
    return {
        sky:new Float32Array([...sky.map((n,i)=>n/255*tint[i]/255),1]),
        fog:new Float32Array([...fog.map((n,i)=>n/255*tint[i]/255),1]),
        tint:new Float32Array([...tint.map(n=>n/255),1]),
    };
}
export function resolveEnvironments(regions: EnvironmentRegion[], base: {sky:number[];fog:number[]}): ResolvedEnvironment[] {
    return [...regions.map(region=>{
        const b=region.bounds;
        if (![b.x,b.y,b.width,b.height,b.level??0].every(Number.isInteger)||b.width<=0||b.height<=0||(b.level??0)<0||(b.level??0)>3)
            throw Error('Invalid environment region bounds');
        return {...colours(rgb(region.sky),rgb(region.fog??region.sky),rgb(region.tint??'#ffffff')),bounds:{...b},fx:region.fx,music:region.music};
    }),colours(base.sky,base.fog,[255,255,255])];
}
export function environmentAt(regions: ResolvedEnvironment[], x:number, y:number, level:number): ResolvedEnvironment {
    return regions.find(r=>!r.bounds||(level===(r.bounds.level??0)&&x>=r.bounds.x&&y>=r.bounds.y&&x<r.bounds.x+r.bounds.width&&y<r.bounds.y+r.bounds.height))!;
}
