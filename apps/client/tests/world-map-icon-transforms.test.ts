// @test-environment: unit
import assert from "node:assert/strict";
import { WorldMapArchiveRenderer } from "../rs/map/WorldMapArchiveRenderer";
import { WorldMapController } from "../game/worldMap/WorldMapController";
import { getWorldMapIcons } from "../game/worldMap/WorldMapTileIcons";
import { WorldMapState } from "../rs/map/WorldMapArea";
import { LocType } from "../rs/config/loctype/LocType";
async function run() {
for (const varbit of [true,false]) for (const chunk of [true,false]) {
    let state=0, loads=0;
    const types:any={1:{id:1,transformVarbit:varbit?5:-1,transformVarp:6,transforms:[2,-1,3,4,2],
        transform:LocType.prototype.transform},2:{mapFunctionId:10},3:{mapFunctionId:-1},4:{mapFunctionId:20}};
    const renderer:any=Object.create(WorldMapArchiveRenderer.prototype);
    renderer.options={locTypeLoader:{load:(id:number)=>{loads++;return types[id];}},
        varManager:{getVarbit:()=>state,getVarp:()=>state}};
    renderer.loadMapElement=()=>undefined;
    const decorations:any[]=[];decorations[65]=[{objectDefinitionId:1}];
    const data:any={kind:chunk?1:0,planes:1,minPlane:0,regionXLow:0,regionYLow:0,chunkX:0,chunkY:0,chunkXLow:0,chunkYLow:0,
        geographyLoaded:true,decorations:[decorations]};
    const region:any={regionX:0,regionY:0,data0:chunk?undefined:data,data1:chunk?[data]:[],staticIcons:[],dynamicIcons:[],geographyLoaded:false};
    renderer.getAreaData=()=>({area:{id:7}});renderer.getRegion=()=>region;
    const mapState=new WorldMapState();
    mapState.currentArea={id:7,position:(_:number,x:number,y:number)=>({x,y})} as any;
    const holder:any={worldMapState:mapState,worldMapIconCache:new Map(),worldMapIconCacheAreaId:7};
    const deps:any={getWorldMapArchiveRenderer:()=>renderer,getMinimapImageKey:()=>0,loadMapElement:()=>undefined};
    const icons=region.dynamicIcons;
    renderer.renderedRegionCache=new Map([["7:0:0:1",{pixels:new Uint8Array(4),width:1,height:1,icons}]]);
    for (const [next,expected] of [[0,10],[1,undefined],[2,undefined],[3,20],[0,10]] as const) {
        state=next;
        const result=renderer.getIcons({id:7},0,0);
        assert.equal(result?.[0]?.elementId,expected);
        const ui=getWorldMapIcons(holder,deps,0,0,0);
        assert.equal(ui?.[0]?.elementId,expected,"controller follows renderer changes");
        assert.equal(mapState.getIconsForTile(0,0,0)[0]?.element,expected,"map script state follows renderer changes");
        assert.equal(getWorldMapIcons(holder,deps,0,0,0),ui,"unchanged UI result reuses cache");
        assert.equal(region.dynamicIcons,icons,"cached tiles retain live icon array");
        const before=loads;
        renderer.getIcons({id:7},0,0);
        assert.equal(loads,before,"unchanged variables do not rebuild icon definitions");
    }
    const controller:any=Object.assign(Object.create(WorldMapController.prototype),holder,{imageDeps:deps});
    controller.worldMapState.cycle=()=>false;
    controller.renderedWorldMapIcons=[{elementId:10}];
    assert.equal(controller.cycle(),false,"unchanged map does not request a repaint");
    state=1;
    assert.equal(controller.cycle(),true,"variable change requests repaint without a preceding draw");
    assert.deepEqual(controller.renderedWorldMapIcons,[],"stale icon screen bounds stop accepting input");
    assert.equal(mapState.getIconsForTile(0,0,0).length,0);
    assert.equal(controller.cycle(),false,"refresh does not repeatedly request repaint");
    mapState.getZoomScale=()=>2;
    controller.cycle();
    assert.equal(controller.cycle(),false,"old zoom snapshots must not trigger endless invalidation");
    const tile=await renderer.loadTile({id:7},0,0,1);
    assert.equal(tile.icons.length,0,"cached raster reads refresh icon visibility");
    assert.equal(tile.pixels.length,4,"cached raster remains intact");
}
console.log("World map icons follow live forms, disappearance, iconless states and reappearance without raster rebuilds");
}
run().catch(error=>{console.error(error);process.exitCode=1;});
