import { button, h, sectionTitle } from '../ui.js';
import { translate } from '../translate.js';
import { renderBubble, speechText } from '../components/bubble.js';
import { createReader } from '../components/kamige-reader.js';
import { splitToFit } from '../components/page-fit.js';
import { speakerOf } from '../shared/beats.js';
import { partyChatBeats } from '../shared/party-chat-beats.js';
import { monogramOf } from '../shared/actor-art.js';
import { talkHead, talkPips } from './table-talk.js';

const PROMPTS = [
    ['wellbeing', 'How are you?'],
    ['place', 'What do you make of this place?'],
];
const unsettled = entry => ['pending', 'failed'].includes(entry?.status);

export function openPartyChat({ root, view, api, update, kittyless, visit, onClose }) {
    const telling = view().id;
    const data = () => view().state.kamige.myParty;
    let person = null;
    let page = -1;
    let sending = false;
    let scroll = 0;
    let query = '';
    let request = null;
    let exchange = null;
    let drawn = '';
    let closed = false;
    let part = 0;
    let parts = [];
    const listening = new AbortController();
    const sideways = matchMedia('(max-height: 540px) and (orientation: landscape) and (pointer: coarse)');
    const closeButton = button('Leave', { variant: 'menu', iconName: 'fa-door-open', onclick: () => close() });
    const head = h('div', { class: 'bk-party-chat-head' });
    const body = h('div', { class: 'bk-relog-body' });
    const dialog = h('dialog', { class: 'popup bk-relog bk-party-chat', 'aria-label': 'My party' }, [
        h('div', { class: 'bk-relog-panel' }, [
            h('header', { class: 'bk-relog-head' }, [sectionTitle('My party'), closeButton]),
            head,
            body,
        ]),
    ]);
    const pages = h('div', { class: 'bk-party-chat-pages' });
    const next = button('Next', {
        className: 'bk-pager-next', iconName: 'fa-chevron-right', onclick: () => {
            if (next.disabled || reader.reveal()) return;
            if (part < parts.length - 1) part++;
            else {
                part = 0;
                page = page === 0 ? 1 : -1;
            }
            refresh();
        },
    });
    const reading = h('div', {}, [pages, next]);
    const reader = createReader({ host: reading, root, dialog });
    reading.append(reader.element);
    const status = h('p', { class: 'bk-quiet', role: 'status' });
    const back = button('Back', { iconName: 'fa-arrow-left', onclick: () => pick() });
    const text = h('textarea', { rows: 2, maxLength: 2000, placeholder: 'Say it in your own words', 'aria-label': 'Your words', 'data-i18n-ignore': 'true' });
    const send = button('Send', { variant: 'primary', iconName: 'fa-paper-plane', type: 'submit', disabled: true });
    const prompts = PROMPTS.map(([prompt, label]) => button(label, {
        className: 'bk-talk-line', onclick: () => change({ prompt }),
    }));
    const form = h('form', { class: 'bk-party-chat-form', onsubmit: event => {
        event.preventDefault();
        if (text.value.trim()) void change({ text: text.value });
    } }, [text, send]);
    const lines = h('div', { class: 'bk-talk' }, [...prompts, form]);
    const retry = button('Retry reply', { onclick: () => change({ action: 'retry', number: exchange.number }) });
    const keep = button('Keep this reply', { onclick: () => change({ action: 'keep', number: exchange.number }) });
    const recovery = h('div', { class: 'bk-talk-actions' }, [retry, keep]);
    const conversation = h('div', { class: 'bk-party-chat-conversation' }, [reading, status, lines, recovery]);
    const voice = root.dataset.bkVoice && root.dataset.bkVoice !== 'off' && import('../audio/voice.js').catch(() => null);
    const silence = () => voice && voice.then(module => module?.stopVoice());
    text.addEventListener('input', syncControls);

    function close() {
        if (closed) return;
        closed = true;
        silence();
        listening.abort();
        reader.destroy();
        dialog.remove();
        onClose();
    }

    function choose(entry) {
        scroll = body.scrollTop;
        person = entry.id;
        exchange = latest();
        page = exchange?.status === 'pending' ? 0 : exchange?.status === 'failed' ? 1 : -1;
        part = 0;
        text.value = '';
        body.replaceChildren(conversation);
        body.scrollTop = 0;
        status.textContent = '';
        refresh();
        back.focus({ preventScroll: true });
    }

    function pick() {
        silence();
        person = null;
        page = -1;
        reader.sync();
        head.replaceChildren(h('p', { class: 'bk-quiet', text: 'This chat takes no turn and changes no answers.' }));
        const entries = data().roster;
        const list = h('ul', { class: 'bk-party-list', 'aria-label': 'Party' });
        const rows = entries.map(entry => {
            const { portraitUrl, isCatArt } = speakerOf({ tag: 'say', speaker: entry.id }, view());
            const portrait = portraitUrl && !(kittyless && isCatArt)
                ? h('img', { src: portraitUrl, alt: '', loading: 'lazy' })
                : h('span', { 'aria-hidden': 'true', text: monogramOf(entry.name) });
            const place = entry.reserve ? 'At camp' : 'Travelling';
            const duplicate = entries.some(other => other !== entry && other.name === entry.name);
            const name = h('strong', { 'data-i18n-ignore': 'true', text: entry.name });
            return h('li', {}, [h('button', {
                type: 'button', class: 'bk-party-member bk-party-chat-person', onclick: () => choose(entry),
            }, [portrait, h('span', {}, [name, duplicate ? ` (${entry.position})` : '', h('small', { text: place })])])]);
        });
        const search = entries.length > 6 ? h('input', {
            type: 'search', placeholder: 'Search party', 'aria-label': 'Search party',
        }) : null;
        const filter = () => {
            const term = query.trim().toLocaleLowerCase();
            rows.forEach((row, index) => { row.hidden = !entries[index].name.toLocaleLowerCase().includes(term); });
        };
        if (search) {
            search.value = query;
            search.addEventListener('input', () => { query = search.value; filter(); });
        }
        list.append(...rows);
        body.replaceChildren(...[search, list].filter(Boolean));
        filter();
        body.scrollTop = scroll;
        (search || rows[0]?.firstChild || closeButton).focus({ preventScroll: true });
    }

    const latest = () => data().log.findLast(entry => entry.visit === visit && entry.person === person);

    function syncControls() {
        const patience = data().roster.find(entry => entry.id === person)?.patience.now;
        const locked = sending || unsettled(exchange) || !patience;
        send.disabled = locked || !text.value.trim();
        text.disabled = Boolean(locked);
        prompts.forEach(node => { node.disabled = Boolean(locked); });
        retry.disabled = keep.disabled = sending;
        next.disabled = sending || exchange?.status === 'pending';
    }

    function drawPage(beat, failed, previous) {
        const bubble = beat && renderBubble(beat, { kittyless, compact: true });
        parts = [];
        if (!bubble) {
            pages.replaceChildren();
            return;
        }
        bubble.dataset.bkActive = 'true';
        bubble.dataset.bkPartyLine = `${visit}:${person}:${exchange.number}:${page}`;
        if (failed && page === 1) bubble.dataset.bkContext = 'true';
        pages.replaceChildren(bubble);
        if (root.dataset.bkDevice !== 'phone' && !sideways.matches) {
            part = 0;
            return;
        }
        body.scrollTop = 0;
        if (body.scrollHeight <= body.clientHeight + 1) return;
        const line = bubble.querySelector('.bk-spoken-line, .bk-say');
        const { text: words, wrap } = speechText(beat.text);
        const show = value => { line.firstChild.nodeValue = wrap ? `‘${value}’` : value; };
        const badge = h('span', { class: 'bk-bubble-part bk-num', text: '1/2' });
        bubble.querySelector('.bk-bubble-head').append(badge);
        const fits = value => {
            show(value);
            return body.scrollHeight <= body.clientHeight + 1;
        };
        if (fits([...words][0])) {
            parts = splitToFit(words, fits);
            if (previous != null) part = Math.max(0, parts.findLastIndex(item => item.from <= previous));
        }
        part = Math.min(part, Math.max(0, parts.length - 1));
        if (parts.length > 1) badge.textContent = `${part + 1}/${parts.length}`;
        else badge.remove();
        show(parts[part]?.text ?? words);
    }

    function refresh(refit = false) {
        if (closed) return;
        const current = view().state.kamige?.myParty;
        if (view().id !== telling || current?.visit !== visit || !current?.roster.length) return void close();
        if (!person) return;
        const entry = current.roster.find(entry => entry.id === person);
        if (!entry) return void pick();
        exchange = latest();
        head.replaceChildren(back, talkHead(entry.name, talkPips(entry.patience.now, entry.patience.max)));
        const pending = exchange?.status === 'pending';
        const failed = exchange?.status === 'failed';
        recovery.hidden = !failed;
        lines.hidden = page !== -1 || Boolean(unsettled(exchange));
        reading.hidden = page < 0;
        next.hidden = page < 0;
        if (!sending) {
            status.textContent = pending ? 'Thinking' : failed ? 'The written reply did not arrive.'
                : page >= 0 && exchange?.reason === 'context_too_small' ? 'This reply is simple because the full prompt did not fit.'
                    : page >= 0 && exchange?.status !== 'written' ? 'This is a simple reply.'
                        : !entry.patience.now ? 'No patience left for this visit.' : '';
        }
        const key = `${person}:${exchange?.number}:${exchange?.status}:${page}:${part}`;
        if (drawn !== key || refit) {
            drawn = key;
            const beat = page >= 0 && exchange && partyChatBeats(exchange, view(), translate)[page];
            drawPage(beat, failed, refit ? parts[part]?.from : undefined);
        }
        next.hidden = page < 0 || failed && page === 1 && part >= parts.length - 1;
        reader.sync();
        syncControls();
    }

    async function change(line) {
        if (closed || sending) return;
        const target = person;
        const key = JSON.stringify([target, line]);
        if (request?.key !== key) request = { key, id: crypto.randomUUID() };
        const { state } = view();
        const path = `/campaigns/${encodeURIComponent(telling)}/party-chat${line.action ? '/answer' : ''}`;
        sending = true;
        status.textContent = line.action === 'keep' ? '' : 'Thinking';
        syncControls();
        let errorCopy = '';
        try {
            const result = await api.call('POST', path, { seq: state.seq, visit, person: target, requestId: request.id, ...line });
            if (person === target && line.action !== 'keep') {
                if (!line.action) text.value = '';
                page = 0;
                part = 0;
            }
            request = null;
            if (view().id === telling) update({ ...view(), state: result.state });
        } catch (error) {
            if (error.body?.state && view().id === telling) update({ ...view(), state: error.body.state });
            errorCopy = error.message || 'That did not go through. Try again.';
        } finally {
            sending = false;
            refresh();
            if (errorCopy && person === target) status.textContent = errorCopy;
        }
    }

    dialog.oncancel = event => { event.preventDefault(); close(); };
    dialog.onclick = event => { if (event.target === dialog) close(); };
    root.append(dialog);
    dialog.showModal();
    const refit = () => refresh(true);
    globalThis.addEventListener('resize', refit, listening);
    globalThis.visualViewport?.addEventListener('resize', refit, listening);
    document.fonts?.addEventListener('loadingdone', refit, listening);
    silence();
    pick();
    return { refresh, close };
}
