import { INVENTORY_GROUP, SPELLBOOK_GROUP } from "../../common/gamemode/ClientIds";
import {
    sendInventoryUse,
    sendInventoryUseOn,
    sendSpellCast,
    sendWidgetAction,
} from "../../network/ServerConnection";
import { pushIntent } from "../../network/serverConnection/intents";
import type { Cs2Vm } from "../../rs/cs2/Cs2Vm";
import type { VarManager } from "../../rs/config/vartype/VarManager";
import type { Inventory } from "../../rs/inventory/Inventory";
import { buildSelectedSpellPayload, selectedSpellComponent } from "../../common/spells/selectedSpellPayload";
import type { WidgetManager } from "../../widgets/WidgetManager";
import { isWidgetUseTarget } from "../../widgets/WidgetFlags";
import { ClientState } from "../ClientState";
import type { InputManager } from "../InputManager";
import { inferWidgetOpId, type WidgetActionEvent } from "./widgetActionPayload";

export type SelectedSpellInfo = {
    spellId: number;
    spellName: string;
    spellLevel?: number;
    runes?: Array<{ itemId: number; quantity: number; name?: string }>;
    sourceWidget?: any;
};

export type SpellSelectionState = {
    widgetId: number;
    childIndex: number;
    itemId: number;
};

export type WidgetActionHandlersDeps = {
    getInputManager?: () => InputManager | undefined;
    getWidgetManager: () => WidgetManager | undefined;
    getCs2Vm: () => Cs2Vm | undefined;
    getVarManager: () => VarManager | undefined;
    getInventory: () => Inventory | undefined;
    clearSelectedSpell: () => void;
    setSelectedSpell: (spell: SelectedSpellInfo | null, sourceWidget?: any) => void;
    normalizeSelectedSpellState: () => void;
    resolveSpellSelectionFromWidget: (
        widget: any,
        widgetUid: number,
        childId: number,
        itemId: number,
    ) => SpellSelectionState;
    getWidgetTargetMask: (widget: any) => number;
};

/** Spell/item targeting, inventory ops. Returns true when fully handled. */
export function handleWidgetActionTargeting(
    deps: WidgetActionHandlersDeps,
    event: WidgetActionEvent,
    groupId: number,
    childId: number,
): boolean {
    if (!event.widget) return false;

    if (ClientState.isSpellSelected) {
        const timeSinceTargeting = Date.now() - ClientState.spellTargetEnteredFrame;
        if (timeSinceTargeting < 50) {
            console.log(
                `[OsrsClient] Ignoring spell-on-item in same click as targeting entry (${timeSinceTargeting}ms)`,
            );
            return true;
        }

        const targetItemId = event.itemId ?? event.widget.itemId ?? -1;
        const targetSlot = event.slot ?? event.widget.childIndex ?? childId;
        const isInventoryItem = targetItemId >= 0 || groupId === INVENTORY_GROUP;

        if (ClientState.isItemSelected === 1 && isInventoryItem) {
            const isSameItem =
                targetSlot === ClientState.selectedItemSlot &&
                targetItemId === ClientState.selectedItemId;
            if (isSameItem) {
                console.log(
                    `[OsrsClient] Item clicked on itself - cancelling selection (slot=${targetSlot}, itemId=${targetItemId})`,
                );
                deps.clearSelectedSpell();
                ClientState.isItemSelected = 0;
                ClientState.selectedItemWidget = 0;
                ClientState.selectedItemSlot = 0;
                ClientState.selectedItemId = -1;
                return true;
            }
        }

        if (!isInventoryItem) {
            const widgetManager = deps.getWidgetManager();
            const targetFlags =
                widgetManager?.getWidgetFlags?.(event.widget) ??
                event.widget?.flags ??
                0;
            const targetHasWidgetUseTarget = isWidgetUseTarget(targetFlags);
            const spellCanTargetWidgets = (ClientState.selectedSpellTargetMask & 0x20) !== 0;

            if (spellCanTargetWidgets && !targetHasWidgetUseTarget) {
                console.log(
                    `[OsrsClient] Widget targeting rejected: target widget lacks WIDGET_USE_TARGET flag (targetFlags=0x${targetFlags.toString(
                        16,
                    )}, spellTargetMask=0x${ClientState.selectedSpellTargetMask.toString(16)})`,
                );
                deps.clearSelectedSpell();
                return true;
            }
        }

        if (isInventoryItem) {
            if (ClientState.isItemSelected === 1) {
                console.log(
                    `[OsrsClient] Item-on-item: "${ClientState.selectedSpellName}" (slot=${ClientState.selectedItemSlot}, itemId=${ClientState.selectedItemId}) -> item=${targetItemId}, slot=${targetSlot}`,
                );

                sendInventoryUseOn({
                    slot: ClientState.selectedItemSlot,
                    itemId: ClientState.selectedItemId,
                    target: {
                        kind: "inv",
                        slot: targetSlot,
                        itemId: targetItemId,
                    },
                });

                deps.clearSelectedSpell();
                ClientState.clearItemSelection();
                return true;
            }

            deps.normalizeSelectedSpellState();
            const selection = buildSelectedSpellPayload(
                ClientState.selectedSpellWidget,
                ClientState.selectedSpellChildIndex,
                ClientState.selectedSpellItemId,
            );
            if (!selection) {
                deps.clearSelectedSpell();
                return true;
            }

            console.log(
                `[OsrsClient] Spell-on-item: spell="${ClientState.selectedSpellName}" (group=${selection.spellbookGroupId}, child=${selection.widgetChildId}) -> item=${targetItemId}, slot=${targetSlot}`,
            );

            sendSpellCast(selectedSpellComponent(selection), { kind: "item", slot: Math.max(0, targetSlot | 0), id: targetItemId | 0 });

            deps.clearSelectedSpell();
            return true;
        }
    }

    const optionLower = (event.option || "").toLowerCase();
    const targetItemId = event.itemId ?? event.widget.itemId ?? -1;
    const isInventoryItem = targetItemId >= 0 || groupId === INVENTORY_GROUP;

    if (isInventoryItem && optionLower === "use") {
        // Dismissing a menu exposes the inventory cancel target under its row.
        // Consume this selection click so its release cannot clear the item.
        const input = deps.getInputManager?.();
        if (input) input.spellSelectionClickConsumed = true;
        const targetSlot = event.slot ?? event.widget.childIndex ?? childId;
        const containerUid = event.widget.parentUid ?? event.widget.uid;

        ClientState.isItemSelected = 1;
        ClientState.selectedItemWidget = containerUid;
        ClientState.selectedItemSlot = targetSlot;
        ClientState.selectedItemId = targetItemId;

        ClientState.isSpellSelected = true;
        ClientState.selectedSpellWidget = containerUid;
        ClientState.selectedSpellChildIndex = targetSlot;
        ClientState.selectedSpellItemId = targetItemId;
        ClientState.selectedSpellActionName = "Use";
        ClientState.selectedSpellName = event.target || event.widget.name || "";
        ClientState.spellTargetEnteredFrame = Date.now();
        ClientState.selectedSpellTargetMask = 0x3f;

        console.log(
            `[OsrsClient] Entered item targeting mode: containerUid=${containerUid}, slot=${targetSlot}, itemId=${targetItemId}, name="${
                ClientState.selectedSpellName
            }", targetMask=0x${ClientState.selectedSpellTargetMask.toString(16)}`,
        );

        return true;
    }

    // Native inventory widget op numbers include UI operations such as Use and
    // do not match the item's inventoryActions indices. Preserve the displayed
    // verb instead of maintaining an incomplete list of gameplay actions.
    // Other item-bearing interfaces have their own operation meanings.
    if (groupId === INVENTORY_GROUP && targetItemId >= 0 && optionLower &&
        optionLower !== "examine" && optionLower !== "cancel") {
        const targetSlot = event.slot ?? event.widget.childIndex ?? childId;
        console.log(
            `[OsrsClient] Inventory action: ${event.option} on slot=${targetSlot}, itemId=${targetItemId}`,
        );
        sendInventoryUse(targetSlot, targetItemId, event.option);
        return true;
    }

    let targetVerb = event.widget.targetVerb || event.widget.spellActionName;
    const isSpellbookWidget = groupId === SPELLBOOK_GROUP && childId > 0;
    const targetMask = deps.getWidgetTargetMask(event.widget);
    const needsTarget = targetMask > 0;

    if (
        isSpellbookWidget &&
        !needsTarget &&
        targetVerb &&
        (event.widget.name || event.widget.opBase || event.widget.spriteId >= 0)
    ) {
        sendWidgetAction({
            widgetId: ((groupId & 0xffff) << 16) | (childId & 0xffff),
            groupId: groupId | 0,
            childId: childId | 0,
            option: "Cast",
            target: event.target || event.widget.name || event.widget.opBase || "",
            opId: 1,
        });
        return true;
    }

    if (!targetVerb && isSpellbookWidget && needsTarget) {
        targetVerb = "null";
    }

    if (
        targetVerb &&
        typeof targetVerb === "string" &&
        targetVerb.length > 0 &&
        needsTarget
    ) {
        // Menu selection can run onTargetEnter and replace the spellbook with
        // inventory before this click is released. Do not let that release
        // activate the replacement inventory's cancel-selection background.
        const input = deps.getInputManager?.();
        if (input) input.spellSelectionClickConsumed = true;
        const spellSelection = deps.resolveSpellSelectionFromWidget(
            event.widget,
            event.widget.uid,
            childId,
            event.itemId ?? -1,
        );

        if (
            ClientState.isSpellSelected &&
            ClientState.selectedSpellWidget === spellSelection.widgetId
        ) {
            console.log(
                `[OsrsClient] Spell widget re-clicked while active, clearing selection: widget=${spellSelection.widgetId}`,
            );
            deps.clearSelectedSpell();
            return true;
        }

        ClientState.clearItemSelection();
        try {
            deps.getInventory()?.setSelectedSlot?.(null);
        } catch {}
        ClientState.isSpellSelected = true;
        ClientState.selectedSpellWidget = spellSelection.widgetId;
        ClientState.selectedSpellChildIndex = spellSelection.childIndex;
        ClientState.selectedSpellItemId = spellSelection.itemId;
        ClientState.selectedSpellActionName = targetVerb;
        ClientState.selectedSpellName =
            event.widget.opBase ||
            event.widget.dataText ||
            event.widget.name ||
            event.target ||
            "";
        ClientState.spellTargetEnteredFrame = Date.now();
        ClientState.selectedSpellTargetMask = targetMask;

        console.log(
            `[OsrsClient] Entered spell targeting mode: widget=${
                spellSelection.widgetId
            }, verb="${targetVerb}", name="${
                ClientState.selectedSpellName
            }", group=${(spellSelection.widgetId >>> 16) & 0xffff}, child=${
                spellSelection.childIndex
            }, targetMask=0x${ClientState.selectedSpellTargetMask.toString(16)}`,
        );

        deps.setSelectedSpell(
            {
                spellId: spellSelection.childIndex,
                spellName: ClientState.selectedSpellName,
                spellLevel: 1,
            },
            event.widget,
        );

        return true;
    }

    return false;
}

/** Pause/continue button widgets. Returns true when fully handled. */
export function handleWidgetActionPauseButton(
    deps: WidgetActionHandlersDeps,
    event: WidgetActionEvent,
): boolean {
    if (!event.widget) return false;
    // A widget can expose Continue alongside ordinary operations. Its pause bit
    // must not capture a chosen op (for example a bank withdrawal).
    const operation = event.opIndex ?? inferWidgetOpId(event.widget, event.option);
    if (operation !== undefined && operation > 0) return false;


    const buttonText = String(event.widget.buttonText || "")
        .replace(/<[^>]+>/g, "")
        .toLowerCase();
    const isContinueButtonText = buttonText === "continue";
    const widgetText = String(event.widget.text || "")
        .replace(/<[^>]+>/g, "")
        .toLowerCase();
    const hasClickToContinue =
        widgetText.includes("click") && widgetText.includes("continue");

    const widgetManager = deps.getWidgetManager();
    const isPauseButtonWidget = isContinueButtonText || hasClickToContinue ||
        ((widgetManager?.getWidgetFlags(event.widget) ?? event.widget.flags ?? 0) & 1) !== 0;

    if (!isPauseButtonWidget) return false;
    if (widgetManager?.canSendResumePauseButton(event.widget) ?? true) {
        const widgetUid =
            (typeof (event.widget as any).id === "number"
                ? (event.widget as any).id
                : (event.widget.uid ?? 0)) | 0;
        const childIndex =
            (typeof event.widget.childIndex === "number" &&
            (event.widget.childIndex | 0) >= 0
                ? event.widget.childIndex | 0
                : typeof event.widget.fileId === "number" && event.widget.fileId >= 0
                  ? event.widget.fileId | 0
                  : widgetUid & 0xffff) | 0;
        pushIntent({
            kind: "resume",
            prompt: 0,
            value: { kind: "pause", value: { widget: widgetUid, child: childIndex } },
        });
        if (widgetManager) {
            widgetManager.meslayerContinueWidget = event.widget;
            widgetManager.invalidateWidgetRender(event.widget);
        }
        console.log(
            `[OsrsClient] Pause button clicked: widget=${widgetUid}, childIndex=${childIndex}, buttonText=${isContinueButtonText}, textMatch=${hasClickToContinue}`,
        );
    }
    return true;
}
