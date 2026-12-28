/* global globalThis, document */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import { MiniEvent, installMiniDom, settle, waitFor } from './boxes-and-kitties-mini-dom.js';

// The Chatroom page on the table (plan 10.2, 10.3, 10.7): the tab and its dot, posts drawn as text only, the
// reply box, polls, and the quiet, failed and read-only states.

const mode = '../public/scripts/boxes-and-kitties/';
const ID = 'aaaaaaaaaaaaaaaaaaaa';
let page;
let createTable;
let createChatroomPage;
let stream = {};
const stored = new Map();

jest.unstable_mockModule('../public/scripts/dynamic-styles.js', () => ({ loadStylesheetAsync: async () => {} }));
jest.unstable_mockModule(`${mode}session.js`, () => ({ followCampaign: (_api, _id, handlers) => { stream = handlers; return { close() {}, poke() {} }; }, isWaiting: () => false }));
jest.unstable_mockModule(`${mode}views/story-pages.js`, () => ({
    shortLandscapeMedia: () => ({ matches: false }),
    createStoryPages: ({ choicesBox }) => {
        const element = document.createElement('div');
        element.append(choicesBox);
        return { element, render() {}, restoreChoices() {}, setLayout() {}, destroy() {}, next() {}, prev() {}, isOnChoicesPage: () => true };
    },
    latestTurn: () => null,
}));

beforeAll(async () => {
    page = installMiniDom();
    // A real text box starts empty rather than without a value.
    const create = document.createElement.bind(document);
    document.createElement = tag => (tag === 'textarea' ? Object.assign(create(tag), { value: '' }) : create(tag));
    globalThis.localStorage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, String(value)) };
    globalThis.matchMedia = query => ({ matches: query.includes('min-width: 769px'), addEventListener() {}, removeEventListener() {} });
    ({ createTable } = await import(`${mode}views/table.js`));
    ({ createChatroomPage } = await import(`${mode}views/table-chatroom.js`));
});

beforeEach(() => stored.clear());
afterEach(() => document.body.replaceChildren());

const post = (name, text, extra = {}) => ({ kind: 'post', name, label: 'Dockside', tone: 42, text, ...extra });
const room = (extra = {}) => ({
    campaignId: ID, revision: 3, enabled: true, readOnly: false, style: 'in-world', styleMissing: false, styles: [{ id: 'mixed', label: 'Mixed', look: 'mixed', custom: false }, { id: 'in-world', label: 'In-World', look: 'in-world', custom: false }],
    extraCards: [], latestTurn: 1, status: { state: 'idle', canRetry: false },
    feeds: [{ turn: 1, style: 'in-world', look: 'in-world', viewerPosts: 0, rows: [post('Ada', 'That bell again.')] }], ...extra,
});

function roomApi(first) {
    const api = { state: first, calls: [], answer: null };
    api.call = async (method, path, body) => {
        api.calls.push([method, path.split('/chatroom')[1], body]);
        return structuredClone(await api.answer?.(method, path, body) ?? api.state);
    };
    return api;
}

async function mount(first) {
    const api = roomApi(first);
    const view = createChatroomPage({ api, campaignId: ID, getName: () => 'Pip' });
    document.body.append(view.element);
    view.setOpen(true);
    await settle();
    const find = selector => view.element.querySelector(selector);
    const type = text => { find('.bk-room-input').value = text; find('.bk-room-input').dispatchEvent(new MiniEvent('input')); };
    return { api, view, find, all: selector => view.element.querySelectorAll(selector), type };
}

describe('the Chatroom page', () => {
    test('draws what a model wrote as plain characters, never as markup', async () => {
        const nasty = '<img src=x onerror=alert(1)> <b>loud</b> {{user}}';
        const { all, find } = await mount(room({ feeds: [{ turn: 1, style: 'mixed', look: 'mixed', rows: [
            post(`<i>${'Ada'}</i>`, nasty), { kind: 'reply', name: 'Tam', label: '<u>x</u>', tone: 150, to: 'Ada', text: '> be me\n> hear bell' }, { kind: 'event', text: '<hr>' },
        ] }] }));
        expect(all('.bk-room-text')[0].textContent).toBe(nasty);
        expect(all('.bk-room-name')[0].textContent).toBe('<i>Ada</i>');
        for (const tag of ['img', 'b', 'u', 'hr']) expect(all(tag)).toHaveLength(0);
        expect(all('.bk-room-post')[1].dataset.bkTone).toBe('150');
        expect(all('.bk-room-post')[1].textContent).toContain('Replying to @Ada');
        expect(find('.bk-room-turn').textContent).toBe('Turn 1');
        for (const file of ['views/table-chatroom.js', 'components/room-feed.js']) {
            const source = fs.readFileSync(new URL(`../public/scripts/boxes-and-kitties/${file}`, import.meta.url), 'utf8');
            expect(source).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|setAttribute\('style'|\.style\.(?!replace)/);
        }
    });

    test('a poll tap fills the box and sends nothing', async () => {
        const poll = { kind: 'poll', name: 'Ada', question: 'Who rang it?', options: [{ label: 'The sea', percent: 70 }, { label: 'Tam', percent: 30 }] };
        const { api, all, find } = await mount(room({ feeds: [{ turn: 1, style: 'in-world', rows: [post('Ada', 'Hm.'), poll] }] }));
        expect(all('button.bk-room-option').map(node => node.textContent)).toEqual(['The sea70%', 'Tam30%']);
        expect(find('.bk-room-send').disabled).toBe(true);
        all('button.bk-room-option')[0].click();
        expect(find('.bk-room-input').value).toBe('I vote The sea');
        expect(find('.bk-room-send').disabled).toBe(false);
        expect(api.calls.map(call => call[0])).toEqual(['GET']);
    });

    test('a post shows at once, locks Send while the room answers, and takes a moved-on room in its stride', async () => {
        const { api, view, all, find, type } = await mount(room());
        expect(find('.bk-room-input').getAttribute('maxlength')).toBe('2000');
        expect(find('.bk-room-input').getAttribute('rows')).toBe('1');
        expect(find('.bk-room-send').textContent).toBe('');
        expect(['title', 'aria-label'].map(name => find('.bk-room-send').getAttribute(name))).toEqual(['Send', 'Send']);
        const kept = all('.bk-room-post')[0];
        type('Hello <room>');
        const you = { kind: 'you', name: 'Pip', text: 'Hello <room>' };
        const rows = [post('Ada', 'That bell again.'), you];
        const newer = room({ revision: 5 });
        const writing = room({ revision: 6, status: { state: 'writing', kind: 'reply', turn: 1, canRetry: false }, feeds: [{ turn: 1, style: 'in-world', look: 'in-world', rows }] });
        let tries = 0;
        api.answer = method => {
            if (method !== 'POST') return null;
            tries += 1;
            if (tries === 1) throw Object.assign(new Error('moved on'), { code: 'chatroom_changed', body: { chatroom: newer } });
            return writing;
        };
        find('.bk-room-send').click();
        expect(all('.bk-room-post').at(-1).textContent).toContain('Hello <room>');
        expect(find('.bk-room-send').disabled).toBe(true);
        await settle();
        expect(api.calls.filter(call => call[0] === 'POST').map(call => call[2])).toEqual([{ revision: 3, text: 'Hello <room>' }, { revision: 5, text: 'Hello <room>' }]);
        expect(all('.bk-room-post')).toHaveLength(2);
        expect(find('.bk-room-state').textContent).toBe('The room is answering...');
        type('Second thought');
        expect(find('.bk-room-send').disabled).toBe(true);
        api.state = room({ revision: 7, feeds: [{ turn: 1, style: 'in-world', look: 'in-world', rows: [...rows, post('Tam', 'Hello yourself.')] }] });
        api.answer = null;
        await view.refresh();
        expect(all('.bk-room-post')).toHaveLength(3);
        expect(all('.bk-room-post')[0]).toBe(kept);
        expect(find('.bk-room-input').value).toBe('Second thought');
        expect(find('.bk-room-send').disabled).toBe(false);
        view.destroy();
    });

    test('a post that never reached the room goes back into the box with the reason', async () => {
        const { api, all, find, type } = await mount(room());
        api.answer = method => { if (method === 'POST') throw new Error('The room is still writing. Wait for it to finish.'); };
        type('Hello?');
        find('.bk-room-send').click();
        await settle();
        expect(find('.bk-room-input').value).toBe('Hello?');
        expect(find('.bk-error').textContent).toBe('The room is still writing. Wait for it to finish.');
        expect(all('.bk-room-post')).toHaveLength(1);
    });

    test('a quiet room says why and offers Try again; a post left unanswered does too', async () => {
        const { api, view, find } = await mount(room({ latestTurn: 2, status: { state: 'quiet', kind: 'turn', turn: 2, reason: 'timeout', canRetry: true } }));
        expect(find('.bk-room-state').textContent).toBe('The room is quiet this turn, because the model took too long.Try again');
        api.answer = method => (method === 'POST' ? room({ revision: 4, status: { state: 'writing', kind: 'turn', turn: 2, canRetry: false } }) : null);
        find('.bk-room-retry').click();
        await settle();
        expect(api.calls.at(-1)).toEqual(['POST', '/retry', { revision: 3 }]);
        expect(find('.bk-room-state').textContent).toBe('The room is typing...');
        api.answer = null;
        api.state = room({ revision: 5, status: { state: 'quiet', kind: 'reply', turn: 1, reason: 'interrupted', canRetry: true } });
        await view.refresh();
        expect(find('.bk-room-state').textContent).toBe('Nobody has answered your post yet.Try again');
        view.destroy();
    });

    test('an ended campaign only reads: no reply box, no votes, no style', async () => {
        const poll = { kind: 'poll', name: 'Ada', question: 'Who rang it?', options: [{ label: 'The sea', percent: 70 }, { label: 'Tam', percent: 30 }] };
        const { all, find } = await mount(room({ readOnly: true, latestTurn: null, feeds: [{ turn: 1, style: 'reddit', rows: [post('Ada', 'Hm.'), poll] }] }));
        expect(find('.bk-room-reply').hidden).toBe(true);
        expect(find('.bk-room-style').hidden).toBe(true);
        expect(all('.bk-room-option')).toHaveLength(2);
        expect(all('button').filter(node => !node.hidden && !node.closest('[hidden]'))).toHaveLength(0);
        expect(find('.bk-room-state').textContent).toBe('This story is finished, so the room can only be read.');
    });

    test('lists the styles as they are now, and a feed takes the look it was told in, never a style\'s id', async () => {
        const tea = { id: 'custom:aaaaaaaaaaaaaaaaaaaa', label: 'Tea House', look: 'reddit', custom: true };
        const feeds = [{ turn: 1, style: tea.id, look: 'reddit', viewerPosts: 0, rows: [post('Ada', 'Hm.')] }];
        const { api, view, all, find } = await mount(room({ style: tea.id, styles: [...room().styles, tea], feeds }));
        const listed = () => all('option').map(node => node.textContent);
        expect(find('.bk-room-feed').dataset.bkRoomStyle).toBe('reddit');
        expect(listed()).toEqual(['Mixed', 'In-World', 'Tea House']);
        expect(find('.bk-room-missing').hidden).toBe(true);
        api.state = room({ revision: 4, style: tea.id, styles: [...room().styles, { ...tea, label: 'Tea Room' }], feeds: [{ ...feeds[0], look: 'mixed' }] });
        await view.refresh();
        expect(listed().at(-1)).toBe('Tea Room');
        expect(find('.bk-room-feed').dataset.bkRoomStyle).toBe('mixed');
        expect(all('.bk-room-post')).toHaveLength(1);
        // Deleted: said in plain words until another is picked, and the feed keeps its look.
        api.state = room({ revision: 5, styleMissing: true, feeds });
        await view.refresh();
        expect(listed()).toEqual(['Deleted style', 'Mixed', 'In-World']);
        expect(find('.bk-room-missing').hidden).toBe(false);
        expect(find('.bk-room-missing').textContent).toBe('The Chatroom style you picked was deleted, so new feeds use In-World until you pick another.');
        expect(find('.bk-room-feed').dataset.bkRoomStyle).toBe('reddit');
        api.answer = method => (method === 'PUT' ? room({ revision: 6, style: 'mixed', feeds }) : null);
        find('.bk-room-style').value = 'mixed';
        find('.bk-room-style').dispatchEvent(new MiniEvent('change'));
        await settle();
        expect(api.calls.at(-1)).toEqual(['PUT', '', { revision: 5, style: 'mixed' }]);
        expect(find('.bk-room-missing').hidden).toBe(true);
        expect(listed()[0]).toBe('Mixed');
        view.destroy();
    });

    test('a style deleted just before it is picked is refused with the latest list', async () => {
        const tea = { id: 'custom:aaaaaaaaaaaaaaaaaaaa', label: 'Tea House', look: 'reddit', custom: true };
        const { api, view, all, find } = await mount(room({ styles: [...room().styles, tea] }));
        api.answer = method => { if (method === 'PUT') throw Object.assign(new Error('That Chatroom style no longer exists. Pick another.'), { code: 'chatroom_style_missing', body: { chatroom: room() } }); };
        find('.bk-room-style').value = tea.id;
        find('.bk-room-style').dispatchEvent(new MiniEvent('change'));
        await settle();
        expect(find('.bk-error').textContent).toBe('That Chatroom style no longer exists. Pick another.');
        expect(all('option').map(node => node.textContent)).toEqual(['Mixed', 'In-World']);
        expect(find('.bk-room-style').value).toBe('in-world');
        view.destroy();
    });

    test('Simple Mode shows no style choice and no note', async () => {
        document.documentElement.classList.add('neconyan-simple-mode');
        const { find } = await mount(room({ styleMissing: true }));
        document.documentElement.classList.remove('neconyan-simple-mode');
        expect([find('.bk-room-style').hidden, find('.bk-room-missing').hidden]).toEqual([true, true]);
    });

    test('every movement has both reduced-motion guards', () => {
        const css = fs.readFileSync(new URL('../public/css/neconyan-boxes-and-kitties-chatroom.css', import.meta.url), 'utf8');
        const block = css.slice(css.indexOf('/* The optional Chatroom page'));
        expect(block.match(/animation:bk-/g)).toHaveLength(1);
        expect(block).not.toMatch(/transition|(?<!over)scroll-behavior/);
        expect(block).toMatch(/@media \(prefers-reduced-motion: reduce\)\{\n#bk-root :is\(\.bk-room-post, \.bk-room-event\)\[data-bk-new='true'\]\{animation:none\}/);
        expect(block).toMatch(/body\.reduced-motion #bk-root :is\(\.bk-room-post, \.bk-room-event\)\[data-bk-new='true'\]/);
    });
});

describe('the Chatroom tab', () => {
    const tableView = chatroom => ({
        id: ID, frozen: { tier: 'alley-cat', gm: {} }, art: {}, save: {}, ...(chatroom ? { chatroom } : {}),
        state: { seq: 4, turn: 3, act: 1, status: 'active', phase: 'awaiting-choice', turns: [], sheet: { name: 'Pip', health: { now: 10, max: 10 }, statuses: [], inventory: [] }, powers: { cards: [] }, choices: { set: 0, offered: [] } },
    });
    async function table(chatroom) {
        const root = page.mount(Object.assign(document.createElement('div'), { id: 'bk-root' }));
        const api = roomApi(room());
        const view = tableView(chatroom);
        const made = createTable({ api, view, setBusy() {}, actions: { back() {}, sealed() {}, confirm: async () => true } });
        root.replaceChildren(made.element);
        await waitFor(() => made.element.querySelector('.bk-log-tabs') && made.element.querySelector('.bk-sheet-holder').childNodes.length);
        const tabs = () => made.element.querySelectorAll('.bk-tab').filter(node => node.dataset.bkTab === 'chatroom');
        return { made, api, view, tabs };
    }

    test('is absent while the Chatroom is off, and leaves again when it is turned off', async () => {
        const { made, view, tabs, api } = await table();
        expect(tabs()).toHaveLength(0);
        expect(made.element.querySelector('.bk-room-tabs')).toBeNull();
        made.update({ ...view, chatroom: { enabled: true, revision: 1, last: '' } });
        expect(tabs()).toHaveLength(1);
        expect(made.element.dataset.bkTab).toBe('story');
        tabs()[0].click();
        await waitFor(() => made.element.querySelector('.bk-room-text'));
        expect(made.element.dataset.bkTab).toBe('chatroom');
        made.update({ ...view, chatroom: { enabled: false, revision: 2, last: '1:1' } });
        expect(tabs()).toHaveLength(0);
        expect(made.element.dataset.bkTab).toBe('story');
        expect(made.element.querySelector('.bk-room')).toBeNull();
        expect(api.calls.some(call => call[0] !== 'GET')).toBe(false);
        made.destroy();
    });

    test('shows a dot for new posts without moving, and clears it once read, also after a reload', async () => {
        const { made, tabs, api } = await table({ enabled: true, revision: 1, last: '' });
        const tab = tabs()[0];
        expect([tab.dataset.bkUnread, tab.getAttribute('aria-label')]).toEqual(['false', 'Chatroom']);
        stream.onRoom({ type: 'chatroom', revision: 2, enabled: true, last: '1:1', turn: 1, state: 'idle' });
        expect([tab.dataset.bkUnread, tab.getAttribute('aria-label')]).toEqual(['true', 'Chatroom, new posts']);
        expect(made.element.dataset.bkTab).toBe('story');
        expect(api.calls).toEqual([]);
        tab.click();
        expect(tab.dataset.bkUnread).toBe('false');
        await waitFor(() => made.element.querySelector('.bk-room-text'));
        made.destroy();
        const read = await table({ enabled: true, revision: 2, last: '1:1' });
        expect(read.tabs()[0].dataset.bkUnread).toBe('false');
        read.made.destroy();
        const more = await table({ enabled: true, revision: 3, last: '2:4' });
        expect(more.tabs()[0].dataset.bkUnread).toBe('true');
        more.made.destroy();
    });
});
