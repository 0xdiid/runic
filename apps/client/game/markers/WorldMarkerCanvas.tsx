import {useEffect,useRef} from 'react';
import type {OsrsClient} from '../OsrsClient';
import type {Renderer} from '../render/Renderer';
import {IndexType} from '@runic/cache/IndexType';
import {SpriteLoader} from '../../rs/sprite/SpriteLoader';
/** Draw cached sprites each animation frame without a React render per camera movement. */
export function WorldMarkerCanvas({client,renderer}:{client:OsrsClient;renderer:Renderer}){
    const ref=useRef<HTMLCanvasElement>(null);
    useEffect(()=>{
        const canvas=ref.current,ctx=canvas?.getContext('2d');if(!canvas||!ctx)return;
        let raf=0,cache=client.cacheSystem;
        const sprites=new Map<string,OffscreenCanvas>();
        const attempts=new Map<string,number>();
        const draw=()=>{
            const width=renderer.canvas.width,height=renderer.canvas.height;
            if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
            ctx.clearRect(0,0,width,height);
            if(cache!==client.cacheSystem){cache=client.cacheSystem;sprites.clear();attempts.clear();}
            if(client.isLoggedIn()&&!client.menuOpen){
                const clip=renderer.getSceneViewportWidgetRect();ctx.save();ctx.beginPath();ctx.rect(clip.x,clip.y,clip.width,clip.height);ctx.clip();ctx.imageSmoothingEnabled=false;
                for(const m of client.worldMarkerScreens){
                    const key=`${m.archiveId}:${m.frame}`;let sprite=sprites.get(key);
                    if(!sprite&&cache&&performance.now()-(attempts.get(key)??-1000)>=1000){
                        if(attempts.size>=64)attempts.clear();attempts.set(key,performance.now());
                        try{const s=SpriteLoader.loadIntoIndexedSprites(cache.getIndex(IndexType.DAT2.sprites),m.archiveId)?.[m.frame];
                            if(s){const out=new OffscreenCanvas(s.width,s.height),c=out.getContext('2d');if(c){const data=c.createImageData(s.subWidth,s.subHeight);
                                for(let i=0;i<s.pixels.length;i++){const idx=s.pixels[i],rgb=s.palette[idx]??0;data.data[i*4]=rgb>>16&255;data.data[i*4+1]=rgb>>8&255;data.data[i*4+2]=rgb&255;data.data[i*4+3]=idx===0?0:(s.alpha?.[i]??255);}
                                c.putImageData(data,s.xOffset,s.yOffset);sprite=out;if(sprites.size>=64)sprites.clear();sprites.set(key,out);}}
                        }catch{/* Cache loading can complete after the message. Retry next frame. */}
                    }
                    if(sprite){const sx=width/Math.max(1,renderer.canvas.clientWidth),sy=height/Math.max(1,renderer.canvas.clientHeight);
                        ctx.drawImage(sprite,Math.round(m.x-sprite.width*sx/2),Math.round(m.y-sprite.height*sy),sprite.width*sx,sprite.height*sy);}
                }
                ctx.restore();
            }
            raf=requestAnimationFrame(draw);
        };raf=requestAnimationFrame(draw);return()=>{cancelAnimationFrame(raf);sprites.clear();};
    },[client,renderer]);
    return <canvas ref={ref} aria-hidden style={{position:'absolute',zIndex:1,inset:0,width:'100%',height:'100%',pointerEvents:'none'}}/>;
}
