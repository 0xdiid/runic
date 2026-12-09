// The game the studio edits and the modules its game.json `studio` block declares, each a path under the game
// directory:
//   objects, generated, floors, styles  its library additions (world-authoring objects/game.ts)
//   assets   the asset build publish runs; RUNIC_ROOMS_DIR names the rooms it builds
//   preview  Play's preview tool (PreviewTool)
//   service  the API of the game's own studio areas (GameService)
//   ui       the game's own studio areas (apps/studio/src/game.ts, loaded by vite.config.ts)

import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { loadGameLibrary } from "../../../../packages/world-authoring/src/objects/game.ts";
import { gamePack, readManifest, type GameManifest } from "../../../../tools/game.mjs";
import type { Line, SaveFacts } from "../../src/api-types.ts";
import type { Who } from "./auth.ts";
import type { Logger } from "./log.ts";
import type { PreviewUpdate } from "./runic-updates.ts";

export type Route = { method: string; re: RegExp; handle: (req: IncomingMessage, res: ServerResponse, m: RegExpExecArray, who: Who) => Promise<void> };
export type Sse = { line: (l: Line) => void; done: (v: unknown) => void; error: (e: unknown) => void };
export type Helpers = {
    json: (res: ServerResponse, status: number, body: unknown) => void;
    body: <T>(req: IncomingMessage) => Promise<T>;
    sse: (res: ServerResponse) => Sse;
};

export type PreviewRequest = { room?: string; roomsDir?: string; look?: string };
export type PreviewTool = {
    /** builds and starts a preview world; rejects with `code: "PREVIEW_CANCELLED"` when a newer request replaced it */
    startPreview(request: PreviewRequest, onLine: (l: Line) => void): Promise<{ url: string } & Record<string, unknown>>;
    /** stops the preview of `room` (any when absent); false when that room's preview was not the one running */
    stopPreview(room?: string): Promise<boolean>;
    updatePreview(request: { room: string; roomsDir: string }, onLine: (l: Line) => void, isCurrent: () => boolean): Promise<PreviewUpdate>;
};

export type GameContext = {
    dir: string;
    root: string;
    log: Logger;
    h: Helpers;
    /** starts a preview world through the studio, which tracks and stops it */
    preview: (request: PreviewRequest, onLine: (l: Line) => void) => Promise<unknown>;
};
export type GameService = {
    routes?: (ctx: GameContext) => Route[];
    /** what the console shows of a save */
    saveFacts?: (save: Record<string, unknown>) => SaveFacts;
    /** each room's single-spot features in world tiles, by room slug */
    roomFeatures?: (dir: string) => Record<string, Array<{ kind: string; x: number; y: number }>>;
};

export type StudioGame = {
    dir: string;
    manifest: GameManifest;
    /** the built pack an upgrade switches to */
    pack: string;
    /** the asset build script, or null when the game has none */
    assets: string | null;
    preview: PreviewTool | null;
    service: GameService;
};

const at = (dir: string, rel: string): string => path.join(dir, rel);

export async function loadStudioGame(dir: string): Promise<StudioGame> {
    const manifest = readManifest(dir);
    const decl = manifest.studio ?? {};
    await loadGameLibrary(dir);
    const load = async <T>(rel: string | undefined): Promise<T | null> => (rel ? ((await import(pathToFileURL(at(dir, rel)).href)) as T) : null);
    return {
        dir,
        manifest,
        pack: gamePack(dir, manifest),
        assets: decl.assets ? at(dir, decl.assets) : null,
        preview: await load<PreviewTool>(decl.preview),
        service: (await load<GameService>(decl.service)) ?? {},
    };
}
