import type { LoginState } from "../../LoginState";
import type { LoginRendererHost } from "../host";

export function getMobileWorldIndexAtPosition(host: LoginRendererHost, state: LoginState, x: number, y: number, width: number, height: number) {

        const ROW_HEIGHT = 60;
        const HEADER_HEIGHT = 50;
        const CLOSE_BUTTON_SIZE = 44;

        // Check close button first
        const closeX = width - CLOSE_BUTTON_SIZE - 4;
        const closeY = (HEADER_HEIGHT - CLOSE_BUTTON_SIZE) / 2;
        if (
            x >= closeX &&
            x <= closeX + CLOSE_BUTTON_SIZE &&
            y >= closeY &&
            y <= closeY + CLOSE_BUTTON_SIZE
        ) {
            return -2; // Special value for close button
        }

        if (y < HEADER_HEIGHT) return -1;

        const listY = y - HEADER_HEIGHT + state.mobileWorldSelectScrollOffset;
        const index = Math.floor(listY / ROW_HEIGHT);

        if (index >= 0 && index < host.currentSortedWorlds.length) {
            return index;
        }

        return -1;
    
}
