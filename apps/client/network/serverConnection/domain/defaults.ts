import type { TradePartyViewState, TradeWindowState } from "../types";

export function createDefaultTradeState(): TradeWindowState {
    return {
        open: false,
        stage: "offer",
        self: undefined,
        other: undefined,
        infoMessage: undefined,
        requestFrom: undefined,
        sessionId: undefined,
    };
}

export function cloneTradeState(tradeState: TradeWindowState): TradeWindowState {
    const cloneParty = (party?: TradePartyViewState): TradePartyViewState | undefined => {
        if (!party) return undefined;
        return {
            playerId: party.playerId,
            name: party.name,
            accepted: party.accepted,
            confirmAccepted: party.confirmAccepted,
            offers: party.offers.map((offer) => ({ ...offer })),
        };
    };
    return {
        open: !!tradeState.open,
        sessionId: tradeState.sessionId,
        stage: tradeState.stage,
        self: cloneParty(tradeState.self),
        other: cloneParty(tradeState.other),
        infoMessage: tradeState.infoMessage,
        requestFrom: tradeState.requestFrom ? { ...tradeState.requestFrom } : undefined,
    };
}
