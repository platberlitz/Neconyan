import { append, button, clear, h, icon } from '../ui.js';
import { itemEffect, kindIcon } from '../shared/item-labels.js';
import { trade as postTrade, requestId } from '../api-play.js';

// The shop: a sheet over the table with the keeper, your purse and two
// shelves, one to buy from and one to sell to. Every action waits for the
// table to settle and goes through the trade route once.

const SETTLED = new Set(['awaiting-choice', 'awaiting-advance']);
const MOODS = Object.freeze({ hostile: 'Hostile', wary: 'Wary', neutral: 'Neutral', friendly: 'Friendly', devoted: 'Devoted' });
const SIGNS = Object.freeze({ apothecary: 'fa-flask', provisioner: 'fa-drumstick-bite', curio: 'fa-star', smith: 'fa-toolbox', pedlar: 'fa-box-open', general: 'fa-tags' });

const coinsLabel = n => (n === 1 ? '1 coin' : `${n} coins`);
let sheets = 0;

export function openShop({ host, api, getView, shopId, onRefetch, cue = () => {}, say = () => {}, onClose = () => {} } = {}) {
    let view = getView?.() || null;
    let tab = 'buy';
    let busy = false;
    let notice = '';
    let tone = '';
    let closed = false;

    const titleId = `bk-shop-title-${++sheets}`;
    const body = h('div', { class: 'bk-shop-body' });
    const dialog = h('dialog', { class: 'popup bk-shop-sheet', 'aria-labelledby': titleId }, [body]);

    const trade = () => view?.state?.trade || null;
    const shop = () => (trade()?.shops || []).find(entry => entry.id === shopId) || null;
    const settled = () => SETTLED.has(view?.state?.phase) && !view?.state?.pending && view?.state?.mode !== 'battle';
    const gear = () => (view?.state?.sheet?.inventory || []).filter(entry => entry?.key && Number.isInteger(trade()?.values?.[entry.key]));

    function close() {
        if (closed) return;
        closed = true;
        if (dialog.open) dialog.close();
        dialog.remove();
        onClose();
    }

    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    dialog.addEventListener('click', event => { if (event.target === dialog) close(); });

    async function send(action, label) {
        if (busy || closed || !settled()) return;
        const shelf = { tab, top: body.querySelector('.bk-shop-panel')?.scrollTop, id: action.stockId || action.itemKey };
        busy = true;
        render();
        try {
            const out = await postTrade(api, view.id, { seq: view.state.seq, requestId: requestId(), ...action });
            const result = out?.result || {};
            if (out?.state) view = { ...view, state: out.state };
            notice = action.action === 'buy'
                ? `Bought ${result.name || label} for ${coinsLabel(result.price ?? 0)}.`
                : `Sold ${result.name || label} for ${coinsLabel(result.price ?? 0)}.`;
            tone = 'done';
            cue(action.action === 'buy' ? 'item-combine' : 'item-use');
        } catch (error) {
            notice = error?.message || 'That did not go through. Try again.';
            tone = 'refused';
            cue('item-refuse');
            if (error?.body?.state) view = { ...view, state: error.body.state };
        } finally {
            busy = false;
        }
        say(notice);
        render(shelf.tab === tab ? shelf : undefined);
        await onRefetch?.();
    }

    function price(n) {
        return h('span', { class: 'bk-shop-price', 'aria-hidden': 'true' }, [icon('fa-circle-dot'), h('span', { text: String(n) })]);
    }

    function card({ id, name, kind, consumable, meta, cost, action, label, reason }) {
        return h('li', { class: 'bk-shop-item', dataset: { bkKind: kind } }, [
            h('span', { class: 'bk-shop-icon', 'aria-hidden': 'true' }, [icon(kindIcon(kind))]),
            h('div', { class: 'bk-shop-text' }, [
                h('strong', { class: 'bk-shop-name', text: name }),
                h('span', { class: 'bk-shop-effect', text: itemEffect({ consumable }, kind) }),
                meta ? h('span', { class: 'bk-shop-meta', text: meta }) : null,
            ]),
            h('div', { class: 'bk-shop-deal' }, [
                price(cost),
                button(label, {
                    variant: reason ? 'quiet' : 'primary',
                    className: 'bk-shop-act',
                    dataset: { bkDeal: id },
                    'aria-label': reason ? `${name}: ${reason}` : `${label} ${name} for ${coinsLabel(cost)}`,
                    disabled: busy || Boolean(reason),
                    onclick: action,
                }),
            ]),
        ]);
    }

    function buyShelf(current, wallet) {
        const full = Boolean(trade()?.full);
        const items = current.shelf.map(entry => {
            const reason = !entry.left ? 'Sold out'
                : full ? 'Your bag is full'
                    : wallet < entry.price ? `Short by ${coinsLabel(entry.price - wallet)}` : '';
            const meta = [entry.left ? `${entry.left} left` : 'Sold out', entry.price < entry.base ? 'Friend price' : entry.price > entry.base ? 'Marked up' : ''].filter(Boolean).join(', ');
            return card({
                id: entry.id, name: entry.name, kind: entry.kind, consumable: entry.consumable, meta,
                cost: entry.price, label: reason === 'Sold out' ? 'Sold out' : 'Buy', reason,
                action: () => send({ action: 'buy', shop: current.id, stockId: entry.id }, entry.name),
            });
        });
        return items.length
            ? h('ul', { class: 'bk-shop-list' }, items)
            : h('p', { class: 'bk-shop-empty bk-quiet', text: 'The shelves are bare this act.' });
    }

    function sellShelf(current) {
        const values = trade()?.values || {};
        const items = gear().map(entry => card({
            id: entry.key, name: entry.name, kind: entry.bonus ? 'tool' : (view.state.adventure?.items || []).find(item => item.key === entry.key)?.kind || 'plain',
            consumable: entry.consumable, meta: entry.damaged ? 'Damaged, so it fetches less' : '',
            cost: values[entry.key], label: 'Sell', reason: '',
            action: () => send({ action: 'sell', shop: current.id, itemKey: entry.key }, entry.name),
        }));
        return items.length
            ? h('ul', { class: 'bk-shop-list' }, items)
            : h('p', { class: 'bk-shop-empty bk-quiet', text: 'You have nothing this shop will buy. Key items stay with you.' });
    }

    function tabButton(id, label) {
        return h('button', {
            type: 'button',
            role: 'tab',
            class: 'bk-shop-tab',
            id: `${titleId}-${id}`,
            'aria-selected': String(tab === id),
            'aria-controls': `${titleId}-panel`,
            tabindex: tab === id ? '0' : '-1',
            onclick: () => { tab = id; notice = ''; render(); body.querySelector(`#${titleId}-${id}`)?.focus(); },
        }, [h('span', { text: label })]);
    }

    function render(shelf) {
        if (closed) return;
        const active = document.activeElement;
        const hadFocus = active instanceof Node && dialog.contains(active);
        const focusTab = active?.getAttribute?.('role') === 'tab';
        const was = body.querySelector('.bk-shop-panel');
        // The busy redraw can clamp the scroll and move focus off the deal.
        const keep = shelf?.top ?? (was?.dataset.bkTab === tab ? was.scrollTop : 0);
        const focusId = shelf?.id ?? active?.dataset?.bkDeal;
        const acts = () => [...body.querySelectorAll('.bk-shop-act')];
        const used = acts().findIndex(node => node.dataset.bkDeal === focusId);
        clear(body);
        const current = shop();
        const purse = trade();
        if (!current || !purse) {
            append(body, [
                h('p', { class: 'bk-shop-empty', text: 'This shop is gone.' }),
                button('Close', { variant: 'menu', className: 'bk-shop-done', onclick: close }),
            ]);
            return;
        }
        const keeper = current.keeper;
        const held = purse.held || [];
        append(body, [
            h('div', { class: 'bk-shop-awning', 'aria-hidden': 'true' }),
            h('header', { class: 'bk-shop-head' }, [
                h('span', { class: 'bk-shop-sign', 'aria-hidden': 'true' }, [icon(SIGNS[current.kind] || SIGNS.general)]),
                h('div', { class: 'bk-shop-title' }, [
                    h('h2', { class: 'bk-heading', id: titleId, 'data-i18n-ignore': 'true', text: current.name }),
                    h('p', { class: 'bk-shop-sub' }, [
                        h('span', { text: current.label }),
                        keeper ? h('span', { class: 'bk-shop-keeper' }, [h('span', { text: 'Kept by' }), ' ', h('b', { 'data-i18n-ignore': 'true', text: keeper.name })]) : null,
                        keeper ? h('span', { class: 'bk-shop-mood', dataset: { bkMood: keeper.mood }, text: MOODS[keeper.mood] || keeper.mood }) : null,
                    ]),
                ]),
                button('', { variant: 'menu', iconName: 'fa-xmark', className: 'bk-icon-btn bk-shop-close', 'aria-label': 'Close the shop', onclick: close }),
            ]),
            h('div', { class: 'bk-shop-purse' }, [
                h('span', { class: 'bk-shop-coins' }, [icon('fa-circle-dot'), h('strong', { text: coinsLabel(purse.coins) })]),
                h('span', { class: 'bk-shop-room', dataset: { bkFull: String(Boolean(purse.full)) }, text: `Bag ${purse.slots.used} of ${purse.slots.max}` }),
            ]),
            current.open ? h('div', { class: 'bk-shop-tabs', role: 'tablist', 'aria-label': 'Shop' }, [tabButton('buy', 'Buy'), tabButton('sell', 'Sell')]) : null,
            notice ? h('p', { class: 'bk-shop-notice', role: 'status', dataset: { bkTone: tone }, text: notice }) : null,
            !current.open ? h('p', { class: 'bk-shop-notice', role: 'status', dataset: { bkTone: 'refused' }, text: current.reason || 'This shop is closed.' })
                : !settled() ? h('p', { class: 'bk-shop-wait bk-quiet', text: view?.state?.mode === 'battle' ? 'Shops wait until the fight is over.' : 'The GM is writing. Trade when the table settles.' })
                    : held.length && tab === 'sell' ? h('p', { class: 'bk-shop-wait bk-quiet', text: `Selling makes room for ${held[0].name}.` }) : null,
            current.open ? h('div', { class: 'bk-shop-panel', role: 'tabpanel', id: `${titleId}-panel`, 'aria-labelledby': `${titleId}-${tab}`, dataset: { bkTab: tab } }, [
                tab === 'buy' ? buyShelf(current, purse.coins) : sellShelf(current),
                keeper ? h('p', { class: 'bk-shop-foot bk-quiet', text: 'Prices follow how the keeper feels about you. Selling pays half the shelf price.' }) : null,
            ]) : null,
        ]);
        const panel = body.querySelector('.bk-shop-panel');
        if (panel && keep) panel.scrollTop = keep;
        const tabs = [...body.querySelectorAll('.bk-shop-tab')];
        for (const node of tabs) {
            node.addEventListener('keydown', event => {
                if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
                event.preventDefault();
                tab = tab === 'buy' ? 'sell' : 'buy';
                render();
                body.querySelector(`#${titleId}-${tab}`)?.focus();
            });
        }
        if (focusTab && !shelf) body.querySelector(`#${titleId}-${tab}`)?.focus();
        else if (hadFocus || focusId) {
            const near = focusId && acts().map((node, i) => [Math.abs(i - used), node]).filter(([, node]) => !node.disabled).sort((a, b) => a[0] - b[0])[0]?.[1];
            const target = near || body.querySelector('.bk-shop-close');
            target?.focus({ preventScroll: true });
            near?.scrollIntoView({ block: 'nearest' });
        }
    }

    render();
    (host || document.body).append(dialog);
    dialog.showModal();
    (body.querySelector('.bk-shop-tab[aria-selected="true"]') || body.querySelector('.bk-shop-close'))?.focus();

    return {
        update(next) {
            view = next || getView?.() || view;
            if (!busy) render();
        },
        close,
        get open() { return !closed; },
    };
}
