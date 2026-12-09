import {useEffect,useRef,useState} from 'react';
import type {OsrsClient} from '../OsrsClient';
import type {HudInventoryItem as SatchelItem,HudInventory as SatchelView} from '@runic/protocol/adventureHud';

function ItemImage({client,item}:{client?:OsrsClient;item:SatchelItem}) {
    const canvas=useRef<HTMLCanvasElement>(null);
    const [ready,setReady]=useState(false);
    useEffect(()=>{
        setReady(false);
        const context=canvas.current?.getContext('2d');
        context?.clearRect(0,0,36,32);
        if(item.image || !client || item.itemId===undefined)return;
        const draw=()=>{
            const icon=item.itemId===undefined?undefined:client?.presenter.itemIcon(item.itemId,item.quantity);
            if(!icon||!context)return false;
            context.drawImage(icon,0,0);setReady(true);return true;
        };
        if(draw())return;
        // Cache/model loading may finish after the inventory packet arrives.
        const timer=window.setInterval(()=>{if(draw())window.clearInterval(timer);},250);
        return ()=>window.clearInterval(timer);
    },[client,item.itemId,item.quantity,item.image]);
    if(item.image)return <img src={item.image} alt="" width={36} height={32}/>;
    return <><canvas ref={canvas} width={36} height={32} aria-hidden="true"/>{!ready&&<span className="satchel-loading" aria-hidden="true">…</span>}</>;
}

export function Satchel({client,view,onChoose}:{client?:OsrsClient;view:SatchelView;onChoose:(id:string)=>void}) {
    const [hover,setHover]=useState<SatchelItem>();
    useEffect(()=>setHover(undefined),[view]);
    return <div className="satchel">
        <div className="satchel-tools"><span>{view.summary}</span>{view.tools.map(a=><button key={a.id} disabled={a.disabled} onClick={()=>onChoose(a.id)}>{a.label}</button>)}</div>
        <div className="satchel-grid" aria-label={view.label}>
            {Array.from({length:view.capacity},(_,index)=>{
                const item=view.items[index];
                return item?<button className="satchel-slot" disabled={item.action.disabled} key={index} aria-label={`${item.name}, quantity ${item.quantity}`} title={`${item.name}${item.quantity>1?` × ${item.quantity}`:''}`} onMouseEnter={()=>setHover(item)} onMouseLeave={()=>setHover(undefined)} onFocus={()=>setHover(item)} onBlur={()=>setHover(undefined)} onClick={()=>onChoose(item.action.id)} onContextMenu={event=>{event.preventDefault();onChoose(item.action.id);}}>
                    <ItemImage client={client} item={item}/>{item.quantity>1&&<span className="satchel-quantity">{item.quantity.toLocaleString()}</span>}
                </button>:<span key={index} className="satchel-slot empty" aria-hidden="true"/>;
            })}
        </div>
        <div className="satchel-caption" aria-live="polite">{hover?hover.name:view.hint}</div>
    </div>;
}
