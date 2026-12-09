// @test-environment: unit
import assert from "node:assert/strict";
import { MapManager, type MapSquare } from "../game/MapManager";
import { ClientState } from "../game/ClientState";
import { getMapSquareId } from "../rs/map/MapFileIndex";
const previous=ClientState.inInstance;
ClientState.inInstance=false;
try {
    const requests:number[][]=[];
    const manager=new MapManager<MapSquare>(100,(x,y)=>requests.push([x,y]));
    const camera:any={getPosX:()=>4000,getPosZ:()=>4500,frustum:{intersectsBox:()=>true}};
    let deletedBoat=0,deletedShore=0;
    const boatId=1000000;
    const boat={mapX:999,mapY:999,canRender:()=>true,delete:()=>deletedBoat++};
    manager.worldEntityMapIds.add(boatId);manager.mapSquares.set(boatId,boat);
    manager.mapSquares.set(getMapSquareId(47,49),{mapX:47,mapY:49,canRender:()=>true,delete:()=>deletedShore++});
    manager.update(3054,3193,camera,1,1,3002,3141,0);
    assert.equal(manager.currentMapX,47);assert.equal(manager.currentMapY,49);
    // Same authoritative deck base, but the passenger is far away at sea.
    requests.length=0;
    manager.update(4000,4500,camera,2,1,3002,3141,0,true);
    assert.equal(manager.currentMapX,62);assert.equal(manager.currentMapY,70);
    assert.ok(requests.some(([x,y])=>x===62&&y===70));
    assert.equal(deletedShore,1,"old ordinary maps are pruned after a nonoverlapping transition");
    assert.equal(deletedBoat,0,"the passenger overlay survives primary-world grid changes");
    assert.ok(manager.visibleMaps.slice(0,manager.visibleMapCount).includes(boat));
    manager.update(4200,4700,camera,3,1,3002,3141,0,true);
    assert.equal(manager.currentMapX,65);assert.equal(manager.currentMapY,73);
    assert.equal(deletedBoat,0);
    // Disembarking restores the normal server-driven scene window.
    manager.update(4000,4500,camera,4,1,3002,3141,0,false);
    assert.equal(manager.currentMapX,47);assert.equal(manager.currentMapY,49);
    assert.equal(deletedBoat,0);
    ClientState.inInstance=true;
    manager.update(5000,5000,camera,5,1,3002,3141,0,true);
    assert.equal(manager.currentMapX,47,"ordinary instanced scenes retain their own loading path");
    assert.ok(manager.visibleMaps.slice(0,manager.visibleMapCount).includes(boat));
} finally {ClientState.inInstance=previous;}
console.log("Passenger map streaming follows world pose while preserving the boat overlay");
