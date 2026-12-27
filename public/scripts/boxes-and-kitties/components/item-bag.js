import { append, button, clear, h, icon } from '../ui.js';
import { effectLines } from '../shared/labels.js';
import { VERB_LABELS, itemEffect, kindIcon, usesLabel } from '../shared/item-labels.js';
import { item as postItem, trade as postTrade, requestId } from '../api-play.js';

const GEAR_SLOTS = 8;
const SETTLED = new Set(['awaiting-choice', 'awaiting-advance']);
const CUES = Object.freeze({ applied: 'item-use', matched: 'item-combine' });
const PROMPTS = Object.freeze({ combine: 'Pick the second item', show: 'Show it to', give: 'Give it to', use: 'On what?' });
const DEAL_CUES = Object.freeze({ sell: 'item-use', ask: 'item-combine', take: 'item-combine', drop: 'item-use', leave: 'item-use' });
const BATTLE_DEALS = new Set(['drop', 'take', 'leave']);

export const isSettled = state => SETTLED.has(state?.phase) && !state?.pending;
const coinsLabel = n => (n === 1 ? '1 coin' : `${n} coins`);

function dealText(action, name, price, giver) {
    if (action === 'sell') return `Sold ${name} for ${coinsLabel(price ?? 0)}.`;
    if (action === 'drop') return `Dropped ${name}.`;
    if (action === 'leave') return `Left ${name} behind.`;
    if (action === 'take') return `Packed ${name}.`;
    if (action === 'ask') return giver ? `${giver} gave you ${name}.` : `You were given ${name}.`;
    return 'Done.';
}

export function createItemBag({ api, getView, onRefetch, cue = () => {}, say = () => {} } = {}) {
    const node = h('div', { class: 'bk-bag', role: 'group', 'aria-label': 'Items' });
    let view = null;
    let selected = null;
    let mode = null;
    let queued = null;
    let busy = false;
    let notice = '';
    let tone = '';
    let focusKey = null;
    let destroyed = false;
    let aim = null;
    let dropArmed = null;
    let shopSheet = null;
    let shopLoading = null;

    node.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !(mode || aim || dropArmed)) return;
        event.preventDefault();
        event.stopPropagation();
        mode = aim = dropArmed = null;
        focusKey = selected;
        render();
    });

    const adventure = () => view?.state?.adventure || null;
    const trade = () => view?.state?.trade || null;
    const canDeal = action => isSettled(view?.state) && (view?.state?.mode !== 'battle' || BATTLE_DEALS.has(action));
    const carried = () => [
        ...(view?.state?.sheet?.inventory || []).map(entry => ({ ...entry, pocket: false })),
        ...(adventure()?.pockets || []).map(entry => ({ ...entry, pocket: true })),
    ].filter(entry => entry?.key);
    const find = key => carried().find(entry => entry.key === key) || null;
    const info = key => (adventure()?.items || []).find(entry => entry.key === key) || { kind: 'plain', verbs: [] };
    const verb = (key, id) => info(key).verbs.find(entry => entry.id === id) || { id, enabled: false, reason: null };
    const targets = () => adventure()?.targets || { npcs: [], objects: [] };
    const names = () => {
        const out = {};
        for (const entry of carried()) out[entry.key] = entry.name;
        for (const npc of targets().npcs || []) out[npc.id] = npc.name;
        return out;
    };

    function actionText(action) {
        const name = find(action.itemKey)?.name || 'an item';
        if (action.verb === 'combine') return `Combine ${name} with ${find(action.withKey)?.name || 'something'}`;
        if (action.verb === 'show' || action.verb === 'give') {
            const npc = (targets().npcs || []).find(entry => entry.id === action.npc);
            return `${VERB_LABELS[action.verb]} ${name} to ${npc?.name || 'them'}`;
        }
        if (action.verb === 'use-on') {
            const object = (targets().objects || []).find(entry => entry.id === action.object);
            return `Use ${name} on ${object?.name || 'it'}`;
        }
        return `Use ${name}`;
    }

    function act(action) {
        mode = null;
        focusKey = action.itemKey;
        if (!isSettled(view?.state)) {
            queued = action;
            notice = '';
            render();
            return;
        }
        void send(action);
    }

    async function send(action, after) {
        if (busy || destroyed) return after?.();
        busy = true;
        render();
        const names_ = names();
        const thing = find(action.itemKey);
        let out = null;
        try {
            out = await postItem(api, view.id, { seq: view.state.seq, requestId: requestId(), ...action });
            const result = out?.result || {};
            const lines = effectLines(result.effects, names_);
            tone = result.lead ? 'lead' : CUES[result.result] ? 'done' : 'refused';
            // A lead step: the server's own line for what changed, then what it gave.
            if (result.lead) notice = [result.line, lines.join('. ')].filter(Boolean).join(' ');
            else if (result.result === 'matched' && result.made) notice = `Made ${result.made}`;
            else if (result.result === 'applied') notice = [...lines, lines.length > 1 ? '' : result.line || itemEffect(thing, info(action.itemKey).kind)].filter(Boolean).join('. ');
            else notice = result.line || lines.join('. ') || 'Nothing happens.';
            cue(CUES[result.result] || 'item-refuse');
            if (result.result === 'applied' || result.result === 'matched') selected = null;
        } catch (error) {
            notice = error?.message || 'That did not work. Try again.';
            tone = 'refused';
            cue('item-refuse');
        } finally {
            busy = false;
        }
        say(notice);
        if (!destroyed) render();
        after?.(out);
        await onRefetch?.();
    }

    // Trading moves: selling, dropping, asking someone here for something,
    // and deciding about whatever is waiting for room in the bag.
    async function deal(action, label) {
        if (busy || destroyed || !canDeal(action.action)) return;
        busy = true;
        render();
        const giver = action.npc ? (trade()?.people || []).find(entry => entry.id === action.npc)?.name : '';
        try {
            const out = await postTrade(api, view.id, { seq: view.state.seq, requestId: requestId(), ...action });
            const result = out?.result || {};
            if (out?.state) view = { ...view, state: out.state };
            notice = dealText(action.action, result.name || label, result.price, giver);
            tone = 'done';
            cue(DEAL_CUES[action.action] || 'item-use');
            if (action.action === 'drop' || action.action === 'sell') selected = null;
        } catch (error) {
            notice = error?.message || 'That did not go through. Try again.';
            tone = 'refused';
            cue('item-refuse');
            if (error?.body?.state) view = { ...view, state: error.body.state };
        } finally {
            busy = false;
            dropArmed = null;
        }
        say(notice);
        if (!destroyed) render();
        shopSheet?.update(view);
        await onRefetch?.();
    }

    function visit(shopId) {
        if (shopSheet?.open || destroyed) return shopLoading;
        shopLoading ??= import('./shop.js').then(mod => {
            shopLoading = null;
            if (destroyed) return;
            shopSheet = mod.openShop({
                host: node.closest('#bk-root') || document.getElementById('bk-root') || document.body,
                api,
                getView: () => getView?.() || view,
                shopId,
                onRefetch,
                cue,
                say,
                onClose: () => {
                    shopSheet = null;
                    // Back to the visible Visit button, whether it was on the table or in the bag.
                    const root = document.getElementById('bk-root') || node;
                    const openers = [...root.querySelectorAll(`[data-bk-shop="${CSS.escape(shopId)}"]`)];
                    openers.find(opener => opener.getClientRects().length)?.focus();
                },
            });
        }).catch(() => { shopLoading = null; });
        return shopLoading;
    }

    function pick(key) {
        if (busy) return;
        if (aim) {
            const { npc, start } = aim;
            aim = null;
            void send({ verb: 'show', itemKey: key, npc }, start(find(key)?.name || ''));
            return;
        }
        if (mode === 'combine' && selected && key !== selected) {
            act({ verb: 'combine', itemKey: selected, withKey: key });
            return;
        }
        selected = selected === key ? null : key;
        mode = dropArmed = null;
        focusKey = key;
        render();
    }

    function slot(entry) {
        const kind = info(entry.key).kind;
        const uses = usesLabel(entry.uses);
        return h('button', {
            type: 'button',
            class: 'bk-bag-slot',
            dataset: { bkKey: entry.key, bkKind: kind },
            'aria-pressed': String(selected === entry.key),
            'aria-label': [entry.name, uses, entry.damaged ? 'damaged' : ''].filter(Boolean).join(', '),
            disabled: busy,
            onclick: () => pick(entry.key),
        }, [
            icon(kindIcon(kind), 'bk-bag-icon'),
            h('span', { class: 'bk-bag-name', text: entry.name }),
            uses ? h('span', { class: 'bk-bag-uses', 'aria-hidden': 'true', text: uses }) : null,
            entry.damaged ? h('span', { class: 'bk-bag-damaged', 'aria-hidden': 'true' }, [icon('fa-xmark')]) : null,
        ]);
    }

    function useAction(key) {
        const objects = targets().objects || [];
        if (verb(key, 'use-on').enabled && objects.length) {
            mode = 'use';
            render();
            return;
        }
        act({ verb: 'use', itemKey: key });
    }

    function choices(key) {
        if (mode === 'combine') return [];
        if (mode === 'use') {
            return [
                ...(targets().objects || []).map(object => button(object.name, { className: 'bk-bag-chip', onclick: () => act({ verb: 'use-on', itemKey: key, object: object.id }) })),
                verb(key, 'use').enabled ? button('On myself', { className: 'bk-bag-chip', onclick: () => act({ verb: 'use', itemKey: key }) }) : null,
            ];
        }
        return (targets().npcs || []).filter(npc => mode === 'show' || !npc.showOnly).map(npc => button(npc.name, { className: 'bk-bag-chip', onclick: () => act({ verb: mode, itemKey: key, npc: npc.id }) }));
    }

    function detail(entry) {
        const key = entry.key;
        const kind = info(key).kind;
        const useOn = verb(key, 'use-on');
        const ready = {
            use: verb(key, 'use').enabled || (useOn.enabled && (targets().objects || []).length > 0),
            combine: verb(key, 'combine').enabled,
            show: verb(key, 'show').enabled,
            give: verb(key, 'give').enabled,
        };
        const run = {
            use: () => useAction(key),
            combine: () => { mode = 'combine'; render(); },
            show: () => { mode = 'show'; render(); },
            give: () => { mode = 'give'; render(); },
        };
        const reasons = [...new Set(Object.keys(VERB_LABELS)
            .filter(id => !ready[id])
            .map(id => {
                const reason = verb(key, id).reason || (id === 'use' ? useOn.reason : null);
                return reason ? `${VERB_LABELS[id]}: ${reason}` : '';
            })
            .filter(Boolean))];
        return h('div', { class: 'bk-bag-detail', dataset: { bkKind: kind } }, [
            h('strong', { class: 'bk-bag-detail-name', text: entry.name }),
            h('p', { class: 'bk-bag-effect', text: itemEffect(entry, kind) }),
            h('div', { class: 'bk-bag-verbs' }, Object.entries(VERB_LABELS).map(([id, label]) => button(label, {
                className: 'bk-bag-verb',
                dataset: { bkVerb: id },
                'aria-pressed': String(mode === id),
                disabled: busy || !ready[id],
                onclick: run[id],
            }))),
            mode ? h('div', { class: 'bk-bag-ask', role: 'group', 'aria-label': PROMPTS[mode] }, [
                h('span', { class: 'bk-bag-prompt', text: PROMPTS[mode] }),
                ...choices(key),
                button('Cancel', { className: 'bk-bag-chip', iconName: 'fa-xmark', onclick: () => { mode = null; focusKey = key; render(); } }),
            ]) : null,
            entry.pocket ? null : dealRow(entry),
            reasons.length ? h('ul', { class: 'bk-bag-reasons' }, reasons.map(text => h('li', { text }))) : null,
        ]);
    }

    function dealRow(entry) {
        const tr = trade();
        if (!tr) return null;
        const key = entry.key;
        const value = tr.values?.[key];
        const shop = (tr.shops || []).find(item => item.open);
        const armed = dropArmed === key;
        const arm = next => () => { dropArmed = next; render(); node.querySelector('[data-bk-deal="drop"]')?.focus(); };
        const off = busy || !canDeal('drop');
        // Dropping asks once more: the row turns into Keep and Drop it, so a stray tap never loses an item.
        return h('div', armed ? { class: 'bk-bag-deals', role: 'group', 'aria-label': `Drop ${entry.name} for good?` } : { class: 'bk-bag-deals' }, armed ? [
            button('Keep', { className: 'bk-bag-deal', iconName: 'fa-hand-fist', dataset: { bkDeal: 'keep' }, onclick: arm(null) }),
            button('Drop it', { className: 'bk-bag-deal bk-bag-deal-armed', iconName: 'fa-trash-can', dataset: { bkDeal: 'drop' }, disabled: off, onclick: () => deal({ action: 'drop', itemKey: key }, entry.name) }),
        ] : [
            button('Drop', { className: 'bk-bag-deal', iconName: 'fa-hand', dataset: { bkDeal: 'drop' }, disabled: off, onclick: arm(key) }),
            shop && Number.isInteger(value) ? button(`Sell for ${value}`, {
                className: 'bk-bag-deal', iconName: 'fa-circle-dot', dataset: { bkDeal: 'sell' }, 'aria-label': `Sell for ${coinsLabel(value)}`,
                disabled: busy || !canDeal('sell'), onclick: () => deal({ action: 'sell', shop: shop.id, itemKey: key }, entry.name),
            }) : null,
        ]);
    }

    function purse(tr) {
        const shops = (tr.shops || []).filter(entry => entry.open);
        const people = (tr.people || []).filter(entry => entry.canAsk);
        const fight = view?.state?.mode === 'battle';
        return [
            h('div', { class: 'bk-bag-purse' }, [
                h('span', { class: 'bk-bag-coins' }, [icon('fa-circle-dot'), h('strong', { text: coinsLabel(tr.coins) })]),
                h('span', { class: 'bk-bag-room bk-quiet', dataset: { bkFull: String(Boolean(tr.full)) }, text: `Bag ${tr.slots.used} of ${tr.slots.max}` }),
            ]),
            tr.held?.length ? heldPanel(tr) : null,
            shops.length && !fight ? h('div', { class: 'bk-bag-shops' }, shops.map(shop => button(`Visit ${shop.name}`, {
                variant: 'primary',
                iconName: 'fa-tags',
                className: 'bk-bag-shop',
                dataset: { bkShop: shop.id },
                disabled: busy,
                onclick: () => visit(shop.id),
            }))) : null,
            !shops.length && !fight ? h('p', { class: 'bk-bag-noshop bk-quiet', text: 'No shop here. Every act has one somewhere along the way.' }) : null,
            people.length && !fight ? h('div', { class: 'bk-bag-ask bk-bag-people', role: 'group', 'aria-label': 'Ask a friend for something' }, [
                h('span', { class: 'bk-bag-prompt', text: 'Ask a friend for something' }),
                ...people.map(person => button(person.name, {
                    className: 'bk-bag-chip',
                    iconName: 'fa-heart',
                    dataset: { bkAsk: person.id },
                    disabled: busy || !canDeal('ask'),
                    onclick: () => deal({ action: 'ask', npc: person.id }, ''),
                })),
            ]) : null,
        ];
    }

    function heldPanel(tr) {
        const titleId = 'bk-bag-full-title';
        return h('section', { class: 'bk-bag-full', 'aria-labelledby': titleId }, [
            h('p', { class: 'bk-bag-full-title', id: titleId }, [icon('fa-triangle-exclamation'), h('strong', { text: 'Your bag is full' })]),
            h('p', { class: 'bk-bag-full-text', text: 'Make room for what you found: use, drop, give or sell something, or leave it here. The story waits until you decide.' }),
            h('ul', { class: 'bk-bag-held' }, tr.held.map(item => h('li', { class: 'bk-bag-held-item', dataset: { bkKind: item.kind } }, [
                icon(kindIcon(item.kind), 'bk-bag-icon'),
                h('span', { class: 'bk-bag-held-text' }, [
                    h('strong', { text: item.name }),
                    h('span', { class: 'bk-quiet', text: itemEffect(item, item.kind) }),
                ]),
                button('Leave it here', {
                    className: 'bk-bag-chip',
                    dataset: { bkLeave: item.key },
                    disabled: busy || !canDeal('leave'),
                    onclick: () => deal({ action: 'leave', itemKey: item.key }, item.name),
                }),
            ]))),
        ]);
    }

    function render() {
        if (destroyed) return;
        const active = document.activeElement;
        const hadFocus = active instanceof Node && node.contains(active);
        clear(node);
        const adv = adventure();
        if (!adv) return;
        const items = carried();
        if (selected && !items.some(entry => entry.key === selected)) { selected = null; mode = null; }
        const gear = items.filter(entry => !entry.pocket);
        const pockets = items.filter(entry => entry.pocket);
        const quick = adv.quick || { left: 0, max: 0 };
        const settled = isSettled(view.state);
        const slots = [];
        for (let index = 0; index < Math.max(GEAR_SLOTS, gear.length); index += 1) {
            slots.push(gear[index] ? slot(gear[index]) : h('span', { class: 'bk-bag-slot bk-bag-empty', 'aria-hidden': 'true' }));
        }
        const current = selected ? find(selected) : null;
        append(node, [
            aim ? h('div', { class: 'bk-bag-ask', role: 'group', 'aria-label': PROMPTS.show }, [
                h('span', { class: 'bk-bag-prompt' }, [h('span', { text: PROMPTS.show }), ' ', h('b', { 'data-i18n-ignore': 'true', text: aim.name })]),
                button('Cancel', { className: 'bk-bag-chip', iconName: 'fa-xmark', onclick: () => { aim = null; render(); } }),
            ]) : null,
            notice ? h('p', { class: 'bk-bag-notice', role: 'status', dataset: { bkTone: tone }, text: notice }) : null,
            h('p', { class: 'bk-bag-quick bk-quiet', text: `Quick uses left: ${quick.left} of ${quick.max}` }),
            ...(trade() ? purse(trade()) : []),
            settled ? null : h('p', { class: 'bk-bag-wait bk-quiet', text: 'The GM is writing. Pick one action to queue it.' }),
            queued ? h('div', { class: 'bk-bag-queued' }, [
                h('span', { text: `Queued: ${actionText(queued)}` }),
                h('button', { type: 'button', class: 'bk-bag-unqueue', 'aria-label': 'Cancel the queued action', onclick: () => { queued = null; render(); } }, [icon('fa-xmark')]),
            ]) : null,
            h('div', { class: 'bk-bag-grid' }, slots),
            pockets.length ? h('p', { class: 'bk-bag-label', text: 'Pockets' }) : null,
            pockets.length ? h('div', { class: 'bk-bag-grid bk-bag-pockets' }, pockets.map(slot)) : null,
            adv.leftBehind?.length ? h('p', { class: 'bk-bag-left bk-quiet', text: `Left behind: ${adv.leftBehind.join(', ')}` }) : null,
            current ? detail(current) : null,
        ]);
        if (hadFocus || focusKey) {
            const target = focusKey && [...node.querySelectorAll('.bk-bag-slot')].find(entry => entry.dataset?.bkKey === focusKey);
            (mode ? node.querySelector('.bk-bag-ask button') : target)?.focus?.();
        }
        focusKey = null;
    }

    function update(next) {
        view = next || getView?.() || view;
        shopSheet?.update(view);
        if (queued && isSettled(view?.state) && !busy) {
            const action = queued;
            queued = null;
            void send(action);
            return;
        }
        render();
    }

    return {
        node,
        update,
        get queued() { return queued; },
        showTo(npc, start) {
            view = getView?.() || view;
            aim = { npc, start, name: (targets().npcs || []).find(entry => entry.id === npc)?.name || '' };
            selected = mode = null;
            focusKey = carried()[0]?.key || null;
            render();
        },
        visit,
        destroy() { destroyed = true; shopSheet?.close(); clear(node); },
    };
}
