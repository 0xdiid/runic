// @test-environment: unit
import assert from "node:assert/strict";
import { Cs2Vm } from "../rs/cs2/Cs2Vm";
import { Script } from "../rs/cs2/Script";
import { Opcodes } from "../rs/cs2/Opcodes";
const widget:any={uid:149<<16,childIndex:7,itemId:199,actions:[undefined,"Clean"]};
const script=new Script();script.id=99999;
script.instructions=Int32Array.from([0,Opcodes.CC_TRIGGEROP,0,Opcodes.CC_TRIGGEROP,21]);
script.intOperands=Int32Array.from([2,0,7,0,0]);
const operations:number[]=[];let listeners=0;
const manager:any={beginBatch(){},endBatch(){},interfaceParents:new Map(),getWidgetFlags:()=>0};
let vm:Cs2Vm;
vm=new Cs2Vm({widgetManager:manager,onTriggerOp:(w:any,op:number)=>{
    assert.equal(w,widget);operations.push(op);
    // The live router owns listener dispatch: VM must not invoke it a second time.
    vm.invokeEventHandler(w,"onOp",{opIndex:op});
}} as any);
vm.invokeEventHandler=(()=>{listeners++;return true;}) as any;
vm.activeWidget=widget;
vm.execute(script,[]);
assert.equal(vm.lastError,null);
assert.deepEqual(operations,[2,7]);assert.equal(listeners,2);
console.log("Deferred CS2 widget operations reach default-action callback in order without duplicate listeners");
