import {hudActions, readAdventureHud, type AdventureHudEnvelope} from '@runic/protocol/adventureHud';
export interface HudBinding {groups: number[]; component: number}
interface Widgets {interfaceParents: Map<unknown,{group:number}>; findWidget(group:number,component:number): {text?:string|null}|undefined}
export function readHudSnapshot(widgets: Widgets | undefined, binding: HudBinding): AdventureHudEnvelope | undefined {
    if (!widgets || !Number.isInteger(binding.component) || binding.component<0) return;
    const group=binding.groups.find(id=>[...widgets.interfaceParents.values()].some(p=>p.group===id));
    return group===undefined?undefined:readAdventureHud(widgets.findWidget(group,binding.component)?.text??undefined);
}
/** The `adventureHudIntent` fields for choosing an enabled action of the envelope's view. */
export function hudActionFields(envelope: AdventureHudEnvelope, id: string) {
    const action=hudActions(envelope.view).find(a=>a.id===id);
    return !action || action.disabled ? undefined : {revision:envelope.revision,action:id};
}
