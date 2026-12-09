import {useEffect,useState} from 'react';
import type {OsrsClient} from '../OsrsClient';
import {gameConfig} from '../../config/gameConfig';
import {chatHistory} from '../../rs/cs2/ChatHistory';
import {fallbackChatLines} from '../chat/FallbackChat';
import {pushCustomIntent,sendChat} from '../../network/ServerConnection';
import {adventureHudIntent,type AdventureHudEnvelope} from '@runic/protocol/adventureHud';
import {readHudSnapshot,hudActionFields} from './HudTransport';
import {AdventureHudSurface} from './AdventureHudSurface';
import './AdventureHud.css';

/** Transport only: the pack chooses the snapshot component and authors the whole view. */
export function AdventureHud({client}:{client:OsrsClient}) {
    const binding=gameConfig.client.adventureHud!;
    const [snapshot,setSnapshot]=useState<AdventureHudEnvelope>();
    const [chat,setChat]=useState(fallbackChatLines);
    const [nativeMenuOpen,setNativeMenuOpen]=useState(false);
    useEffect(()=>chatHistory.subscribe(()=>setChat(fallbackChatLines())),[]);
    useEffect(()=>{
        let previous='';setSnapshot(undefined);
        const read=()=>{
            setNativeMenuOpen(client.menuOpen);
            const next=readHudSnapshot(client.widgetManager,binding);
            const encoded=JSON.stringify(next)??'';
            if(encoded!==previous){previous=encoded;setSnapshot(next);}
        };
        read();const timer=window.setInterval(read,100);return()=>window.clearInterval(timer);
    },[client,binding]);
    if(!snapshot)return null;
    const choose=(id:string)=>{
        const current=readHudSnapshot(client.widgetManager,binding);
        if(!current || current.revision!==snapshot.revision)return;
        const fields=hudActionFields(current,id);if(fields)pushCustomIntent(adventureHudIntent,fields);
    };
    return <AdventureHudSurface view={snapshot.view} client={client} chat={chat} nativeMenuOpen={nativeMenuOpen} onChoose={choose} onChat={sendChat}/>;
}
