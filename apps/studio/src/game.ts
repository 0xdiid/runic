// The game's own studio areas: the module its game.json `studio.ui` names exports `areas` and `mark` (drawn beside
// the title on the sign-in screen, or null), and vite.config.ts
// aliases `@game/studio` to it (to no-game.ts when the game declares none). `__GAME_TITLE__` is its title.

import type { ReactNode } from "react";

import type { Chrome } from "./ui/Shell.tsx";

export type GameArea = {
    /** the route, `#/<id>[...]`, and the label in the area switch */
    id: string;
    label: string;
    /** a whole page that draws the shell itself through `chrome`; otherwise a console sheet over the room stage */
    page?: boolean;
    render: (p: { chrome: Chrome; onAuthError: (e: unknown) => void }) => ReactNode;
};

declare global {
    const __GAME_TITLE__: string;
}
