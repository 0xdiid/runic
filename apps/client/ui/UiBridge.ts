/**
 * State the GL widget layer, the world's Choose Option menu, CS2 and the React shell share: the
 * open menu, the pointer in UI space and the shell's widget action hooks. One client per page,
 * so one bridge.
 */
export interface UiBridge {
    /** The open Choose Option menu (world or widgets). */
    menu?: any;
    mouseX?: number;
    mouseY?: number;
    closeWorldMenu?: () => void;
    onWidgetAction?: (event: any) => void;
    onWidgetExamine?: (widget: any) => void;
    /** Another presenter shows this menu (a game's own UI); the GL menu then draws nothing. */
    menuPresenter?: (menu: any) => boolean;
    /** Tiles where overhead chat draws smaller (see ui/tileKey.ts); set by a game's interface. */
    quietTiles?: ReadonlySet<number>;
    /** The GL widget pass's own scratch (menu runtime, scrollbars, roots). */
    [scratch: string]: any;
}

export const uiBridge: UiBridge = {};
