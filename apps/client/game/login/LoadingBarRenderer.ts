
/**
 * OSRS-style Loading Bar Renderer
 * Matches OSRS loading bar rendering.
 *
 * Used during cache download before LoginRenderer is available.
 * Also used by LoginRenderer during asset loading phase.
 */

export const LOADING_BAR = {
    WIDTH: 304,
    HEIGHT: 34,
    COLOR: "#8c1111",
    CONTENT_WIDTH: 765,
    CONTENT_HEIGHT: 503,
    BAR_Y: 240,
} as const;

