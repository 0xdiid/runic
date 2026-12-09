/** Whether a key pressed outside the game element still counts as held: not while typing, not a shortcut. */
export function heldKeyCounts(
    event: Pick<KeyboardEvent, "target" | "ctrlKey" | "metaKey" | "altKey">,
    element: unknown,
): boolean {
    if (event.target === element || event.ctrlKey || event.metaKey || event.altKey) return false;
    const t = event.target as { tagName?: string; isContentEditable?: boolean } | null;
    return !(t?.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t?.tagName ?? ""));
}
