import type { Coord, Host, InstanceSpec, Npc, NpcSpawn, Player, TravelKind } from './index';
import { deepEqual } from './runtime';
import { boundedKey } from './jsonSnapshot';
import { lostReply, undoAll, type ProductionTransaction } from './transaction';

const bounded = (n: number, low: number, high = 2147483647) => Number.isSafeInteger(n) && n >= low && n <= high;
const validTile = (tile: Coord) => bounded(tile.x, -2147483648) && bounded(tile.y, -2147483648) && bounded(tile.level, 0);
const position = (player: Player) => ({ x: player.position.x, y: player.position.y, level: player.position.level, worldViewId: player.position.worldViewId });

/** Synchronous relocation participant. Lost responses are resolved from position
 * and teleport generation. Compensation never moves a player after a later
 * teleport or an independently changed position. Classification records physical
 * travel; rollback is scripted and does not rewind travel history. This is not a queued journey. */
export type RelocationReceipt = Readonly<Coord & {worldViewId:number;teleportGeneration:number;phase:'applied'|'restored'}>;
/** current() exposes only this participant's still-current applied/restored move.
 * It is not a history of unobserved walking. Callers own queued-route guards. */
export function preparePlayerRelocation(player: Player, host: Host, destination: Coord, travelKind?: TravelKind): ProductionTransaction & {current():RelocationReceipt|undefined} {
  const target = { x: destination.x, y: destination.y, level: destination.level };
  const origin = position(player), generation = player.movement.teleportGeneration, session = player.sessionIdentity;
  const live = () => host.world.player(player.id) === player && player.sessionIdentity === session;
  if (!validTile(target) || !validTile(origin) || !bounded(origin.worldViewId, -1) || !Number.isSafeInteger(generation) || generation < 0 || generation >= Number.MAX_SAFE_INTEGER)
    throw new Error('Invalid relocation');
  let attempted = false, applied: ReturnType<typeof position> | undefined, appliedGeneration: number | undefined;
  let restored: RelocationReceipt | undefined;
  return {
    current() {
      if (!live()) return;
      if (applied && player.movement.teleportGeneration === appliedGeneration && deepEqual(position(player), applied))
        return {...applied,teleportGeneration:appliedGeneration!,phase:'applied'};
      if (restored && player.movement.teleportGeneration === restored.teleportGeneration && deepEqual(position(player), origin)) return {...restored};
    },
    validate() {
      if (!live() || player.movement.teleportGeneration !== generation || !deepEqual(position(player), origin)) throw new Error('Relocation origin changed');
    },
    commit() {
      if (attempted) throw new Error('Relocation participant already used');
      attempted = true;
      if (!live() || player.movement.teleportGeneration !== generation || !deepEqual(position(player), origin)) throw new Error('Relocation origin changed');
      lostReply(() => travelKind === undefined
        ? host.movement.teleport(player, target.x, target.y, target.level)
        : host.movement.teleport(player, target.x, target.y, target.level, undefined, travelKind));
      const current = position(player), next = player.movement.teleportGeneration;
      if (live() && next === generation + 1 && current.worldViewId === origin.worldViewId) { applied = current; appliedGeneration = next; }
      if (!applied || !deepEqual(current, { ...target, worldViewId: origin.worldViewId })) throw new Error('Relocation not confirmed');
    },
    rollback() {
      if (!live() || !applied || player.movement.teleportGeneration !== appliedGeneration || !deepEqual(position(player), applied)) return;
      lostReply(() => host.movement.teleport(player, origin.x, origin.y, origin.level));
      if (!live() || !deepEqual(position(player), origin) || player.movement.teleportGeneration !== appliedGeneration! + 1)
        throw new Error('Relocation restoration not confirmed');
      restored = {...origin,teleportGeneration:player.movement.teleportGeneration,phase:'restored'};
      applied = undefined;
    },
  };
}

/** Relocate a stationary actor and its recovery home as a compensated unit.
 * Source life, scope, owner, position and interaction generation are captured.
 * A failed/lost reply is verified from the actor; compensation never adopts a
 * replacement or rewinds an independent move. Rollback invalidates interactions
 * again rather than restoring an old interaction generation. */
export function prepareStationaryNpcRelocation(npc: Npc, host: Host, destination: Coord): ProductionTransaction {
  const target = {x:destination.x,y:destination.y,level:destination.level};
  const life = {id:npc.id,type:npc.typeId,created:npc.createdTick,source:npc.sourceKey,owner:npc.ownerPlayerId,view:npc.position.worldViewId};
  const read = () => {
    const n=host.npcs.get(life.id);
    if(!n||n.typeId!==life.type||n.createdTick!==life.created||n.sourceKey!==life.source||n.ownerPlayerId!==life.owner||n.position.worldViewId!==life.view||n.combat.isDying)return;
    return {x:n.position.x,y:n.position.y,level:n.position.level,home:{x:n.spawn.x,y:n.spawn.y,level:n.spawn.level},generation:n.interactionGeneration};
  };
  const origin=read();
  if(!origin||!validTile(origin)||!validTile(target)||!deepEqual({x:origin.x,y:origin.y,level:origin.level},origin.home)||
      !bounded(life.id,1)||!bounded(life.type,1)||!bounded(life.view,-1)||!Number.isSafeInteger(life.created)||life.created<0||
      !Number.isSafeInteger(origin.generation)||origin.generation<0||origin.generation>Number.MAX_SAFE_INTEGER-2)
    throw new Error('Invalid stationary NPC relocation');
  let attempted=false,applied:ReturnType<typeof read>;
  const validate=()=>{if(!deepEqual(read(),origin))throw new Error('NPC relocation origin changed');};
  return {
    validate,
    commit(){
      if(attempted)throw new Error('NPC relocation already attempted');
      validate();attempted=true;
      lostReply(()=>host.npcs.relocate(npc,target));
      const current=read();
      if(current&&current.generation===origin.generation+1)applied=current;
      if(!applied||!deepEqual(current,{...target,home:target,generation:origin.generation+1}))throw new Error('NPC relocation not confirmed');
    },
    rollback(){
      if(!applied||!deepEqual(read(),applied))return;
      lostReply(()=>host.npcs.relocate(npc,origin.home));
      if(!deepEqual(read(),{...origin,generation:applied.generation+1}))throw new Error('NPC relocation restoration not confirmed');
      applied=undefined;
    },
  };
}

/** Prepare one stationary, player-owned actor. Reuse an existing exact match;
 * otherwise identify a synchronous spawn (including a lost response) through
 * its owner, type, scope, tile and generation. Rollback removes only our spawn,
 * never an adopted actor or a replacement that reused its ID. No existing NPC
 * is removed to make room. Durable cleanup/re-authoring is a separate lifecycle. */
export function prepareOwnedNpcPlacement(player: Player, host: Host, declaration: NpcSpawn): ProductionTransaction {
  const config = JSON.parse(JSON.stringify(declaration)) as NpcSpawn;
  if (!validTile(config) || !bounded(config.id, 1) || config.ownerPlayerId !== player.id || !bounded(config.worldViewId!, -1)
    || config.wanderRadius !== 0 || config.respawn === true || config.follower !== undefined)
    throw new Error('Invalid stationary owned NPC declaration');
  const tile = { x: config.x, y: config.y, level: config.level };
  const matches = (npc: Npc | undefined): npc is Npc => !!npc && npc.typeId === config.id && npc.ownerPlayerId === player.id
    && !npc.combat.isDying && npc.position.x === config.x && npc.position.y === config.y && npc.position.level === config.level && npc.position.worldViewId === config.worldViewId;
  let attempted = false, unresolved = false;
  const created = new Map<number, number>();
  return {
    commit() {
      if (attempted) throw new Error('NPC placement participant already used');
      attempted = true;
      const existing = host.npcs.nearbyAt(tile, config.worldViewId!, 0).filter(matches);
      if (existing.length > 1) throw new Error('Ambiguous owned NPC placement');
      if (existing.length === 1) return;
      let response: Npc | undefined;
      unresolved = true;
      response = lostReply(() => host.npcs.spawn(config));
      if (matches(response)) { created.set(response.id, response.interactionGeneration); unresolved = false; }
      const candidates = host.npcs.nearbyAt(tile, config.worldViewId!, 0).filter(matches);
      if (candidates.length === 0) unresolved = false;
      if (candidates.length !== 1 || (response && (candidates[0].id !== response.id || candidates[0].interactionGeneration !== response.interactionGeneration)))
        throw new Error('Owned NPC placement not confirmed');
      const npc = candidates[0];
      created.set(npc.id, npc.interactionGeneration);
      unresolved = false;
      const live = host.npcs.get(npc.id);
      if (!matches(live) || live.interactionGeneration !== npc.interactionGeneration) throw new Error('Owned NPC identity changed');
    },
    rollback() {
      const failures = undoAll(unresolved ? [() => {
        const candidates = host.npcs.nearbyAt(tile, config.worldViewId!, 0).filter(matches);
        if (candidates.length > 1) throw new Error('Cannot identify an unacknowledged NPC spawn');
        for (const npc of candidates) created.set(npc.id, npc.interactionGeneration);
        unresolved = false;
      }] : []);
      failures.push(...undoAll([...created].map(([id, generation]) => () => {
        const current = host.npcs.get(id);
        if (!matches(current) || current.interactionGeneration !== generation) return;
        lostReply(() => host.npcs.remove(id));
        const after = host.npcs.get(id);
        if (matches(after) && after.interactionGeneration === generation) throw new Error('Owned NPC removal not confirmed');
      })));
      if (failures.length) throw new Error(`Owned NPC cleanup failed: ${failures.map(String).join('; ')}`);
      created.clear();
    },
  };
}

/** Fresh, player-owned actor with optional host-owned lifetime. Existing actors are never adopted. A lost
 * spawn response is resolved against the pre-call identities at the source tile.
 * current() follows ordinary wandering within the captured plane/scope. Rollback
 * retires only the fresh actor at its original position/generation; independent
 * replacement or relocation is preserved. Durable expiry remains host-owned. */
export function prepareOwnedNpcSpawn(player: Player, host: Host, declaration: NpcSpawn): ProductionTransaction & { current(): Npc | undefined } {
  const config = JSON.parse(JSON.stringify(declaration)) as NpcSpawn;
  if (!validTile(config) || !bounded(config.id, 1) || config.ownerPlayerId !== player.id || !bounded(config.worldViewId!, -1)
    || !bounded(config.wanderRadius!, 0) || config.lifetimeTicks !== undefined && !bounded(config.lifetimeTicks, 1) || config.respawn === true || config.follower !== undefined)
    throw new Error('Invalid fresh owned NPC declaration');
  const tile = { x: config.x, y: config.y, level: config.level };
  const matches = (n: Npc | undefined): n is Npc => !!n && n.typeId === config.id && n.ownerPlayerId === player.id && !n.combat.isDying
    && n.position.level === config.level && n.position.worldViewId === config.worldViewId;
  const atOrigin = (n: Npc | undefined): n is Npc => matches(n) && n.position.x === config.x && n.position.y === config.y;
  const nearby = () => host.npcs.nearbyAt(tile, config.worldViewId!, 0);
  let attempted = false, unresolved = false, before = new Map<number, number>();
  let identity: { id: number; generation: number } | undefined;
  const fresh = () => nearby().filter(n => atOrigin(n) && before.get(n.id) !== n.interactionGeneration);
  const current = () => {
    const n = identity && host.npcs.get(identity.id);
    return matches(n) && n.interactionGeneration === identity!.generation ? n : undefined;
  };
  return {
    current,
    commit() {
      if (attempted) throw new Error('NPC spawn participant already used');
      attempted = true;
      before = new Map(nearby().map(n => [n.id, n.interactionGeneration]));
      unresolved = true;
      let response: Npc | undefined;
      response = lostReply(() => host.npcs.spawn(config));
      const candidates = fresh();
      if (candidates.length === 0) unresolved = false;
      if (candidates.length !== 1 || response && (response.id !== candidates[0].id || response.interactionGeneration !== candidates[0].interactionGeneration))
        throw new Error('Fresh owned NPC spawn not confirmed');
      identity = { id: candidates[0].id, generation: candidates[0].interactionGeneration };
      unresolved = false;
      if (!current()) throw new Error('Fresh owned NPC identity changed');
    },
    rollback() {
      if (unresolved) {
        const candidates = fresh();
        if (candidates.length > 1) throw new Error('Cannot identify an unacknowledged fresh NPC');
        if (candidates.length === 1) identity = { id: candidates[0].id, generation: candidates[0].interactionGeneration };
        unresolved = false;
      }
      const n = current();
      if (!atOrigin(n)) return;
      lostReply(() => host.npcs.remove(n.id));
      if (current()) throw new Error('Fresh owned NPC cleanup not confirmed');
      identity = undefined;
    },
  };
}

/** Enter a newly created private instance from a public scene. Existing instances
 * are never retired: their actors/state could not be reconstructed by rollback.
 * Instance-owned actors remain the host's responsibility; a caller can compose
 * a game-specific arrival/actor postcondition after this participant. */
export function preparePrivateInstanceEntry(player: Player, host: Host, declaration: InstanceSpec): ProductionTransaction {
  const spec = JSON.parse(JSON.stringify(declaration)) as InstanceSpec;
  const origin = position(player), generation = player.movement.teleportGeneration, session = player.sessionIdentity;
  const base = { x: ((spec.destination.x >> 3) - 6) * 8, y: ((spec.destination.y >> 3) - 6) * 8 };
  if (!validTile(spec.destination) || spec.exit && !validTile(spec.exit) || spec.deathRecovery && !validTile(spec.deathRecovery) || !validTile(origin) || origin.worldViewId !== -1 ||
      !Number.isSafeInteger(generation) || generation < 0 || generation >= Number.MAX_SAFE_INTEGER || host.instances.get(player.id))
    throw new Error('Invalid private instance origin or destination');
  const sameActor = () => host.world.player(player.id) === player && player.sessionIdentity === session;
  const validate = () => {
    if (!sameActor() || player.movement.teleportGeneration !== generation || !deepEqual(position(player), origin) || host.instances.get(player.id))
      throw new Error('Private instance origin changed');
  };
  let attempted = false, applied: ReturnType<typeof position> | undefined, view: number | undefined;
  return {
    validate,
    commit() {
      if (attempted) throw new Error('Private instance participant already used');
      validate(); attempted = true;
      lostReply(() => host.instances.create(player, spec));
      const handle = host.instances.get(player.id), current = position(player);
      if (handle && handle.playerId === player.id && handle.baseX === base.x && handle.baseY === base.y &&
          handle.worldViewId >= 0 && current.worldViewId === handle.worldViewId && player.movement.teleportGeneration === generation + 1) {
        applied = current; view = handle.worldViewId;
      }
      if (!sameActor() || !applied || !deepEqual(current, { ...spec.destination, worldViewId: view }))
        throw new Error('Private instance entry not confirmed');
    },
    rollback() {
      if (!applied || !sameActor() || player.movement.teleportGeneration !== generation + 1 ||
          !deepEqual(position(player), applied) || host.instances.get(player.id)?.worldViewId !== view) return;
      lostReply(() => host.instances.dispose(player, { x: origin.x, y: origin.y, level: origin.level }, 'scripted'));
      if (host.instances.get(player.id) || !deepEqual(position(player), origin)) throw new Error('Private instance restoration not confirmed');
      applied = undefined;
    },
  };
}

/** Fresh named actor in an exact scene/owner scope, public when owner is omitted.
 * Never adopts an occupied slot. The native unique name resolves a lost spawn
 * reply without scanning for matching actors. Compensation retires only this
 * life at its original tile; independent movement/replacement is preserved. */
export function prepareNamedNpcSpawn(host:Host,declaration:NpcSpawn):ProductionTransaction&{current():Npc|undefined}{
  const c=JSON.parse(JSON.stringify(declaration)) as NpcSpawn;
  if(!validTile(c)||!bounded(c.id,1)||!bounded(c.worldViewId!,-1)||!bounded(c.wanderRadius!,0)||
    c.idleMovement!==undefined&&!['autonomous','scripted'].includes(c.idleMovement)||
    !boundedKey(c.sourceKey)||
    c.ownerPlayerId!==undefined&&!bounded(c.ownerPlayerId,1)||c.respawn===true||c.follower!==undefined||
    c.lifetimeTicks!==undefined&&!bounded(c.lifetimeTicks,1))throw Error('Invalid named NPC declaration');
  const lookup=()=>host.npcs.findBySource(c.sourceKey!,c.worldViewId!,c.ownerPlayerId);
  const matches=(n:Npc|undefined):n is Npc=>!!n&&n.sourceKey===c.sourceKey&&n.typeId===c.id&&n.ownerPlayerId===c.ownerPlayerId&&
    n.position.worldViewId===c.worldViewId&&n.position.level===c.level&&!n.combat.isDying;
  let attempted=false,identity:{id:number;generation:number}|undefined;
  const current=()=>{const n=identity&&lookup();return matches(n)&&n.id===identity!.id&&n.interactionGeneration===identity!.generation?n:undefined;};
  const origin=(n:Npc|undefined)=>matches(n)&&n.position.x===c.x&&n.position.y===c.y;
  return {current,commit(){
    if(attempted||lookup())throw Error('Named NPC slot is occupied or participant already used');
    attempted=true;
    let reply:Npc|undefined;
    reply=lostReply(()=>host.npcs.spawn(c));
    const n=lookup();
    if(matches(n))identity={id:n.id,generation:n.interactionGeneration};
    if(!origin(n)||!identity||reply&&(reply.id!==identity.id||reply.interactionGeneration!==identity.generation))throw Error('Named NPC spawn not confirmed');
  },rollback(){
    const n=current();if(!origin(n))return;
    lostReply(()=>host.npcs.remove(n!.id));
    if(current())throw Error('Named NPC cleanup not confirmed');
    identity=undefined;
  }};
}
