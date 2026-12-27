/* global document */
import { afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import { CHATROOM_BUILTIN_STYLES } from '../public/scripts/extensions/in-chat-agents/companion/chatroom-styles.js';
import { MiniEvent, installMiniDom, settle } from './boxes-and-kitties-mini-dom.js';

// The Chatroom's style editor (views/room-styles.js): platform prompts and the player's own styles, and what happens to
// typing when a save fails, another screen got there first, or the player tries to leave.

let page;
let openRoomStyles;
let trigger;

jest.unstable_mockModule('../public/scripts/dynamic-styles.js', () => ({ loadStylesheetAsync: async () => {} }));

beforeAll(async () => {
    page = installMiniDom();
    const create = document.createElement.bind(document);
    document.createElement = tag => {
        const node = create(tag);
        if (['textarea', 'input'].includes(tag)) node.value = '';
        if (tag === 'dialog') Object.assign(node, { showModal() { node.open = true; }, close() { node.open = false; } });
        return node;
    };
    ({ openRoomStyles } = await import('../public/scripts/boxes-and-kitties/views/room-styles.js'));
});
afterEach(() => document.body.replaceChildren());

const MINE = { id: 'custom:bbbbbbbbbbbbbbbbbbbb', name: 'Tea House', prompt: 'Gossip over tea.', look: 'ao3/wattpad' };
const limits = { styles: 30, name: 80, prompt: 4000, platformPrompt: 4000 };
const library = (extra = {}) => ({
    revision: 3, readOnly: false, styles: [MINE], limits,
    platforms: CHATROOM_BUILTIN_STYLES.map(({ id, label, prompt }) => ({ id, label, changed: false, prompt, stockPrompt: prompt })), ...extra,
});
const withPrompt = (id, prompt, extra = {}) => library({ ...extra, platforms: library().platforms.map(item => (item.id === id ? { ...item, prompt, changed: true } : item)) });

async function open(first = library(), options = {}) {
    const root = page.mount(Object.assign(document.createElement('div'), { id: 'bk-root' }));
    trigger = document.createElement('button');
    root.append(trigger);
    const api = { calls: [], answer: null };
    api.call = async (method, path, body) => {
        api.calls.push([method, path, body]);
        return structuredClone(method === 'GET' ? first : await api.answer(method, path, body));
    };
    const used = [];
    const changed = jest.fn();
    const { dialog } = await openRoomStyles({ api, trigger, current: 'in-world', onUse: id => { used.push(id); }, onChange: changed, ...options });
    const find = name => dialog.querySelector(name);
    const type = (name, text) => { const field = dialog.querySelectorAll(name).at(-1); field.value = text; field.dispatchEvent(new MiniEvent(field.tagName === 'SELECT' ? 'change' : 'input')); };
    const press = async name => { dialog.querySelectorAll(name).at(-1).click(); await settle(); };
    const tab = name => press(`[data-bk-style-part='${name}']`);
    const key = async (name, extra = {}) => { (document.activeElement.closest?.('dialog') ? document.activeElement : dialog).dispatchEvent(Object.assign(new MiniEvent('keydown'), { key: name, ...extra })); await settle(); };
    return { api, dialog, find, type, press, tab, key, used, changed, error: () => find('.bk-error[role=\'alert\']').textContent, sent: () => api.calls.filter(call => call[0] !== 'GET') };
}
const fail = (code, message, body = {}) => { throw Object.assign(new Error(message), { code, body }); };

describe('the way in', () => {
    const read = file => fs.readFileSync(new URL(`../public/scripts/boxes-and-kitties/${file}`, import.meta.url), 'utf8');

    test('is one button for the room, Table Studio and Setup, and loads the editor only when pressed', () => {
        expect(read('components/room-style-controls.js')).toMatch(/await import\('\.\.\/views\/room-styles\.js'\)/);
        for (const file of ['views/table-chatroom.js', 'views/table-studio.js', 'views/setup.js']) expect(read(file)).toContain('editStylesButton(');
        for (const file of ['components/room-style-controls.js', 'components/room-feed.js', 'views/table-chatroom.js', 'views/table-studio.js', 'views/setup.js', 'components/room.js']) expect(read(file)).not.toMatch(/from '[^']*room-styles\.js'/);
        expect(read('views/table-chatroom.js')).toContain('style.hidden = edit.hidden = room.readOnly || !room.enabled || simple();');
        expect(read('views/room-styles.js')).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|setAttribute\('style'|\.style\.(?!replace)/);
    });
});

describe('platform prompts', () => {
    test('opens on the platform in use, saves a change and says so', async () => {
        const ed = await open();
        expect(ed.api.calls.map(call => call.slice(0, 2))).toEqual([['GET', '/chatroom-styles/library']]);
        expect(ed.dialog.querySelectorAll('option').map(node => node.textContent)).toEqual(CHATROOM_BUILTIN_STYLES.map(item => item.label));
        expect(ed.find('.bk-style-prompt').value).toBe(CHATROOM_BUILTIN_STYLES[1].prompt);
        expect([ed.find('.bk-style-pill').textContent, ed.find('.bk-style-save').disabled, ed.find('.bk-style-reset').disabled, ed.find('.bk-style-reset-all').disabled]).toEqual(['Stock', true, true, true]);
        ed.type('.bk-style-prompt', 'Only dockers.');
        expect([ed.find('.bk-style-pill').textContent, ed.find('.bk-style-save').disabled]).toEqual(['Unsaved', false]);
        ed.api.answer = () => withPrompt('in-world', 'Only dockers.', { revision: 4 });
        await ed.press('.bk-style-save');
        expect(ed.sent()).toEqual([['PUT', '/chatroom-styles/platforms', { revision: 3, platform: 'in-world', prompt: 'Only dockers.' }]]);
        expect(ed.find('.bk-style-pill').textContent).toBe('Changed');
        expect(ed.find('.bk-style-status').textContent).toBe('Saved. In-World uses your prompt from the next feed.');
        expect(ed.changed).toHaveBeenCalledTimes(1);
        await ed.press('.bk-drawer-close');
        expect(ed.dialog.isConnected).toBe(false);
        expect(document.activeElement).toBe(trigger);
    });

    test.each([
        ['.bk-style-reset', 'Reset In-World?', 'in-world'],
        ['.bk-style-reset-all', 'Reset all nine?', null],
    ])('%s asks before restoring the stock prompt', async (selector, title, platform) => {
        const ed = await open(withPrompt('in-world', 'Only dockers.'));
        await ed.press(selector);
        expect(ed.find('.bk-style-ask').textContent).toContain(title);
        const cancel = ed.find('.bk-style-ask .bk-button');
        expect(cancel.textContent).toBe('Keep mine');
        cancel.click();
        await settle();
        expect(ed.find('.bk-style-ask')).toBeNull();
        expect(ed.find('.bk-style-prompt').value).toBe('Only dockers.');
        expect(ed.sent()).toEqual([]);
        ed.api.answer = () => library({ revision: 4 });
        await ed.press(selector);
        expect(ed.sent()).toEqual([]);
        await ed.press('.bk-style-yes');
        expect(ed.sent()).toEqual([['POST', '/chatroom-styles/platforms/reset', { revision: 3, platform }]]);
        expect(ed.find('.bk-style-prompt').value).toBe(CHATROOM_BUILTIN_STYLES[1].prompt);
    });

    test('a failed save and a change made elsewhere both keep the typing', async () => {
        const ed = await open();
        ed.type('.bk-style-prompt', 'Mine, unsaved.');
        ed.api.answer = () => fail('model_error', 'The server is away.');
        await ed.press('.bk-style-save');
        expect([ed.error(), ed.find('.bk-style-prompt').value]).toEqual(['The server is away.', 'Mine, unsaved.']);
        ed.api.answer = () => fail('chatroom_styles_changed', 'Changed.', { chatroomStyles: withPrompt('in-world', 'Theirs.', { revision: 9 }) });
        await ed.press('.bk-style-save');
        expect(ed.error()).toBe('Your styles changed on another screen. What you typed is still here: check it, then save again.');
        expect(ed.find('.bk-style-prompt').value).toBe('Mine, unsaved.');
        ed.api.answer = () => withPrompt('in-world', 'Mine, unsaved.', { revision: 10 });
        await ed.press('.bk-style-save');
        expect(ed.sent().at(-1)[2]).toEqual({ revision: 9, platform: 'in-world', prompt: 'Mine, unsaved.' });
    });

    test('typing survives the other tab and another platform, and leaving asks', async () => {
        const ed = await open();
        ed.type('.bk-style-prompt', 'Half a thought');
        await ed.tab('styles');
        await ed.tab('platforms');
        expect(ed.find('.bk-style-prompt').value).toBe('Half a thought');
        await ed.key('Escape');
        expect(ed.dialog.isConnected).toBe(true);
        expect(ed.find('.bk-style-ask').textContent).toContain('Leave without saving?');
        await ed.press('.bk-style-yes');
        expect(ed.dialog.isConnected).toBe(false);
        expect(ed.sent()).toEqual([]);
    });
});

describe('the player\'s own styles', () => {
    test('a new style starts on Mixed, previews its look and can be used at once', async () => {
        const ed = await open(library({ styles: [] }), { useLabel: 'Use in this room' });
        await ed.tab('styles');
        expect(ed.find('.bk-style-empty').textContent).toBe('No styles of your own yet.');
        await ed.press('.bk-style-new');
        expect(ed.find('.bk-style-look').value).toBe('mixed');
        expect([ed.find('.bk-style-save').disabled, ed.find('.bk-style-use').disabled]).toEqual([true, true]);
        ed.type('input', 'Tea <House>');
        ed.type('.bk-style-prompt', 'Gossip.');
        ed.type('.bk-style-look', 'newsroom');
        expect(ed.find('.bk-style-preview .bk-room-feed').dataset.bkRoomStyle).toBe('newsroom');
        expect(ed.find('.bk-style-preview').textContent).toContain('Breaking');
        expect(ed.find('.bk-style-use').textContent).toBe('Use in this room');
        ed.api.answer = () => library({ revision: 4, styles: [{ ...MINE, name: 'Tea <House>', prompt: 'Gossip.', look: 'newsroom' }], styleId: MINE.id });
        await ed.press('.bk-style-use');
        expect(ed.sent()).toEqual([['POST', '/chatroom-styles', { revision: 3, name: 'Tea <House>', prompt: 'Gossip.', look: 'newsroom' }]]);
        expect(ed.used).toEqual([MINE.id]);
        expect(ed.dialog.isConnected).toBe(false);
    });

    test('a refused name keeps the form as it was', async () => {
        const ed = await open(library(), { current: MINE.id });
        expect(ed.find('input').value).toBe('Tea House');
        ed.type('input', 'Reddit');
        ed.api.answer = () => fail('style_name_taken', 'Another Chatroom style already has that name. Pick a different one.');
        await ed.press('.bk-style-save');
        expect([ed.error(), ed.find('input').value]).toEqual(['Another Chatroom style already has that name. Pick a different one.', 'Reddit']);
    });

    test('deleting asks, says where rooms go, and returns to the list', async () => {
        const ed = await open(library(), { current: MINE.id });
        await ed.press('.bk-style-delete');
        expect(ed.find('.bk-style-ask').textContent).toContain('Rooms and builds that use \'Tea House\' go back to In-World.');
        expect(ed.sent()).toEqual([]);
        ed.api.answer = () => library({ revision: 4, styles: [] });
        await ed.press('.bk-style-yes');
        expect(ed.sent()).toEqual([['DELETE', `/chatroom-styles/${MINE.id}`, { revision: 3 }]]);
        expect(ed.find('.bk-style-empty')).not.toBeNull();
        expect(ed.find('.bk-style-status').textContent).toBe('Deleted.');
    });

    test('a style deleted on another screen while it is edited can be saved again as a new one', async () => {
        const ed = await open(library(), { current: MINE.id });
        ed.type('.bk-style-prompt', 'Louder gossip.');
        ed.api.answer = () => fail('chatroom_styles_changed', 'Changed.', { chatroomStyles: library({ revision: 7, styles: [] }) });
        await ed.press('.bk-style-save');
        expect(ed.error()).toBe('That style was deleted on another screen. Save it here to add it again.');
        expect([ed.find('input').value, ed.find('.bk-style-prompt').value]).toEqual(['Tea House', 'Louder gossip.']);
        ed.api.answer = () => library({ revision: 8, styleId: MINE.id });
        await ed.press('.bk-style-save');
        expect(ed.sent().at(-1)).toEqual(['POST', '/chatroom-styles', { revision: 7, name: 'Tea House', prompt: 'Louder gossip.', look: 'ao3/wattpad' }]);
    });

    test('a full or newer library cannot be added to, and says why', async () => {
        const full = await open(library({ styles: Array.from({ length: 30 }, (_, n) => ({ ...MINE, id: `custom:${String(n).padStart(20, 'a')}`, name: `Style ${n}` })) }));
        await full.tab('styles');
        expect(full.find('.bk-style-new').disabled).toBe(true);
        expect(full.dialog.textContent).toContain('That is all 30 the game keeps. Delete one to add another.');
        const newer = await open(library({ readOnly: true, notice: 'Saved by a newer version.' }));
        expect(newer.dialog.textContent).toContain('Saved by a newer version.');
        expect(newer.find('.bk-style-prompt').disabled).toBe(true);
        await newer.tab('styles');
        expect(newer.find('.bk-style-new').disabled).toBe(true);
    });
});
