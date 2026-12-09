import { CHAT_INPUT_VARC, SCRIPT_COUNT_DIALOG } from "../../../common/gamemode/ClientIds";
import type { Cs2Vm } from "../../../rs/cs2/Cs2Vm";
import type { VarManager } from "../../../rs/config/vartype/VarManager";

/** Cancel locally deferred quantity actions without submitting them. */
export type QuantityInputCancellation = {
    vm: Pick<Cs2Vm, "inputDialogType" | "inputDialogWidgetId" | "inputDialogString">;
    vars: Pick<VarManager, "setVarcString">;
    hasPendingAction: boolean;
    clearPendingActions: () => void;
};

export function cancelPendingQuantityInput(deps: QuantityInputCancellation): boolean {
    if (deps.vm.inputDialogType === 0 && !deps.hasPendingAction) return false;
    deps.clearPendingActions();
    deps.vm.inputDialogType = 0;
    deps.vm.inputDialogWidgetId = -1;
    deps.vm.inputDialogString = "";
    deps.vars.setVarcString(CHAT_INPUT_VARC, "");
    return true;
}

/** The count dialog script is a new server-owned count prompt, never a deferred bank/trade action. */
export function prepareServerQuantityInput(scriptId: number, deps: QuantityInputCancellation): void {
    if (scriptId === SCRIPT_COUNT_DIALOG) cancelPendingQuantityInput(deps);
}
