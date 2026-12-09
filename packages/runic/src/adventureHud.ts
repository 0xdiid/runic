import {useRef, useState} from 'react';
import type {AdventureHudView} from '@runic/protocol/adventureHud';
import {createAdventureHud, type HudHandlers} from '@runic/kit/adventureHud';
import type {Registry} from '@runic/kit';
import {useEngine, usePlayer, useRegistry,useIsProbe} from './scope';
const controllers = new WeakMap<Registry, ReturnType<typeof createAdventureHud>>();
/** Publish a typed HUD into a pack-selected text component. Custom intents own action routing. */
export function useAdventureHud(view: AdventureHudView, handlers: HudHandlers, bindingKey = ''): string {
    const registry=useRegistry(), player=usePlayer();
    const probe=useIsProbe();
    const owner=useRef<object>({}).current;
    const [,refresh]=useState(0);
    let controller=controllers.get(registry);
    if (!controller && !probe) { controller=createAdventureHud(registry); controllers.set(registry,controller); }
    const active=controller;
    const envelope=probe?{revision:'probe',view}:active!.publish(player,owner,view,handlers,()=>refresh(n=>n+1),bindingKey);
    useEngine(()=>()=>active?.close(player,owner),[active,player,owner]);
    return JSON.stringify(envelope);
}
