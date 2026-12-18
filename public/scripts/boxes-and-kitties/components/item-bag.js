import { append, button, clear, h, icon } from '../ui.js';
import { effectLines } from '../shared/labels.js';
import { VERB_LABELS, itemEffect, kindIcon, usesLabel } from '../shared/item-labels.js';
import { item as postItem, requestId } from '../api-play.js';

const GEAR_SLOTS = 8;
const SETTLED = new Set(['awaiting-choice', 'awaiting-advance']);
const CUES = Object.freeze({ applied: 'item-use', matched: 'item-combine' });
const PROMPTS = Object.freeze({ combine: 'Pick the second item', show: 'Show it to', give: 'Give it to', use: 'On what?' });

export const isSettled = state => SETTLED.has(state?.phase) && !state?.pending;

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

    node.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !(mode || aim)) return;
        event.preventDefault();
        event.stopPropagation();
        mode = aim = null;
        focusKey = selected;
        render();
    });

    const adventure = () => view?.state?.adventure || null;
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
            else if (result.result === 'applied') notice = [...lines, lines.length > 1 ? '' : itemEffect(thing, info(action.itemKey).kind)].filter(Boolean).join('. ');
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
        mode = null;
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
        return (targets().npcs || []).map(npc => button(npc.name, { className: 'bk-bag-chip', onclick: () => act({ verb: mode, itemKey: key, npc: npc.id }) }));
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
            reasons.length ? h('ul', { class: 'bk-bag-reasons' }, reasons.map(text => h('li', { text }))) : null,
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
        destroy() { destroyed = true; clear(node); },
    };
}
