import react from "@vitejs/plugin-react";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, searchForWorkspaceRoot } from "vite";

import { readManifest } from "../../tools/game.mjs";
import { apiPort, gameDirOf } from "./service/src/config.ts";

const ui = Number(process.env.BUILDER_UI_PORT ?? 3180);
const api = apiPort();
/** node_modules may be a symlink into another checkout (a worktree sharing one install): allow its real path too */
const modules = fileURLToPath(new URL("./node_modules", import.meta.url));
const realModules = existsSync(modules) ? realpathSync(modules) : modules;
/** the game's own studio areas (src/game.ts); the tests run without a game */
const gameDir = process.env.RUNIC_GAME ? gameDirOf() : null;
const game = gameDir ? readManifest(gameDir) : null;
const gameUi = gameDir && game?.studio?.ui ? path.join(gameDir, game.studio.ui) : fileURLToPath(new URL("./src/no-game.ts", import.meta.url));

export default defineConfig({
    plugins: [react()],
    resolve: { alias: { "@game/studio": gameUi }, dedupe: ["react", "react-dom", "three"] },
    define: { __GAME_TITLE__: JSON.stringify(game?.title ?? "Runic") },
    server: {
        host: "127.0.0.1",
        port: ui,
        strictPort: true,
        // the stage draws an exterior room's vista with world-authoring's pure generator (ADR 0016)
        fs: { allow: [searchForWorkspaceRoot(process.cwd()), fileURLToPath(new URL("../../packages/world-authoring/src/vista.ts", import.meta.url)), realModules] },
        proxy: {
            "/api": { target: `http://127.0.0.1:${api}`, changeOrigin: false },
            "/auth": { target: `http://127.0.0.1:${api}`, changeOrigin: false },
            "/ws": { target: `ws://127.0.0.1:${api}`, ws: true, changeOrigin: false },
        },
    },
    test: {
        // the games' studio areas are tested with the studio's
        dir: "../..",
        include: ["apps/studio/src/**/*.test.ts", "apps/studio/service/src/**/*.test.ts", "games/*/studio/**/*.test.ts"],
        environment: "node",
    },
} as ReturnType<typeof defineConfig> & { test: unknown });
