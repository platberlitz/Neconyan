import { applyTradeAct, emptyTrade, packHeld, stowItem } from '../rules/trade.js';

// Reducer handlers for trading. Both are no-ops on a campaign that never
// turned trading on, and trade.enabled never runs twice. Trading leans on the
// adventure rules for pockets and left-behind things, so it needs them on.

export const TRADE_HANDLERS = {
    'trade.enabled'(state, data) {
        if (state.trade || !state.adventure) return state;
        state.trade = emptyTrade(data);
        for (const item of Array.isArray(data.items) ? data.items : []) {
            if (item?.key) stowItem(state, item);
        }
        packHeld(state);
        return state;
    },
    'trade.acted'(state, data) {
        applyTradeAct(state, data);
        return state;
    },
};
