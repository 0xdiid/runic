/** Presentation-only contracts. Game rules and actionable choices remain server-owned. */
export interface HudMeter {
    label: string;
    value: number;
    max: number;
}
export interface EncounterView {
    version: 1;
    participants: Array<HudMeter & { name: string }>;
    resources: Array<HudMeter & { display: 'meter' | 'pips' }>;
    status: string;
    hint: string;
    note: string;
    prose: string;
}

const record = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.length <= 4096;
const meter = (value: unknown): value is HudMeter & Record<string, unknown> => record(value) &&
    text(value.label) && typeof value.value === 'number' && Number.isFinite(value.value) &&
    typeof value.max === 'number' && Number.isFinite(value.max) && value.max > 0 &&
    value.value >= 0 && value.value <= value.max;

/** Reject unsupported or malformed snapshots instead of inventing game state. */
export function readEncounter(textValue: string | undefined): EncounterView | undefined {
    if (!textValue || textValue.length > 65536) return;
    try {
        const value: unknown = JSON.parse(textValue);
        if (!record(value) || value.version !== 1 || !Array.isArray(value.participants) ||
            !value.participants.length || value.participants.length > 16 ||
            !Array.isArray(value.resources) || value.resources.length > 16 ||
            ![value.status, value.hint, value.note, value.prose].every(text)) return;
        if (!value.participants.every(p => meter(p) && text(p.name))) return;
        if (!value.resources.every(r => meter(r) && (r.display === 'meter' ||
            (r.display === 'pips' && Number.isSafeInteger(r.value) && Number.isSafeInteger(r.max) && r.max <= 32)))) return;
        return value as unknown as EncounterView;
    } catch { return; }
}

export const adventureHudIntent = {name: 'adventure_hud_action', fields: {revision: 'string', action: 'string'}} as const;
export interface HudAction { id: string; label: string; icon?: string; key?: string; disabled?: boolean; active?: boolean; state?: 'complete' | 'started' | 'unstarted' }
export interface HudInventoryItem { name: string; quantity: number; itemId?: number; image?: string; action: HudAction }
export interface HudInventory { capacity: number; label: string; summary: string; hint: string; items: HudInventoryItem[]; tools: HudAction[] }
export interface HudPanel {
    id: string; kind: 'text' | 'dialogue' | 'inventory' | 'encounter' | 'creator';
    title: string; eyebrow: string; description: string; prose: string; notice: string;
    actions: HudAction[]; close?: HudAction; previous?: HudAction; next?: HudAction; pageLabel: string;
    inventory?: HudInventory; encounter?: EncounterView;
    preview?: {src: string; columns: number; rows: number; index: number};
}
/** A worn slot; `action` and `itemId` are absent while nothing is worn there. */
export interface HudWornSlot { slot: number; label: string; name: string; itemId?: number; action?: HudAction }
export interface HudOffer { text: string; accept: HudAction; decline: HudAction }
export interface HudNeighbour { name: string; actions: HudAction[] }
/** The player's own character, always available: what it carries and wears, what it can express, who it can reach. */
export interface HudSelf {
    preview?: {src: string; columns: number; rows: number; index: number};
    worn: HudWornSlot[];
    inventory: HudInventory;
    previous?: HudAction; next?: HudAction;
    stats: {label: string; value: string}[];
    /** each skill's level, and how far through it the player is (0 to 100) */
    levels?: {key: string; level: number; percent: number}[];
    emotes: HudAction[]; moods: HudAction[]; badge: HudAction;
    neighbours: HudNeighbour[];
    offers: HudOffer[];
}
/** `x`/`y`: tiles from the room's origin, y growing north. */
export interface HudMapExit { name: string; to: string; x: number; y: number; facing: string; action: HudAction }
export interface HudMap {
    origin: {x: number; y: number};
    size: {w: number; h: number};
    exits: HudMapExit[];
    rooms: {slug: string; name: string; visited: boolean; exits: {to: string; facing: string}[]}[];
}
export interface AdventureHudView {
    version: 1;
    identity: {name: string; subtitle: string; detail: string; progress: number; icon: string; action?: HudAction};
    /** `slug`: the room's authoring id (the studio's `#/room/<slug>`), when the pack knows one. */
    location: {label: string; name: string; slug?: string};
    tracker?: {label: string; title: string; detail: string; action?: HudAction; dismiss?: HudAction};
    panel?: HudPanel;
    self?: HudSelf;
    map?: HudMap;
    navigation: HudAction[];
    help?: HudAction; hint: string; toast: string;
    chat: {label: string; placeholder: string};
    modal: boolean;
}
export interface AdventureHudEnvelope { revision: string; view: AdventureHudView }
const integer = (v: unknown, min: number, max: number): v is number => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
const key = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(v);
const asset = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 2048 && !/["'()\\\x00-\x20]/.test(v) && !v.startsWith('//') && (!v.includes(':') || /^https?:\/\//.test(v));
const action = (v: unknown): v is HudAction => record(v) && key(v.id) && text(v.label) &&
    (v.icon === undefined || key(v.icon)) && (v.key === undefined || (typeof v.key === 'string' && /^[a-zA-Z0-9]$/.test(v.key))) &&
    (v.disabled === undefined || typeof v.disabled === 'boolean') && (v.active === undefined || typeof v.active === 'boolean') &&
    (v.state === undefined || ['complete','started','unstarted'].includes(String(v.state)));
const optionalAction = (v: unknown) => v === undefined || action(v);
const actions = (v: unknown): v is HudAction[] => Array.isArray(v) && v.length <= 128 && v.every(action);
const strings = (v: Record<string, unknown>, keys: string[]) => keys.every(k => text(v[k]));
function inventory(v: unknown): v is HudInventory {
    return record(v) && integer(v.capacity,1,256) && strings(v,['label','summary','hint']) && actions(v.tools) &&
        Array.isArray(v.items) && v.items.length <= v.capacity && v.items.every(i => record(i) && text(i.name) &&
            integer(i.quantity,1,0x7fffffff) && (i.itemId === undefined || integer(i.itemId,0,0x7fffffff)) &&
            (i.image === undefined || asset(i.image)) && action(i.action));
}
function preview(v: unknown): boolean {
    return record(v) && asset(v.src) && integer(v.columns,1,64) && integer(v.rows,1,64) && integer(v.index,0,(v.columns as number)*(v.rows as number)-1);
}
function panel(v: unknown): v is HudPanel {
    if (!record(v) || !key(v.id) || !['text','dialogue','inventory','encounter','creator'].includes(String(v.kind)) ||
        !strings(v,['title','eyebrow','description','prose','notice','pageLabel']) || !actions(v.actions) ||
        ![v.close,v.previous,v.next].every(optionalAction)) return false;
    if (v.inventory !== undefined && !inventory(v.inventory)) return false;
    if (v.encounter !== undefined && !readEncounter(JSON.stringify(v.encounter))) return false;
    if (v.preview !== undefined && !preview(v.preview)) return false;
    return (v.kind !== 'inventory' || v.inventory !== undefined) && (v.kind !== 'encounter' || v.encounter !== undefined) &&
        (v.kind !== 'creator' || v.preview !== undefined);
}
function self(v: unknown): v is HudSelf {
    return record(v) && (v.preview === undefined || preview(v.preview)) && inventory(v.inventory) &&
        Array.isArray(v.worn) && v.worn.every(w => record(w) && integer(w.slot,0,64) && text(w.label) && text(w.name) &&
            (w.itemId === undefined || integer(w.itemId,0,0x7fffffff)) && optionalAction(w.action)) &&
        optionalAction(v.previous) && optionalAction(v.next) &&
        Array.isArray(v.stats) && v.stats.every(row => record(row) && text(row.label) && text(row.value)) &&
        (v.levels === undefined || (Array.isArray(v.levels) && v.levels.length <= 64 && v.levels.every(l => record(l) && key(l.key) && integer(l.level,1,999) && integer(l.percent,0,100)))) &&
        actions(v.emotes) && actions(v.moods) && action(v.badge) &&
        Array.isArray(v.neighbours) && v.neighbours.every(n => record(n) && text(n.name) && actions(n.actions)) &&
        Array.isArray(v.offers) && v.offers.every(o => record(o) && text(o.text) && action(o.accept) && action(o.decline));
}
function map(v: unknown): v is HudMap {
    const tile = (x: unknown): x is number => integer(x,0,4096);
    return record(v) && record(v.origin) && integer(v.origin.x,0,65535) && integer(v.origin.y,0,65535) &&
        record(v.size) && tile(v.size.w) && tile(v.size.h) &&
        Array.isArray(v.exits) && v.exits.every(e => record(e) && text(e.name) && text(e.to) && tile(e.x) && tile(e.y) && text(e.facing) && action(e.action)) &&
        Array.isArray(v.rooms) && v.rooms.every(r => record(r) && key(r.slug) && text(r.name) && typeof r.visited === 'boolean' &&
            Array.isArray(r.exits) && r.exits.every(e => record(e) && key(e.to) && text(e.facing)));
}
/** All offered actions, including disabled actions (which the server must reject). */
export function hudActions(view: AdventureHudView): HudAction[] {
    const p = view.panel, s = view.self;
    return [...(view.map?.exits.map(e=>e.action)??[]),
        ...(s?[...s.worn.map(w=>w.action),...s.inventory.items.map(i=>i.action),s.previous,s.next,...s.emotes,...s.moods,s.badge,
            ...s.neighbours.flatMap(n=>n.actions),...s.offers.flatMap(o=>[o.accept,o.decline])]:[]),
        view.identity.action,view.tracker?.action,view.tracker?.dismiss,...view.navigation,view.help,
        ...(p?.actions??[]),p?.close,p?.previous,p?.next,...(p?.inventory?.tools??[]),
        ...(p?.inventory?.items.map(i=>i.action)??[])].filter((a): a is HudAction => a !== undefined);
}
export function readAdventureHud(serialized: string | undefined): AdventureHudEnvelope | undefined {
    if (!serialized || serialized.length > 262144) return;
    try {
        const envelope: unknown = JSON.parse(serialized);
        if (!record(envelope) || typeof envelope.revision !== 'string' || !envelope.revision.length || envelope.revision.length > 256) return;
        const v = envelope.view;
        if (!record(v) || v.version !== 1 || !record(v.identity) || !strings(v.identity,['name','subtitle','detail','icon']) ||
            typeof v.identity.progress !== 'number' || !Number.isFinite(v.identity.progress) || v.identity.progress < 0 || v.identity.progress > 100 ||
            !optionalAction(v.identity.action) || !record(v.location) || !strings(v.location,['label','name']) || (v.location.slug !== undefined && !key(v.location.slug)) ||
            !actions(v.navigation) || !optionalAction(v.help) || !strings(v,['hint','toast']) || typeof v.modal !== 'boolean' ||
            !record(v.chat) || !strings(v.chat,['label','placeholder']) || (v.panel !== undefined && !panel(v.panel)) ||
            (v.self !== undefined && !self(v.self)) || (v.map !== undefined && !map(v.map))) return;
        if (v.tracker !== undefined && (!record(v.tracker) || !strings(v.tracker,['label','title','detail']) ||
            !optionalAction(v.tracker.action) || !optionalAction(v.tracker.dismiss))) return;
        const view = v as unknown as AdventureHudView;
        // Reusing an ID is permitted only for the same offer (e.g. dock and tracker links).
        const seen = new Map<string,string>();
        for (const a of hudActions(view)) {
            const value = JSON.stringify(a);
            if (seen.has(a.id) && seen.get(a.id) !== value) return;
            seen.set(a.id,value);
        }
        const shortcuts = view.navigation.map(a=>a.key?.toLowerCase()).filter(Boolean);
        if (new Set(shortcuts).size !== shortcuts.length) return;
        return envelope as unknown as AdventureHudEnvelope;
    } catch { return; }
}
