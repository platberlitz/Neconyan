/* global document */
import { afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import { installMiniDom } from './boxes-and-kitties-mini-dom.js';
import { CHATROOM_BUILTIN_STYLES } from '../public/scripts/extensions/in-chat-agents/companion/chatroom-styles.js';

// The Chatroom's nine looks (components/room-feed.js): text only in every one, and what each platform adds around a post.

const mode = '../public/scripts/boxes-and-kitties/';
const read = file => fs.readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8');
const LOOKS = CHATROOM_BUILTIN_STYLES.map(style => style.id);
let roomFeed;

jest.unstable_mockModule('../public/scripts/dynamic-styles.js', () => ({ loadStylesheetAsync: async () => {} }));

beforeAll(async () => {
    installMiniDom();
    ({ roomFeed } = await import(`${mode}components/room-feed.js`));
});

afterEach(() => document.body.replaceChildren());

const feedOf = (look, rows, vote) => {
    const feed = roomFeed(look);
    for (const row of rows) feed.add(row, vote);
    return feed.node;
};

describe('the nine looks', () => {
    test('there is one for every platform, and each has its own rules', () => {
        const css = read('css/neconyan-boxes-and-kitties-chatroom.css');
        const names = LOOKS.map(look => feedOf(look, []).dataset.bkRoomStyle);
        expect(new Set(names).size).toBe(9);
        for (const name of names) expect({ name, rules: css.split(`[data-bk-room-style='${name}']`).length > 3 }).toEqual({ name, rules: true });
        // A look this version does not know is In-World, never an unstyled feed.
        expect(feedOf('custom:x', []).dataset.bkRoomStyle).toBe('in-world');
    });

    test.each(LOOKS)('%s draws every kind of row as plain characters', look => {
        const nasty = '<img src=x onerror=alert(1)> <b>loud</b> {{user}}';
        const picked = [];
        const node = feedOf(look, [
            { kind: 'post', name: '<i>Ada</i>', label: '<u>x</u>', tone: 42, text: `> ${nasty}\n${nasty}` },
            { kind: 'reply', name: 'Tam', label: '', tone: 150, to: '<i>Ada</i>', text: nasty },
            { kind: 'event', text: nasty },
            { kind: 'poll', name: 'Ada', question: nasty, options: [{ label: nasty, percent: 70 }, { label: 'Tam', percent: 30 }] },
            { kind: 'you', name: 'Pip', text: nasty },
        ], label => picked.push(label));
        for (const tag of ['img', 'b', 'i', 'u']) expect(node.querySelectorAll(tag)).toHaveLength(0);
        expect(node.querySelectorAll('.bk-room-post')).toHaveLength(4);
        expect(node.textContent.split(nasty)).toHaveLength(8);
        expect(node.querySelector('[data-bk-row="reply"] .bk-room-target').textContent).toBe('<i>Ada</i>');
        node.querySelector('button.bk-room-option').click();
        expect(picked).toEqual([nasty]);
        expect(node.querySelectorAll('button')).toHaveLength(2);
        expect(feedOf(look, [{ kind: 'poll', name: 'A', question: 'Q', options: [{ label: 'x', percent: 1 }] }]).querySelectorAll('button')).toHaveLength(0);
    });

    test('each platform adds what its prompt leaves to the page', () => {
        const reply = { kind: 'reply', name: 'tam', label: '12 points', tone: 42, to: 'ada', text: 'No.' };
        const event = { kind: 'event', text: 'The bell rings' };
        const says = (look, row) => feedOf(look, [row]).textContent;
        expect(says('reddit', reply)).toBe('u/tam12 pointsReplying to u/adaNo.');
        expect(says('reddit', event)).toBe('Pinned by mods The bell rings');
        expect(says('newsroom', event)).toBe('Breaking The bell rings');
        expect(says('newsroom', { kind: 'event', text: 'BREAKING: the bell' })).toBe('BREAKING: the bell');
        expect(says('twitter/x', event)).toBe('Trending The bell rings');
        expect(says('twitter/x', { kind: 'event', text: 'Community Note: it rang' })).toBe('Community Note: it rang');
        expect(says('twitter/x', reply)).toBe('Ttam12 pointsReplying to @adaNo.');
        expect(says('discord/twitch', reply)).toBe('12 pointstam@adaNo.');
        expect(says('thread-board/4chan', { ...reply, name: 'Anonymous', label: '84920112', to: '84920111' })).toBe('AnonymousNo. 84920112>>84920111No.');
        expect(says('mixed', event)).toBe('The bell rings');
        expect(feedOf('infomercial', [{ ...reply, label: 'FINE PRINT' }]).querySelector('.bk-room-post').dataset.bkFine).toBe('true');
        expect(says('mixed', { kind: 'you', name: 'You', text: 'Hi' })).toBe('YouHi');
    });

    test('Reddit nests a reply under what it answers, three deep at most; other looks keep the order', () => {
        const row = (name, to) => ({ kind: to ? 'reply' : 'post', name, tone: 42, to, text: name });
        const rows = [row('a'), row('b'), row('c', 'a'), row('d', 'c'), row('e', 'd'), row('f', 'e'), row('g', 'a'), row('h', 'nobody')];
        const shown = look => feedOf(look, rows).children.map(node => `${node.querySelector('.bk-room-text').textContent}${node.dataset.bkDepth ?? 0}`);
        expect(shown('reddit')).toEqual(['a0', 'c1', 'd2', 'e3', 'f3', 'g1', 'b0', 'h0']);
        expect(shown('mixed')).toEqual(['a0', 'b0', 'c0', 'd0', 'e0', 'f0', 'g0', 'h0']);
    });
});
