export interface SelectedSpellPayloadFields {
    selectedSpellWidgetId?: number;
    spellbookGroupId?: number;
    widgetChildId?: number;
    selectedSpellChildIndex?: number;
    selectedSpellItemId?: number;
}

export interface NormalizedSelectedSpellPayload extends SelectedSpellPayloadFields {
    selectedSpellWidgetId: number;
    spellbookGroupId: number;
    widgetChildId: number;
    selectedSpellChildIndex: number;
    selectedSpellItemId: number;
}

export function buildSelectedSpellPayload(
    selectedSpellWidgetIdRaw: number,
    selectedSpellChildIndexRaw?: number,
    selectedSpellItemIdRaw?: number,
): NormalizedSelectedSpellPayload | undefined {
    const selectedSpellWidgetId = selectedSpellWidgetIdRaw | 0;
    if (!(selectedSpellWidgetId > 0)) {
        return undefined;
    }

    const fallbackChildIndex = selectedSpellWidgetId & 0xffff;
    const selectedSpellChildIndex =
        Number.isFinite(selectedSpellChildIndexRaw) && (selectedSpellChildIndexRaw as number) >= 0
            ? (selectedSpellChildIndexRaw as number) | 0
            : fallbackChildIndex;
    const selectedSpellItemId =
        Number.isFinite(selectedSpellItemIdRaw) && (selectedSpellItemIdRaw as number) >= 0
            ? (selectedSpellItemIdRaw as number) | 0
            : -1;

    return {
        selectedSpellWidgetId,
        spellbookGroupId: (selectedSpellWidgetId >>> 16) & 0xffff,
        widgetChildId: selectedSpellChildIndex,
        selectedSpellChildIndex,
        selectedSpellItemId,
    };
}

/** The spellbook component a `cast` intent names. */
export function selectedSpellComponent(p: NormalizedSelectedSpellPayload): number {
    return ((p.spellbookGroupId & 0xffff) << 16) | (p.widgetChildId & 0xffff);
}
