import type { Widget } from "@runic/protocol/wire";

export type WidgetServerPayload = Widget;

export type WidgetActionClientPayload = {
    widgetId: number;
    groupId: number;
    childId: number;
    option?: string;
    target?: string;
    /**
     * Matches OSRS "OP" numbering where 0 refers to the widget's target verb,
     * 1 is the first entry in actions[], etc. Undefined when the option
     * could not be mapped to a canonical slot.
     */
    opId?: number;
    /** 1-based submenu entry index when the op was invoked from an op submenu. */
    subOpId?: number;
    /** Optional contextual coords relative to the widget surface (canvas pixels). */
    cursorX?: number;
    cursorY?: number;
    /** True when triggered via default left-click instead of an explicit menu selection. */
    isPrimary?: boolean;
    /** Optional slot/index metadata for item grids or list widgets. */
    slot?: number;
    itemId?: number;
};

/** What an interface open carries besides its group, for `open_sub` and a top-level `set_root`. */
export type WidgetOpenOptions = {
    /** Optional varps to set before opening the interface */
    varps?: Record<number, number>;
    /** Optional varbits to set before opening the interface */
    varbits?: Record<number, number>;
    /** Optional widget UIDs to hide immediately after mount (same packet/frame). */
    hiddenUids?: number[];
    /** Optional scripts to run BEFORE mounting the interface (e.g., 2379 for chatbox setup) */
    preScripts?: Array<{ scriptId: number; args: (number | string)[] }>;
    /** Optional scripts to run AFTER the interface is fully loaded (widgets indexed) */
    postScripts?: Array<{ scriptId: number; args: (number | string)[] }>;
};
