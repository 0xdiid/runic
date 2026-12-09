// The pack's gameframe table (the server's `client_layout` on entry): toplevel roots by display
// mode and the chatbox input line.
import type { ServerMessage } from "@runic/protocol/wire";

export type ClientLayout = Extract<ServerMessage, { type: "client_layout" }>["payload"];
export type LayoutRoot = ClientLayout["roots"][number];

/** `DisplayMode.MOBILE`: the root without the desktop popout panel. */
export const MOBILE_DISPLAY_MODE = 4;

/** No gameframe: the layout until the server's arrives, ahead of the entry frame's tick. */
const NO_LAYOUT: ClientLayout = { roots: [], chatInput: { group: -1, child: -1 } };

let layout: ClientLayout = NO_LAYOUT;

export function setClientLayout(next: ClientLayout): void {
    layout = next;
}

export function getClientLayout(): ClientLayout {
    return layout;
}

export function layoutRoot(group: number): LayoutRoot | undefined {
    return layout.roots.find((r) => r.group === group);
}

/** Whether the group is the layout's mobile root (display mode MOBILE). */
export function isMobileRoot(group: number | undefined): boolean {
    return group !== undefined && layoutRoot(group)?.displayMode === MOBILE_DISPLAY_MODE;
}
