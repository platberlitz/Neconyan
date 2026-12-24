import { button, h, icon } from '../ui.js';
import { editStylesButton, loadRoomStyles, roomFeed, styleOptions } from '../components/room-feed.js';
import { reasonClause } from '../components/storyteller.js';

/* The Chatroom page (plan 10). The server has checked every line. */
const POLL_MS = 2500;
const simple = () => document.documentElement.classList.contains('neconyan-simple-mode');

export { loadRoomStyles };

export function createChatroomPage({ api, campaignId, getName = () => '' }) {
    const path = `/campaigns/${campaignId}/chatroom`;
    let room = null;
    let open = false;
    let sending = false;
    let timer = 0;
    let destroyed = false;
    let drawn = false;
    let pending = null;
    let listed = '';

    const feeds = new Map();
    const log = h('div', { class: 'bk-room-log', role: 'log', 'aria-label': 'Chatroom', 'aria-live': 'off', tabindex: '0' });
    const state = h('div', { class: 'bk-room-state', role: 'status', 'aria-live': 'polite' });
    const live = h('span', { class: 'bk-room-live', text: 'Live' });
    const style = h('select', { class: 'text_pole bk-input bk-room-style', 'aria-label': 'Chatroom style', onchange: () => void change({ style: style.value }) });
    const edit = editStylesButton('bk-room-edit', () => ({ api, current: room.styleMissing ? '' : room.style, useLabel: 'Use this style', onUse: id => change({ style: id }), onChange: refresh }), text => show(text));
    const head = h('div', { class: 'bk-room-head' }, [live, style, edit]);
    const missing = h('p', { class: 'bk-quiet bk-room-missing', hidden: true, text: 'The Chatroom style you picked was deleted, so new feeds use In-World until you pick another.' });
    const box = h('textarea', { class: 'text_pole bk-input bk-room-input', id: 'bk-room-input', rows: '1', maxlength: '2000', oninput: sync, onkeydown: event => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.stopPropagation(); void send(); }
    } });
    const sendButton = button('', { variant: 'primary', iconName: 'fa-paper-plane', className: 'bk-room-send', title: 'Send', 'aria-label': 'Send', onclick: () => void send() });
    const error = h('p', { class: 'bk-error', role: 'alert', hidden: true });
    const reply = h('div', { class: 'bk-room-reply' }, [
        h('label', { class: 'bk-field-label', for: 'bk-room-input', text: 'Respond to the chatroom' }),
        h('div', { class: 'bk-room-write' }, [box, sendButton]),
        h('p', { class: 'bk-quiet', text: 'Only talk: actions go in the Story.' }),
        error,
    ]);
    const element = h('section', { class: 'bk-room', 'aria-label': 'Chatroom' }, [head, missing, log, state, reply]);

    const show = message => { error.textContent = message || ''; error.hidden = !message; };
    const writing = () => room?.status?.state === 'writing';

    const toEnd = () => { log.scrollTop = log.scrollHeight; };
    const nearEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80;

    function sync() {
        const busy = sending || writing();
        const end = nearEnd();
        // The stylesheet sizes the box from these words.
        box.parentNode.dataset.bkText = box.value;
        if (end) toEnd();
        sendButton.disabled = busy || !box.value.trim();
        sendButton.setAttribute('aria-busy', String(busy));
    }

    function vote(label) {
        box.value = `I vote ${label}`;
        sync();
        box.focus();
    }

    // A feed only grows, so rows on the page stay; anything else is drawn again.
    function drawFeed(feed) {
        const rows = [...feed.rows, ...(pending?.turn === feed.turn ? [pending.row] : [])];
        const voting = !room.readOnly && room.enabled;
        const keys = rows.map(item => JSON.stringify([item, voting, feed.look]));
        let entry = feeds.get(feed.turn);
        if (!entry || !entry.keys.every((key, at) => key === keys[at])) {
            const list = roomFeed(feed.look, [h('p', { class: 'bk-room-turn', role: 'separator' }, [h('span', { text: `Turn ${feed.turn}` })])]);
            entry?.node.replaceWith(list.node);
            entry = { ...list, keys: [] };
            feeds.set(feed.turn, entry);
        }
        for (const item of rows.slice(entry.keys.length)) {
            const row = entry.add(item, voting ? vote : null);
            if (drawn) row.dataset.bkNew = 'true';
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
        const atEnd = !drawn || nearEnd();
        const shown = room.feeds.map(feed => feed.turn);
        for (const [turn, entry] of feeds) if (!shown.includes(turn) && pending?.turn !== turn) { entry.node.remove(); feeds.delete(turn); }
        const all = pending && !shown.includes(pending.turn) ? [...room.feeds, { turn: pending.turn, look: room.styles.find(item => item.id === room.style)?.look ?? room.style, rows: [] }] : room.feeds;
        all.forEach((feed, at) => {
            const node = drawFeed(feed);
            if (log.children[at] !== node) log.insertBefore(node, log.children[at] ?? null);
        });
        const choices = JSON.stringify([room.styleMissing, room.styles]);
        if (listed !== choices) {
            listed = choices;
            style.replaceChildren(...styleOptions(room.styles, room.styleMissing));
        }
        style.value = room.styleMissing ? '' : room.style;
        style.hidden = edit.hidden = room.readOnly || !room.enabled || simple();
        missing.hidden = style.hidden || !room.styleMissing;
        live.hidden = room.readOnly || !room.enabled;
        reply.hidden = room.readOnly || !room.enabled || room.latestTurn === null;
        drawState();
        sync();
        if (atEnd) toEnd();
        if (open) drawn = true;
        clearTimeout(timer);
        // Only for when the stream is down.
        if (open && writing()) timer = setTimeout(() => void refresh(), POLL_MS);
    }

    function adopt(next) {
        if (destroyed || !next?.status || (room && next.revision < room.revision)) return;
        room = next;
        if (pending && !sending) pending = null;
        draw();
    }

    // Older answers are ignored by revision.
    const refresh = () => api.call('GET', path).then(adopt, () => {
        if (!destroyed && !room) state.replaceChildren(line('The Chatroom could not load.'), retry('Try again', refresh));
    });

    // A room that moved on is taken in and the write sent once more.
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
            if (failure?.body?.chatroom) adopt(failure.body.chatroom);
            const why = failure?.message || 'The Chatroom could not be changed. Try again.';
            show(why);
            draw();
            return why;
        }
        return '';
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
        toEnd();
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
            toEnd();
            void refresh();
        },
        destroy() { destroyed = true; clearTimeout(timer); element.remove(); },
    });
}

/** An ended campaign's saved feeds, read only. */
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
