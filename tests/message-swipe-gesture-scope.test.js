import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
import { describe, expect, test } from '@jest/globals';

const source = fs.readFileSync(new URL('../public/scripts/RossAscends-mods.js', import.meta.url), 'utf8');
const syntax = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });

function findNode(node, matches) {
    if (!node || typeof node !== 'object') {
        return null;
    }
    if (matches(node)) {
        return node;
    }
    for (const value of Object.values(node)) {
        const found = [value].flat().map(child => findNode(child, matches)).find(Boolean);
        if (found) {
            return found;
        }
    }
    return null;
}

function slice(matches) {
    const node = findNode(syntax, matches);
    expect(node).not.toBeNull();
    return source.slice(node.start, node.end);
}

const ignoredSelector = slice(node => node.type === 'VariableDeclarator' && node.id?.name === 'MESSAGE_SWIPE_IGNORED_SELECTOR');
const gestureGuard = slice(node => node.type === 'FunctionDeclaration' && node.id?.name === 'isMessageSwipeGesture');

// The real guard, run with a stand-in for jQuery's closest(). A path lists the touched element and
// its parents from the inside out, which is how the live document nests the chat panel.
function isMessageSwipe(path, { gestures = true, popupOpen = false, editing = false } = {}) {
    const chain = path.split(' > ').map(part => ({
        ids: [...part.matchAll(/#([\w-]+)/g)].map(([, id]) => id),
        classes: [...part.matchAll(/\.([\w-]+)/g)].map(([, name]) => name),
    }));
    const matches = (part, node) => {
        const ids = [...part.matchAll(/#([\w-]+)/g)].map(([, id]) => id);
        const classes = [...part.matchAll(/\.([\w-]+)/g)].map(([, name]) => name);
        return ids.every(id => node.ids.includes(id)) && classes.every(name => node.classes.includes(name));
    };
    const closest = selector => ({ length: chain.some(node => selector.split(', ').some(part => matches(part, node))) ? 1 : 0 });
    const $ = target => typeof target === 'string'
        ? { length: target === '#curEditTextarea' && editing ? 1 : 0 }
        : { closest };
    const decide = vm.runInNewContext(`(() => { const ${ignoredSelector};\n${gestureGuard}\nreturn isMessageSwipeGesture; })()`, {
        $,
        power_user: { gestures },
        Popup: { util: { isPopupOpen: () => popupOpen } },
    });
    return decide({ target: { closest } });
}

const COMPOSER = '#send_form > #form_sheld > #sheld';
const REPLY = '.mes.last_mes > #chat > #sheld';

describe('message swipe gestures', () => {
    test.each([
        ['a button in the bottom chat bar actions row', '.fa-trash > .sb-bottom-chat-btn > #sb-bottom-chat-secondary-row.sb-bottom-chat-secondary-row > #sb-bottom-chat-bar > #form_sheld > #sheld'],
        ['the bottom chat bar itself', `#sb-bottom-chat-bar > ${COMPOSER}`],
        ['the composer tool rail', `#options_button > #leftSendForm > #nonQRFormItems > ${COMPOSER}`],
        ['the composer text box', `#send_textarea > ${COMPOSER}`],
    ])('a swipe over %s leaves the reply alone', (_name, path) => {
        expect(isMessageSwipe(path)).toBe(false);
    });

    test.each([
        ['a message', `.ch_name > .mes_block > ${REPLY}`],
        ['empty space beside the messages', '#chat > #sheld'],
    ])('a swipe over %s still changes the reply', (_name, path) => {
        expect(isMessageSwipe(path)).toBe(true);
    });

    test.each([
        ['the group speaker bar', `#group_speaker_controls > ${COMPOSER}`],
        ['a panel outside the chat', '#right-nav-panel > body'],
    ])('a swipe over %s was already ignored and stays ignored', (_name, path) => {
        expect(isMessageSwipe(path)).toBe(false);
    });

    test('the gesture setting, open popups and edit mode still gate swipes over the messages', () => {
        expect(isMessageSwipe(REPLY)).toBe(true);
        expect(isMessageSwipe(REPLY, { gestures: false })).toBe(false);
        expect(isMessageSwipe(REPLY, { popupOpen: true })).toBe(false);
        expect(isMessageSwipe(REPLY, { editing: true })).toBe(false);
    });
});
