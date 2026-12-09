// @test-environment: unit
import assert from 'node:assert/strict';
import { InputManager } from '../game/InputManager';
(globalThis as any).document = { addEventListener() {}, removeEventListener() {} };
const input = new InputManager();
const events = input as any;
events.element = { getBoundingClientRect: () => ({left:0,top:0,width:100,height:100}), width:100,height:100, contains:()=>true };
const mouse = (shiftKey: boolean) => ({shiftKey,button:0,clientX:20,clientY:20,preventDefault(){}});
for (const frameBetween of [false,true]) {
    events.onMouseDown(mouse(true));
    if(frameBetween) input.onFrameStart();
    events.onMouseUp(mouse(true));
    events.onKeyUp({key:'Shift',keyCode:16,code:'ShiftLeft',preventDefault(){}});
    input.onFrameStart();
    assert.equal(input.isShiftDown(),false);
    assert.equal(input.clickShiftDown,true,'released key must not rewrite the click modifier');
    events.onMouseDown(mouse(false));
    events.onMouseUp(mouse(false));
    assert.equal(input.clickShiftDown,false,'next ordinary click clears the modifier');
}
events.onMouseDown(mouse(true));
events.onMouseUp(mouse(false));
assert.equal(input.clickShiftDown,false,'release modifier takes precedence for held clicks');
for(const reset of [()=>input.applyTouchTap(20,20),()=>input.applyTouchLongPress(20,20),()=>input.resetMouse()]) {
    events.onMouseDown(mouse(true)); reset(); assert.equal(input.clickShiftDown,false);
}
console.log('Click modifier snapshots survive key release and reset for new input');
