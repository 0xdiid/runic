import { getServerListUrl } from "../../../config/clientEnv";
import type { ServerListEntry } from "./types";

export const FALLBACK_SERVERS: ServerListEntry[] = [
    {
        name: "Local Development",
        address: "localhost:43594",
        secure: false,
        playerCount: null,
        maxPlayers: 2047,
    },
];

export const SERVER_LIST_URL = getServerListUrl();

export const LOGIN_LAYOUT = {
    LOGIN_BOX_X: 202,
    LOGIN_BOX_CENTER: 382,
    TITLEBOX_Y: 170,
    TITLEBOX_FALLBACK_WIDTH: 360,
    TITLEBOX_FALLBACK_HEIGHT: 200,
    BOTTOM_CONTROLS_RESERVE: 52,
    CONTENT_WIDTH: 765,
    SCENE_WIDTH: 765,
    SCENE_HEIGHT: 503,
    TITLE_BG_WIDTH: 1089,
    TITLE_BG_CROP_X: Math.floor((1089 - 765) / 2),
    MAX_BG_WIDTH: 765,
    MAX_BG_HEIGHT: 503,
    CARET_BLINK_INTERVAL_MS: 500,
} as const;
