import { resourceNode, type ResourceNodeDefinition } from "@runic/kit/resourceNode";
import { ANY_LOC_ID, ANY_NPC_ID, type ActionContext, type ActionEffect, type Json, type LocInteractionEvent, type NpcInteractionEvent } from "@runic/kit";
import { runGathering, type GatherOutcome, type GatheringSkill } from "@runic/kit/gathering";
import { createDepletion, type Depletion, type DepletionOptions } from "@runic/kit/depletion";
import { useRef } from "react";
import { useEngine, useServices } from "./scope";

/** Own a named tracker for this component's mounted lifetime. */
export function useDepletion<T>(name: string, opts: DepletionOptions<T> = {}): Depletion<T> {
    const services = useServices();
    const latest = useRef(opts);
    latest.current = opts;
    const depletion = createDepletion<T>(name, () => latest.current);
    useEngine(() => depletion.mount(services), [services, name]);
    return depletion;
}

/** The skill's action and its generic loc or npc verbs. */
export function GatheringLoop<S, E extends LocInteractionEvent | NpcInteractionEvent, O extends GatherOutcome>(
    { skill, locOps, locIds, npcOps, npcIds, present, busyMessage = "You’re too busy to do that right now." }: { skill: GatheringSkill<S, E, O>; locOps?: readonly string[]; locIds?: readonly number[]; npcOps?: readonly string[]; npcIds?: readonly number[]; present?: (ctx: ActionContext, outcome: Partial<O>, effects: ActionEffect[]) => void; busyMessage?: string },
) {
    const services = useServices();
    const handler = (action: string) => (event: E) => {
        const request = skill.request(event, (event as { option?: string }).option ?? action, services);
        if (!request || (skill.validateData && !skill.validateData(request.data)) || !Number.isSafeInteger(request.delay) || request.delay < 0
            || !Number.isSafeInteger(request.cooldown ?? request.delay) || (request.cooldown ?? request.delay) < 0) return;
        const result = services.actions.request(
            event.player,
            { kind: skill.kind, data: request.data as Json, delayTicks: request.delay, cooldownTicks: request.cooldown ?? request.delay, groups: [skill.kind] },
            event.tick,
        );
        if (!result.ok && busyMessage) services.messages.game(event.player, busyMessage);
    };
    const ops = (actions: readonly string[]) => Object.fromEntries(actions.map(action => [action, handler(action)]));
    return (
        <>
            <action kind={skill.kind} run={(ctx) => runGathering(skill, ctx, present)} />
            {locOps && (locIds ?? [ANY_LOC_ID]).map(id => <loc key={id} id={id} hydrate={id !== ANY_LOC_ID} ops={ops(locOps) as never} />)}
            {npcOps && (npcIds ?? [ANY_NPC_ID]).map(id => <npc key={id} id={id} hydrate={id !== ANY_NPC_ID} ops={ops(npcOps) as never} />)}
        </>
    );
}

/** A complete resource binding; declarations contain no scheduler or respawn plumbing. */
export function ResourceNode({ definition, ops }: { definition: ResourceNodeDefinition; ops: readonly string[] }) {
    const depletion = useDepletion<{ locId: number }>(`${definition.kind}.resources`, {
        live: data => data.locId, depleted: definition.depletedLocId, hide: definition.hideWhenDepleted,
    });
    return <GatheringLoop skill={resourceNode(definition, depletion)} locOps={ops} locIds={definition.locIds} busyMessage={definition.busyMessage} />;
}
