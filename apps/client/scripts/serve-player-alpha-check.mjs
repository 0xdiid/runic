// Optional local GPU check: node --import tsx apps/client/scripts/serve-player-alpha-check.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VertexBuffer } from '../render/buffer/VertexBuffer.ts';
import { faceTransparencyToAlpha } from '../render/buffer/SceneBuffer.ts';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../render/shaders');
function source(path){return readFileSync(path,'utf8').replace(/#include\s+"([^"]+)";?/g,(_,name)=>source(resolve(dirname(path),name)));}
const fragment=source(resolve(root,'player.frag.glsl'));
const vertex=`#version 300 es
precision highp float;
precision highp int;
${source(resolve(root,'includes/scene-uniforms.glsl'))}
${source(resolve(root,'includes/unpack-float.glsl'))}
${source(resolve(root,'includes/branchless-logic.glsl'))}
${source(resolve(root,'includes/hsl-to-rgb.glsl'))}
${source(resolve(root,'includes/vertex.glsl'))}
uniform uvec3 packed;
out vec4 v_color; out vec2 v_texCoord; flat out uint v_texId;
flat out float v_alphaCutOff; out float v_fogAmount; flat out float v_plane; flat out uint v_priority;
void main(){
 Vertex vertex=decodeVertex(packed.x,packed.y,packed.z,1.0,vec4(-1,-1,-1,0));
 v_color=vec4(1,1,1,vertex.color.a);v_texCoord=vec2(0.5);v_texId=vertex.textureId;
 v_alphaCutOff=0.0;v_fogAmount=0.0;v_plane=0.0;v_priority=0u;
 vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
 gl_Position=vec4(p*2.0-1.0,0,1);
}`;
const cases=[];
for(const texture of [-1,0])for(const transparency of [0,1,127,128,254,255]){
 const buffer=new VertexBuffer(1);
 buffer.addVertex(0,0,0,127,faceTransparencyToAlpha(transparency),0,0,texture);
 cases.push({texture,transparency,packed:Array.from(new Uint32Array(buffer.byteArray().buffer,0,3))});
}
const html=`<!doctype html><meta charset="utf-8"><title>Player alpha GPU check</title>
<h1>Player alpha GPU check</h1><p>Actual vertex decoding and player fragment shader; fixture triangle and textures.</p>
<canvas width="4" height="4"></canvas><pre id="result">Running</pre><script>
const vertex=${JSON.stringify(vertex)},fragment=${JSON.stringify(fragment)},cases=${JSON.stringify(cases)};
try{
 const gl=document.querySelector('canvas').getContext('webgl2',{antialias:false,premultipliedAlpha:false});
 if(!gl)throw Error('WebGL2 unavailable');
 function shader(type,source){const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));return s;}
 const p=gl.createProgram();gl.attachShader(p,shader(gl.VERTEX_SHADER,vertex));gl.attachShader(p,shader(gl.FRAGMENT_SHADER,fragment));gl.linkProgram(p);
 if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));gl.useProgram(p);
 const block=gl.getUniformBlockIndex(p,'SceneUniforms'),size=gl.getActiveUniformBlockParameter(p,block,gl.UNIFORM_BLOCK_DATA_SIZE);
 const data=new ArrayBuffer(size),floats=new Float32Array(data);
 const indices=gl.getUniformIndices(p,['u_brightness','u_colorBanding']);
 const offsets=gl.getActiveUniforms(p,indices,gl.UNIFORM_OFFSET);
 for(const offset of offsets)floats[offset/4]=1;
 const ubo=gl.createBuffer();gl.bindBuffer(gl.UNIFORM_BUFFER,ubo);gl.bufferData(gl.UNIFORM_BUFFER,new Uint8Array(data),gl.STATIC_DRAW);gl.bindBufferBase(gl.UNIFORM_BUFFER,0,ubo);gl.uniformBlockBinding(p,block,0);
 gl.activeTexture(gl.TEXTURE0);const textures=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D_ARRAY,textures);
 gl.texStorage3D(gl.TEXTURE_2D_ARRAY,1,gl.RGBA8,1,1,2);gl.texSubImage3D(gl.TEXTURE_2D_ARRAY,0,0,0,0,1,1,2,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(8).fill(255));
 gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MAG_FILTER,gl.NEAREST);gl.uniform1i(gl.getUniformLocation(p,'u_textures'),0);
 gl.activeTexture(gl.TEXTURE1);const materials=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,materials);gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA32I,2,6);gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,2,6,gl.RGBA_INTEGER,gl.INT,new Int32Array(48));
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);gl.uniform1i(gl.getUniformLocation(p,'u_textureMaterials'),1);
 const rows=[];
 for(const blend of [false,true])for(const test of cases){
  if(blend){gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);}else gl.disable(gl.BLEND);
  gl.clearColor(0,0,1,1);gl.clear(gl.COLOR_BUFFER_BIT);gl.uniform3uiv(gl.getUniformLocation(p,'packed'),test.packed);gl.drawArrays(gl.TRIANGLES,0,3);
  const pixel=new Uint8Array(4);gl.readPixels(1,1,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
  const opacity=255-test.transparency,actual=blend?pixel[0]:pixel[3];
  if(Math.abs(actual-opacity)>1)throw Error(JSON.stringify({blend,...test,pixel:Array.from(pixel),expected:opacity}));
  rows.push({blend,texture:test.texture,transparency:test.transparency,pixel:Array.from(pixel)});
 }
 if(gl.getError()!==gl.NO_ERROR)throw Error('WebGL error');
 document.querySelector('#result').textContent='PASS: '+rows.length+' GPU cases\\n'+JSON.stringify(rows,null,2);
}catch(error){document.querySelector('#result').textContent='FAIL: '+error.stack;}
</script>`;
const server=createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end(html);});
server.listen(8844,'127.0.0.1',()=>console.log('Open http://127.0.0.1:8844 for the optional player alpha GPU check. Stop with Ctrl-C.'));
