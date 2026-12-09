import {useEffect,useState} from 'react';
import type {AdventureHudView,HudAction} from '@runic/protocol/adventureHud';
import {UI_TEXT_MAX_CHARS} from '@runic/protocol/wire';
import type {OsrsClient} from '../OsrsClient';
import {HudIcon} from './HudIcon';
import {EncounterPanel} from './EncounterPanel';
import {CharacterCreationPreview} from './CharacterCreationPreview';
import {Satchel} from './Satchel';
function Choices({actions,onChoose}:{actions:HudAction[];onChoose:(id:string)=>void}) {
    return <div className="adventure-choices">{actions.map((a,i)=><button key={a.id} disabled={a.disabled} className={a.state??''} onClick={()=>onChoose(a.id)}>
        <span className="adventure-choice-mark">{a.icon?<HudIcon name={a.icon}/>:String(i+1).padStart(2,'0')}</span><span>{a.label}</span><span className="adventure-arrow">›</span>
    </button>)}</div>;
}
function Conversation({prose,actions,onChoose}:{prose:string;actions:HudAction[];onChoose:(id:string)=>void}) {
    const passages=prose.split(/\n\s*\n/).filter(Boolean),[passage,setPassage]=useState(0);
    return <>{passages[passage]&&<p className="adventure-prose" aria-live="polite">{passages[passage]}</p>}
        {passage>=passages.length-1?<Choices actions={actions} onChoose={onChoose}/>:<button onClick={()=>setPassage(passage+1)}>Continue</button>}
        {passages.length>1&&<div className="adventure-dialogue-pages"><button disabled={!passage} onClick={()=>setPassage(passage-1)}>← Back</button><span>{passage+1} / {passages.length}</span></div>}</>;
}
/** Presentation primitives only; page names, navigation and game copy come from the pack. */
export function AdventureHudSurface({view,client,chat=[],nativeMenuOpen=false,onChoose,onChat}:{view:AdventureHudView;client?:OsrsClient;chat?:string[];nativeMenuOpen?:boolean;onChoose:(id:string)=>void;onChat:(text:string)=>void}) {
    const [chatOpen,setChatOpen]=useState(false),[trackerOpen,setTrackerOpen]=useState(true),[draft,setDraft]=useState(''),[toast,setToast]=useState(view.toast);
    const panel=view.panel;
    useEffect(()=>{setToast(view.toast);if(!view.toast)return;const timer=window.setTimeout(()=>setToast(''),8000);return()=>window.clearTimeout(timer);},[view.toast]);
    useEffect(()=>{
        if(panel?.kind==='dialogue'&&toast&&panel.prose.includes(toast))setToast('');
    },[panel,toast]);
    useEffect(()=>{
        const key=(event:KeyboardEvent)=>{
            if(nativeMenuOpen||view.modal||event.repeat||event.ctrlKey||event.metaKey||event.altKey||
                event.target instanceof HTMLInputElement||event.target instanceof HTMLTextAreaElement||(event.target instanceof HTMLElement&&event.target.isContentEditable))return;
            if(event.key==='Escape'){setChatOpen(false);if(panel?.close&&!panel.close.disabled)onChoose(panel.close.id);return;}
            const action=view.navigation.find(a=>a.key?.toLowerCase()===event.key.toLowerCase()&&!a.disabled);
            if(action){event.preventDefault();onChoose(action.id);}
        };
        window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);
    },[view,nativeMenuOpen,onChoose,panel]);
    const button=(a:HudAction,className='adventure-link')=><button className={className} disabled={a.disabled} onClick={()=>onChoose(a.id)}>{a.label}</button>;
    return <div className={`adventure-hud${nativeMenuOpen?' native-menu-open':''}${view.modal?' creating-character':''}`}>
        <header className="adventure-identity"><button className="adventure-portrait" title={view.identity.action?.label} disabled={!view.identity.action||view.identity.action.disabled} onClick={()=>view.identity.action&&onChoose(view.identity.action.id)}><HudIcon name={view.identity.icon}/></button><div><span className="adventure-eyebrow">{view.identity.subtitle}</span><strong>{view.identity.name}</strong><div className="adventure-xp"><i style={{width:`${view.identity.progress}%`}}/></div><small>{view.identity.detail}</small></div></header>
        <div className="adventure-location"><HudIcon name="compass"/><div><span className="adventure-eyebrow">{view.location.label}</span><strong>{view.location.name}</strong></div></div>
        {view.tracker&&<aside className={`adventure-tracker ${trackerOpen?'':'collapsed'}`}><button onClick={()=>setTrackerOpen(!trackerOpen)} aria-expanded={trackerOpen}><span className="adventure-eyebrow">{view.tracker.label}</span><span>{trackerOpen?'−':'+'}</span></button>{trackerOpen&&<><h3>{view.tracker.title}</h3><p>{view.tracker.detail}</p>{view.tracker.action&&button(view.tracker.action)}{view.tracker.dismiss&&button(view.tracker.dismiss,'adventure-guide-skip')}</>}</aside>}
        {panel&&<section className={`adventure-panel ${panel.kind==='dialogue'?'dialogue':''} ${panel.kind==='encounter'?'encounter':''} ${panel.kind==='inventory'?'collection':''} page-${panel.kind}`} role="dialog" aria-label={panel.title}>
            <header><div><span className="adventure-eyebrow">{panel.eyebrow}</span><h2>{panel.title}</h2></div>{panel.close&&<button className="adventure-close" aria-label={panel.close.label} disabled={panel.close.disabled} onClick={()=>onChoose(panel.close!.id)}>×</button>}</header>
            <div className="adventure-panel-body">
                {panel.preview&&<CharacterCreationPreview portraits={panel.preview} index={panel.preview.index}/>}
                {panel.description&&<p className="adventure-description">{panel.description}</p>}
                {panel.notice&&<p className="adventure-narration" role="status">{panel.notice}</p>}
                {panel.encounter&&<EncounterPanel view={panel.encounter}/>}
                {panel.inventory?<Satchel client={client} view={panel.inventory} onChoose={onChoose}/>:panel.kind==='dialogue'
                    ?<Conversation key={JSON.stringify([panel.id,panel.prose,panel.actions])} prose={panel.prose} actions={panel.actions} onChoose={onChoose}/>
                    :<>{panel.prose&&<p className="adventure-prose">{panel.prose}</p>}<Choices actions={panel.actions} onChoose={onChoose}/></>}
            </div>
            {(panel.previous||panel.next)&&<footer>{panel.previous&&button(panel.previous)}<span>{panel.pageLabel}</span>{panel.next&&button(panel.next)}</footer>}
        </section>}
        {chatOpen&&<section className="adventure-chat" aria-label={view.chat.label}><header><span>{view.chat.label}</span><button aria-label="Close chat" onClick={()=>setChatOpen(false)}>×</button></header><div role="log">{chat.slice(-16).reverse().map((line,i)=><p key={i}>{line}</p>)}</div><form onSubmit={event=>{event.preventDefault();if(draft.trim())onChat(draft);setDraft('');}}><input aria-label="Chat message" placeholder={view.chat.placeholder} maxLength={UI_TEXT_MAX_CHARS} value={draft} onChange={e=>setDraft(e.target.value)}/><button>Send</button></form></section>}
        <button className="adventure-chat-toggle" aria-label="Toggle chat" onClick={()=>setChatOpen(!chatOpen)}><HudIcon name="chat"/><span>Chat</span></button>
        <nav className="adventure-dock" aria-label="Game controls">{view.navigation.map(a=><button key={a.id} disabled={a.disabled} aria-pressed={!!a.active} onClick={()=>onChoose(a.id)} title={a.key?`${a.label} (${a.key})`:a.label}><HudIcon name={a.icon??'star'}/><span>{a.label}</span>{a.key&&<kbd>{a.key}</kbd>}</button>)}</nav>
        {!panel&&toast&&<div className="adventure-toast" role="status">{toast}<button aria-label="Dismiss message" onClick={()=>setToast('')}>×</button></div>}
        {!panel&&<div className="adventure-hint">{view.help&&button(view.help,'adventure-help')}{view.hint}</div>}
    </div>;
}
