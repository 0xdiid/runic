// @test-environment: unit
import assert from 'node:assert/strict';
import { fallbackChatBounds, wrapChatText, drawChatLine } from '../game/chat/FallbackChat';

// An authored right sidebar must remain clear in both normal and high-DPI rendering.
for(const width of [974,765,640,480])for(const scale of [1,2]){
    const css={width,height:503},buffer={width:width*scale,height:503*scale};
    const scene={x:0,y:0,width:(width-280)*scale,height:503*scale};
    const bounds=fallbackChatBounds(scene,buffer,css);
    assert.ok(bounds.left+bounds.width<=width-280-8,`chat overlaps the sidebar at ${width}px / ${scale}x`);
    assert.equal(bounds.bottom,8);
    assert.ok(bounds.maxHeight<=css.height*.4);
}
assert.deepEqual(fallbackChatBounds({x:40,y:20,width:400,height:300},
    {width:800,height:600},{width:800,height:600}),
    {left:48,bottom:288,width:384,maxHeight:120},'inset scene keeps its own chat anchor');

const measure=(text:string)=>text.length*6;
assert.deepEqual(wrapChatText('The pipe is warm now.',60,measure),['The pipe','is warm','now.']);
assert.deepEqual(wrapChatText('LongPlayerName: hello',30,measure),['LongP','layer','Name:','hello']);
assert.deepEqual(wrapChatText('One\n\nTwo',60,measure),['One','','Two']);
const drawn:{text:string;y:number}[]=[];
const font={measure,ascent:10,maxDescent:2,draw:(_ctx:unknown,text:string,_x:number,y:number)=>drawn.push({text,y})};
const canvas={width:0,height:0,getContext:()=>({})};
drawChatLine(canvas as any,font as any,'The pipe is warm now.',61);
assert.equal(canvas.height,39,'three readable lines instead of clipped overflow');
assert.ok(canvas.width<=61);
assert.deepEqual(drawn.filter((_,i)=>i%2===1).map(x=>x.text),['The pipe','is warm','now.']);
drawn.length=0;
drawChatLine(canvas as any,font as any,'a very long draft*',31,false);
assert.equal(canvas.height,13,'input stays on one line');
assert.equal(drawn[1].text,'raft*','the tail and cursor stay visible');
console.log('Fallback chat viewport and wrapping checks passed');
