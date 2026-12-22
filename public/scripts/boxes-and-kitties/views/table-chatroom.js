import { loadStylesheetAsync } from '../../dynamic-styles.js';
import { button, h, icon } from '../ui.js';
import { reasonClause } from '../components/storyteller.js';

/* The optional Chatroom page (plan 10): loaded the first time it is opened. Everything a model wrote is
   drawn as text, never as markup; the server has already checked every line. */
const IGNORE = { 'data-i18n-ignore': 'true' };
const POLL_MS = 2500;
const simple = () => document.documentElement.classList.contains('neconyan-simple-mode');
const said = (tag, cls, text) => h(tag, { class: cls, text, ...IGNORE });

// Play styles are on the page already at the table; the Chronicle asks for them here.
function ensureStyles() {
    const base = document.getElementById('bk-stylesheet');
    if (!base?.href || document.getElementById('bk-play-stylesheet')) return;
    void loadStylesheetAsync(base.href.replace(/\.css/, '-play.css'), { id: 'bk-play-stylesheet', priority: 'high' }).catch(() => {});
    document.getElementById('bk-ui-vars')?.before(document.getElementById('bk-play-stylesheet') ?? '');
}

export function createChatroomPage({ api, campaignId, getName = () => '' }) {
    const path = `/campaigns/${campaignId}/chatroom`;
    let room = null;
    let open = false;
    let sending = false;
    let timer = 0;
    let destroyed = false;
    let drawn = false;
    let pending = null;
    ensureStyles();

    const feeds = new Map();
    const log = h('div', { class: 'bk-room-log', role: 'log', 'aria-label': 'Chatroom', 'aria-live': 'off', tabindex: '0' });
    const state = h('div', { class: 'bk-room-state', role: 'status', 'aria-live': 'polite' });
    const live = h('span', { class: 'bk-room-live', text: 'Live' });
    const style = h('select', { class: 'text_pole bk-input bk-room-style', 'aria-label': 'Chatroom style', onchange: () => void change({ style: style.value }) });
    const head = h('div', { class: 'bk-room-head' }, [live, style]);
    const box = h('textarea', { class: 'text_pole bk-input bk-room-input', id: 'bk-room-input', rows: '2', maxlength: '2000', oninput: sync, onkeydown: event => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.stopPropagation(); void send(); }
    } });
    const sendButton = button('Send', { variant: 'primary', iconName: 'fa-paper-plane', className: 'bk-room-send', onclick: () => void send() });
    const error = h('p', { class: 'bk-error', role: 'alert', hidden: true });
    const reply = h('div', { class: 'bk-room-reply' }, [
        h('label', { class: 'bk-field-label', for: 'bk-room-input', text: 'Respond to the chatroom' }),
        h('div', { class: 'bk-room-write' }, [box, sendButton]),
        h('p', { class: 'bk-quiet', text: 'Only talk: actions go in the Story.' }),
        error,
    ]);
    const element = h('section', { class: 'bk-room', 'aria-label': 'Chatroom' }, [head, log, state, reply]);

    const show = message => { error.textContent = message || ''; error.hidden = !message; };
    const writing = () => room?.status?.state === 'writing';

    function sync() {
        const busy = sending || writing();
        sendButton.disabled = busy || !box.value.trim();
        sendButton.setAttribute('aria-busy', String(busy));
    }

    function vote(label) {
        box.value = `I vote ${label}`;
        sync();
        box.focus();
    }

    function row(item) {
        const attrs = { dataset: { bkRow: item.kind, ...(item.tone ? { bkTone: item.tone } : {}) } };
        if (item.kind === 'event') return h('p', { class: 'bk-room-event', ...attrs }, [said('span', '', item.text)]);
        const who = h('p', { class: 'bk-room-who' }, [
            said('strong', 'bk-room-name', item.name),
            item.label ? said('span', 'bk-room-label', item.label) : null,
            item.to ? h('span', { class: 'bk-room-to' }, ['Replying to ', said('span', '', `@${item.to}`)]) : null,
        ]);
        const voting = !room.readOnly && room.enabled;
        const body = item.kind === 'poll'
            ? [said('p', 'bk-room-text', item.question), h('div', { class: 'bk-room-poll', role: 'group', 'aria-label': 'Poll' }, item.options.map(option => {
                const words = [said('span', '', option.label), h('span', { class: 'bk-room-share', text: `${option.percent}%` })];
                const meter = h('progress', { max: '100', value: option.percent, 'aria-hidden': 'true' });
                return voting
                    ? h('button', { type: 'button', class: 'bk-room-option', onclick: () => vote(option.label) }, [...words, meter])
                    : h('div', { class: 'bk-room-option' }, [...words, meter]);
            }))]
            : [said('p', 'bk-room-text', item.text)];
        return h('article', { class: 'bk-room-post', ...attrs }, [who, ...body]);
    }

    // A feed only grows, so what is already on the page stays; anything else is drawn again.
    function drawFeed(feed) {
        const rows = [...feed.rows, ...(pending?.turn === feed.turn ? [pending.row] : [])];
        const keys = rows.map(item => JSON.stringify([item, room.enabled]));
        let entry = feeds.get(feed.turn);
        const list = () => h('div', { class: 'bk-room-feed', dataset: { bkRoomStyle: feed.style.replace(/[^a-z0-9]+/g, '-') } }, [
            h('p', { class: 'bk-room-turn', role: 'separator' }, [h('span', { text: `Turn ${feed.turn}` })]),
        ]);
        if (!entry || !entry.keys.every((key, at) => key === keys[at])) {
            const node = list();
            entry?.node.replaceWith(node);
            entry = { node, keys: [] };
            feeds.set(feed.turn, entry);
        }
        for (const item of rows.slice(entry.keys.length)) {
            const node = row(item);
            if (drawn) node.dataset.bkNew = 'true';
            entry.node.append(node);
        }
        entry.keys = keys;
        return entry.node;
    }

    const line = text => h('p', { class: 'bk-quiet', text });
    const retry = (label, run = () => post('/retry', {})) => button(label, { iconName: 'fa-rotate', className: 'bk-room-retry', onclick: () => void run() });

    function drawState() {
        const { status } = room;
        const why = !status.reason || status.reason === 'interrupted' ? '' : `, because ${reasonClause(status.reason)}`;
        const quiet = status.state === 'quiet';
        state.dataset.bkRoomState = status.state;
        state.replaceChildren(...[
            writing() ? line(status.kind === 'reply' ? 'The room is answering...' : 'The room is typing...') : null,
            quiet ? line(status.kind === 'reply' ? `Nobody has answered your post yet${why}.` : `The room is quiet this turn${why}.`) : null,
            quiet && status.canRetry ? retry('Try again') : null,
            !quiet && !writing() && !room.enabled && !room.readOnly ? line('The Chatroom is off. What was said is kept here.') : null,
            !quiet && status.canRetry ? line('The room starts with your next turn.') : null,
            !quiet && status.canRetry ? retry('Ask about this turn') : null,
            room.enabled && !room.readOnly && room.latestTurn === null ? line('The room opens after your first turn.') : null,
            room.readOnly ? line('This story is finished, so the room can only be read.') : null,
        ].filter(Boolean));
    }

    function draw() {
        const atEnd = !drawn || log.scrollHeight - log.scrollTop - log.clientHeight < 80;
        const shown = room.feeds.map(feed => feed.turn);
        for (const [turn, entry] of feeds) if (!shown.includes(turn) && pending?.turn !== turn) { entry.node.remove(); feeds.delete(turn); }
        const all = pending && !shown.includes(pending.turn) ? [...room.feeds, { turn: pending.turn, style: room.style, rows: [] }] : room.feeds;
        all.forEach((feed, at) => {
            const node = drawFeed(feed);
            if (log.children[at] !== node) log.insertBefore(node, log.children[at] ?? null);
        });
        if (!style.firstChild) style.replaceChildren(...room.styles.map(item => h('option', { value: item.id, text: item.label })));
        style.value = room.style;
        style.hidden = room.readOnly || !room.enabled || simple();
        live.hidden = room.readOnly || !room.enabled;
        reply.hidden = room.readOnly || !room.enabled || room.latestTurn === null;
        drawState();
        sync();
        if (atEnd) log.scrollTop = log.scrollHeight;
        if (open) drawn = true;
        clearTimeout(timer);
        // The stream says when a feed lands; this only covers a stream that is down.
        if (open && writing()) timer = setTimeout(() => void refresh(), POLL_MS);
    }

    function adopt(next) {
        if (destroyed || !next?.status || (room && next.revision < room.revision)) return;
        room = next;
        if (pending && !sending) pending = null;
        draw();
    }

    // An answer older than what is shown is ignored by its revision.
    const refresh = () => api.call('GET', path).then(adopt, () => {
        if (!destroyed && !room) state.replaceChildren(line('The Chatroom could not load.'), retry('Try again', refresh));
    });

    // One write with the room's revision; a room that moved on meanwhile is taken in and the write sent once more.
    async function write(method, tail, body) {
        try {
            return await api.call(method, path + tail, { revision: room.revision, ...body });
        } catch (failure) {
            if (failure?.code !== 'chatroom_changed' || !failure.body?.chatroom) throw failure;
            adopt(failure.body.chatroom);
            return api.call(method, path + tail, { revision: room.revision, ...body });
        }
    }

    async function change(patch) {
        show('');
        try { adopt(await write('PUT', '', patch)); } catch (failure) {
            show(failure?.message || 'The Chatroom could not be changed. Try again.');
            style.value = room.style;
        }
    }

    async function post(tail, body) {
        if (sending || writing()) return false;
        sending = true;
        show('');
        sync();
        try {
            const next = await write('POST', tail, body);
            sending = false;
            adopt(next);
            return true;
        } catch (failure) {
            sending = false;
            pending = null;
            show(failure?.message || 'That did not reach the room. Try again.');
            draw();
            return false;
        }
    }

    async function send() {
        const text = box.value.trim();
        if (!text || sending || writing() || !room) return;
        // The post shows at once; the server's own copy replaces it.
        pending = { turn: room.latestTurn, row: { kind: 'you', name: getName() || 'You', text } };
        box.value = '';
        const sent = post('/reply', { text });
        draw();
        log.scrollTop = log.scrollHeight;
        if (!await sent && !box.value) { box.value = text; sync(); }
    }

    return Object.freeze({
        element,
        refresh,
        focusStyle: () => style.focus(),
        setOpen(next) {
            if (open === next) return;
            open = next;
            log.setAttribute('aria-live', open ? 'polite' : 'off');
            clearTimeout(timer);
            if (!open) return;
            if (room) draw();
            log.scrollTop = log.scrollHeight;
            void refresh();
        },
        destroy() { destroyed = true; clearTimeout(timer); element.remove(); },
    });
}

/** An ended campaign's room, from its Chronicle: the saved feeds, read only. */
export function openChatroomDialog({ api, campaignId, trigger }) {
    const page = createChatroomPage({ api, campaignId });
    const close = () => { page.destroy(); dialog.close(); dialog.remove(); trigger?.focus(); };
    const dialog = h('dialog', { class: 'popup bk-shop-sheet bk-room-sheet', 'aria-labelledby': 'bk-room-sheet-title', oncancel: event => { event.preventDefault(); close(); }, onclick: event => event.target === dialog && close() }, [
        h('header', { class: 'bk-drawer-header bk-room-sheet-head' }, [
            h('span', { class: 'bk-drawer-title', id: 'bk-room-sheet-title', text: 'Chatroom' }),
            h('button', { type: 'button', class: 'bk-drawer-close', 'aria-label': 'Close the Chatroom', onclick: close }, [icon('fa-xmark')]),
        ]),
        page.element,
    ]);
    document.getElementById('bk-root').append(dialog);
    dialog.showModal();
    page.setOpen(true);
    return page;
}
