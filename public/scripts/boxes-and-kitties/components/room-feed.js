import { loadStylesheetAsync } from '../../dynamic-styles.js';
import { button, h } from '../ui.js';

/* How the Chatroom draws its rows: nine looks, one for each platform. A look decides what the page adds around a
   post, as the platform's own prompt expects of it; everything a model or the player wrote is drawn as text. */
const LOOKS = {
    'mixed': {},
    'in-world': { to: 'Answering ' },
    'discord/twitch': { to: '@', badge: true },
    'twitter/x': { face: true, event: 'Trending' },
    'reddit': { by: 'u/', to: 'Replying to u/', nest: true, event: 'Pinned by mods' },
    'ao3/wattpad': {},
    'newsroom': { to: 'Re: ', event: 'Breaking' },
    'thread-board/4chan': { to: '>>', number: true },
    'infomercial': {},
};
const DEEPEST = 3;
const said = (tag, cls, text) => h(tag, { class: cls, text, 'data-i18n-ignore': 'true' });
const lookOf = look => (Object.hasOwn(LOOKS, look) ? look : 'in-world');
const keyOf = name => String(name ?? '').toLowerCase().replace(/^no\.?\s*/, '');

/** The table's play sheet and the Chatroom's own, wherever a room or its style editor opens. */
export function loadRoomStyles() {
    const base = document.getElementById('bk-stylesheet');
    if (!base?.href) return Promise.resolve();
    // The room's sheet goes before the play sheet, which the table keeps last; a link already in place is never moved,
    // because moving one loads it again.
    return Promise.all([['play', 'bk-ui-vars'], ['chatroom', 'bk-play-stylesheet']].map(([key, next]) => {
        const id = `bk-${key}-stylesheet`;
        const placed = document.getElementById(id);
        const loading = loadStylesheetAsync(`css/neconyan-boxes-and-kitties-${key}.css`, { id, priority: 'high' });
        const link = document.getElementById(id);
        if (link && !placed) document.getElementById(next)?.before(link);
        return loading.catch(error => {
            document.getElementById(id)?.remove();
            throw error;
        });
    }));
}

/** A style picker's options; `gone` adds the one for a style this account no longer has. */
export const styleOptions = (styles, gone) => [...(gone ? [{ id: '', label: 'Deleted style' }] : []), ...styles]
    .map(item => h('option', { value: item.id, text: item.label, disabled: !item.id, 'data-i18n-ignore': item.custom ? 'true' : null }));

/** 'Edit styles', which loads the editor when pressed. options() is what the editor needs; say() shows or clears a line. */
export function editStylesButton(className, options, say) {
    const edit = button('Edit styles', { iconName: 'fa-pencil', className, onclick: async () => {
        say('');
        try {
            const { openRoomStyles } = await import('../views/room-styles.js');
            await openRoomStyles({ trigger: edit, ...options() });
        } catch {
            say('The style editor could not load. Try again.');
        }
    } });
    return edit;
}

// Lines that open with '>' are greentext on a board and a quoted line elsewhere.
function words(text) {
    const lines = String(text ?? '').split(/(?<=\n)/);
    return h('p', { class: 'bk-room-text', 'data-i18n-ignore': 'true' }, lines.map(line => (line.startsWith('>') ? h('span', { class: 'bk-room-quote', text: line }) : line)));
}

function eventRow(item, look, attrs) {
    const lead = LOOKS[look].event;
    const told = lead && !item.text.toLowerCase().startsWith(lead.toLowerCase()) && !/^community note/i.test(item.text);
    return h('p', { class: 'bk-room-event', ...attrs }, [told ? h('span', { class: 'bk-room-lead', text: lead }) : null, told ? ' ' : null, said('span', '', item.text)]);
}

/** One row. `vote` makes a poll's options buttons; without it they are only read. */
export function roomRow(item, look = 'in-world', vote = null) {
    const id = lookOf(look);
    const rule = LOOKS[id];
    const attrs = { dataset: { bkRow: item.kind, ...(item.tone ? { bkTone: item.tone } : {}), ...(/\bfine print\b/i.test(item.label ?? '') ? { bkFine: 'true' } : {}) } };
    if (item.kind === 'event') return eventRow(item, id, attrs);
    const by = rule.by ? h('span', { class: 'bk-room-by', text: rule.by }) : null;
    const text = rule.number && /^\d+$/.test(item.label ?? '') ? `No. ${item.label}` : item.label;
    const label = item.kind === 'you'
        ? (item.name === 'You' ? null : h('span', { class: 'bk-room-label', text: 'You' }))
        : text ? said('span', 'bk-room-label', text) : null;
    const name = h('strong', { class: 'bk-room-name', 'data-i18n-ignore': 'true' }, [by, item.name]);
    const who = h('p', { class: 'bk-room-who' }, [
        ...(rule.badge ? [label, name] : [name, label]),
        item.to ? h('span', { class: 'bk-room-to' }, [rule.to ?? 'Replying to @', said('span', 'bk-room-target', item.to)]) : null,
    ]);
    const face = rule.face ? h('span', { class: 'bk-room-face', 'aria-hidden': 'true', text: [...item.name].find(letter => /[\p{L}\p{N}]/u.test(letter))?.toUpperCase() ?? '?', 'data-i18n-ignore': 'true' }) : null;
    const poll = item.kind === 'poll' ? h('div', { class: 'bk-room-poll', role: 'group', 'aria-label': 'Poll' }, item.options.map(option => {
        const parts = [said('span', '', option.label), h('span', { class: 'bk-room-share', text: `${option.percent}%` }), h('progress', { max: '100', value: option.percent, 'aria-hidden': 'true' })];
        return vote
            ? h('button', { type: 'button', class: 'bk-room-option', onclick: () => vote(option.label) }, parts)
            : h('div', { class: 'bk-room-option' }, parts);
    })) : null;
    return h('article', { class: 'bk-room-post', ...attrs }, [face, who, words(item.kind === 'poll' ? item.question : item.text), poll]);
}

/** An empty feed in one look; add() puts a row where that look shows it. */
export function roomFeed(look, children = []) {
    const id = lookOf(look);
    const node = h('div', { class: 'bk-room-feed', dataset: { bkRoomStyle: id.replace(/[^a-z0-9]+/g, '-') } }, children);
    const depth = item => Number(item?.dataset?.bkDepth) || 0;
    const posts = new Map();
    return {
        node,
        look: id,
        add(item, vote) {
            const row = roomRow(item, id, vote);
            const parent = LOOKS[id].nest && item.to ? posts.get(keyOf(item.to)) : null;
            if (parent) {
                // Under the comment it answers, after the answers already there.
                row.dataset.bkDepth = String(Math.min(depth(parent) + 1, DEEPEST));
                let after = parent;
                while (depth(after.nextSibling) > depth(parent)) after = after.nextSibling;
                node.insertBefore(row, after.nextSibling);
            } else node.append(row);
            if (item.name) posts.set(keyOf(item.name), row);
            return row;
        },
    };
}
