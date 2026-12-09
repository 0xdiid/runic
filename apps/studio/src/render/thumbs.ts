// Live turntables for every library card, the inspector and the asset studio, from ONE shared
// offscreen WebGL renderer (spec §5): each card's model is rendered into a scissored corner of the shared
// canvas and copied into the card's own 2D canvas. Only cards in view are drawn (IntersectionObserver),
// a few per frame round-robin; a hovered card turns faster and is drawn every frame; `always` canvases
// (the inspector) are drawn every frame. The light stays fixed while the model turns (light.ts), as in the
// game. With prefers-reduced-motion the models hold a three-quarter view and do not turn.

import * as THREE from "three";

import { MATERIALS, relight, turntableGeometry, type LibraryMeshEntry } from "./meshes.ts";

type Card = {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    entry: LibraryMeshEntry;
    visible: boolean;
    hover: boolean;
    always: boolean;
    phase: number;
    /** last drawn angle; NaN = never drawn */
    drawn: number;
    drag: number | null;
};

type Rig = { pivot: THREE.Group; model: THREE.Mesh; geo: THREE.BufferGeometry; height: number; radius: number; cy: number };

const PER_FRAME = 4;
const SPIN = 0.00055; // rad per ms
const SPIN_HOVER = 0.0016;
const REST = -0.62; // three-quarter view: front (south) and west side
const MAX_PX = 512;
const PLINTH = 0x66686c; // FLOORS.carpet

const reduced = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

class ThumbRenderer {
    private renderer: THREE.WebGLRenderer | null = null;
    private scene = new THREE.Scene();
    private camera = new THREE.PerspectiveCamera(26, 1, 0.05, 60);
    private rigs = new Map<string, Rig>();
    private cards = new Set<Card>();
    private io: IntersectionObserver | null = null;
    private raf = 0;
    private rr = 0;
    /** frames drawn (tests read it) */
    frames = 0;
    private plinthMat = new THREE.MeshBasicMaterial({ color: PLINTH });

    private ensure(): THREE.WebGLRenderer {
        if (this.renderer) return this.renderer;
        const canvas = document.createElement("canvas");
        const r = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true, powerPreference: "low-power" });
        r.outputColorSpace = THREE.LinearSRGBColorSpace;
        r.setPixelRatio(1);
        r.setSize(MAX_PX, MAX_PX, false);
        r.setClearColor(0x000000, 0);
        r.setScissorTest(true);
        this.renderer = r;
        this.io = new IntersectionObserver((es) => {
            for (const e of es) for (const c of this.cards) if (c.canvas === e.target) c.visible = e.isIntersecting;
            this.kick();
        });
        return r;
    }

    private rig(e: LibraryMeshEntry): Rig {
        let r = this.rigs.get(e.key);
        if (r) return r;
        const geo = turntableGeometry(e);
        const model = new THREE.Mesh(geo, MATERIALS);
        const shape = e.shapes[0] ?? 10;
        const decor = shape === 4 || shape === 5;
        const wall = shape <= 3 || shape === 9;
        const inner = new THREE.Group();
        inner.add(model);
        // walls sit on their tile's west edge: slide them to the middle of the plinth; wall decorations hang
        // in the air at their height, so they are framed on their own, without a floor tile under them
        if (wall) model.position.x = 0.45;
        if (!decor) {
            const fw = e.footprint.w, fh = e.footprint.h;
            const plinth = new THREE.Mesh(new THREE.BoxGeometry(fw, 0.04, fh), this.plinthMat);
            plinth.position.y = -0.02;
            inner.add(plinth);
        }
        const box = new THREE.Box3().setFromObject(inner);
        const c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
        inner.position.set(-c.x, decor ? -box.min.y : 0, -c.z);
        const pivot = new THREE.Group();
        pivot.add(inner);
        r = { pivot, model, geo, height: decor ? s.y : box.max.y, radius: Math.max(s.x, s.z) * 0.5 + 0.06, cy: (box.min.y + box.max.y) / 2 };
        this.rigs.set(e.key, r);
        return r;
    }

    register(canvas: HTMLCanvasElement, entry: LibraryMeshEntry, opts: { always?: boolean; phase?: number } = {}): () => void {
        this.ensure();
        const ctx = canvas.getContext("2d");
        if (!ctx) return () => {};
        const card: Card = { canvas, ctx, entry, visible: !!opts.always, hover: false, always: !!opts.always, phase: opts.phase ?? hashPhase(entry.key), drawn: NaN, drag: null };
        this.cards.add(card);
        this.io!.observe(canvas);
        this.draw(card, performance.now());
        this.kick();
        return () => {
            this.cards.delete(card);
            this.io?.unobserve(canvas);
        };
    }

    setHover(canvas: HTMLCanvasElement, hover: boolean): void {
        for (const c of this.cards) if (c.canvas === canvas) c.hover = hover;
        this.kick();
    }

    /** Drag to turn (inspector): `delta` radians added to the card's phase. */
    nudge(canvas: HTMLCanvasElement, delta: number): void {
        for (const c of this.cards) if (c.canvas === canvas) c.phase += delta;
        this.kick();
    }

    private angle(c: Card, t: number): number {
        if (reduced()) return c.phase + REST;
        return c.phase + REST + t * (c.hover ? SPIN_HOVER : SPIN);
    }

    private draw(c: Card, t: number): void {
        const a = this.angle(c, t);
        if (a === c.drawn) return;
        this.drawAt(c, a);
    }

    private drawAt(c: Card, a: number): void {
        const r = this.renderer!;
        const rig = this.rig(c.entry);
        const w = Math.min(MAX_PX, c.canvas.width), h = Math.min(MAX_PX, c.canvas.height);
        if (!w || !h) return;
        rig.pivot.rotation.y = a;
        relight(rig.geo, c.entry, -a);
        this.scene.add(rig.pivot);
        const aspect = w / h;
        this.camera.aspect = aspect;
        this.camera.updateProjectionMatrix();
        // frame the bounding sphere (the model on its plinth) in the narrower of the two fields of view
        const elev = 0.5;
        const halfV = THREE.MathUtils.degToRad(this.camera.fov / 2);
        const halfH = Math.atan(Math.tan(halfV) * aspect);
        const R = Math.hypot(rig.radius, rig.height / 2) * 1.04;
        const dist = R / Math.sin(Math.min(halfV, halfH));
        const cy = rig.height * 0.47;
        this.camera.position.set(0, cy + Math.sin(elev) * dist, Math.cos(elev) * dist);
        this.camera.lookAt(0, cy, 0);
        r.setViewport(0, 0, w, h);
        r.setScissor(0, 0, w, h);
        r.render(this.scene, this.camera);
        this.scene.remove(rig.pivot);
        c.ctx.clearRect(0, 0, c.canvas.width, c.canvas.height);
        c.ctx.drawImage(r.domElement, 0, MAX_PX - h, w, h, 0, 0, c.canvas.width, c.canvas.height);
        c.drawn = a;
        this.frames++;
    }

    private kick(): void {
        if (!this.raf) this.raf = requestAnimationFrame(this.tick);
    }

    private tick = (t: number): void => {
        this.raf = 0;
        for (const c of [...this.cards]) if (!c.canvas.isConnected) this.cards.delete(c);
        const live = [...this.cards].filter((c) => c.visible);
        if (!live.length) return;
        const still = reduced();
        const spinning = live.filter((c) => !c.hover && !c.always);
        const n = Math.min(spinning.length, PER_FRAME);
        for (let i = 0; i < n; i++) this.draw(spinning[(this.rr + i) % spinning.length], t);
        this.rr = spinning.length ? (this.rr + n) % spinning.length : 0;
        for (const c of live) if (c.hover || c.always) this.draw(c, t);
        // keep going while something can still change; with reduced motion only until every card has its frame
        if (!still || live.some((c) => Number.isNaN(c.drawn) || c.drawn !== this.angle(c, t))) this.kick();
    };

    /** A still of `entry` at `angle` (radians, 0 = facing the camera) as a PNG data URL: the fidelity sheet. */
    snapshot(entry: LibraryMeshEntry, angle: number, w = 256, h = 256): string {
        this.ensure();
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const card: Card = { canvas, ctx: canvas.getContext("2d")!, entry, visible: true, hover: false, always: false, phase: angle - REST, drawn: NaN, drag: null };
        this.drawAt(card, angle);
        return canvas.toDataURL("image/png");
    }

    stats(): { cards: number; visible: number; frames: number } {
        return { cards: this.cards.size, visible: [...this.cards].filter((c) => c.visible).length, frames: this.frames };
    }
}

function hashPhase(key: string): number {
    let h = 0;
    for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) | 0;
    return ((h >>> 0) % 628) / 100;
}

export const thumbs = new ThumbRenderer();
(globalThis as unknown as { __thumbs?: ThumbRenderer }).__thumbs = thumbs;
