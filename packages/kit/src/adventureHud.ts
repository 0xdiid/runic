import type {Player, Registry} from './index';
import {adventureHudIntent, hudActions, readAdventureHud, type AdventureHudView, type AdventureHudEnvelope} from '@runic/protocol/adventureHud';
export {adventureHudIntent};
export type HudHandlers = Record<string, () => void>;
/** One current, session-bound, single-use offer per player. Saved counters prevent epoch replay. */
export function createAdventureHud(registry: Registry) {
    type Offer = {owner: object; session: string; definition: string; envelope: AdventureHudEnvelope; handlers: HudHandlers; refresh: () => void; consumed: boolean};
    const offers = new Map<number, Offer>();
    const registration = registry.registerCustomIntent(adventureHudIntent, ({player,fields}) => {
        const offer = offers.get(player.id);
        if (!offer || offer.consumed || offer.session !== player.sessionIdentity || offer.envelope.revision !== fields.revision) return;
        const offered = hudActions(offer.envelope.view).find(a=>a.id===fields.action);
        if (!offered || offered.disabled || !Object.prototype.hasOwnProperty.call(offer.handlers,fields.action)) return;
        offer.consumed = true;
        try { offer.handlers[fields.action](); } finally { offer.refresh(); }
    });
    return {
        publish(player: Player, owner: object, view: AdventureHudView, handlers: HudHandlers, refresh: () => void, bindingKey = ''): AdventureHudEnvelope {
            const checked = readAdventureHud(JSON.stringify({revision:'validate',view}));
            if (!checked) throw new Error('Invalid adventure HUD declaration');
            const ids = new Set(hudActions(checked.view).map(a=>a.id));
            if ([...ids].some(id=>!Object.prototype.hasOwnProperty.call(handlers,id) || typeof handlers[id] !== 'function') || Object.keys(handlers).some(id=>!ids.has(id))) throw new Error('HUD actions and handlers must match');
            const definition = JSON.stringify([checked.view,bindingKey]);
            const old = offers.get(player.id);
            if (old && old.owner===owner && old.session===player.sessionIdentity && old.definition===definition && !old.consumed) {
                old.handlers=handlers; old.refresh=refresh; return old.envelope;
            }
            const counter = player.state.get('runic.hudRevision') ?? 0;
            if (typeof counter !== 'number' || !Number.isSafeInteger(counter) || counter < 0 || counter >= Number.MAX_SAFE_INTEGER) throw new Error('HUD revision exhausted');
            player.state.set('runic.hudRevision',counter+1);
            const envelope = {revision:`${player.sessionIdentity}:${counter+1}`,view:checked.view};
            offers.set(player.id,{owner,session:player.sessionIdentity,definition,envelope,handlers,refresh,consumed:false});
            return envelope;
        },
        close(player: Player, owner: object) { if (offers.get(player.id)?.owner===owner) offers.delete(player.id); },
        dispose() { offers.clear(); registration.unregister(); },
    };
}
