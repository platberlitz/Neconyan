/* global getComputedStyle */
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, contrastProblems, layoutProblems, press, screenshot, settle, useAccent, useStyle, useTheme } from './boxes-and-kitties-e2e-helpers.js';
import { FEEDS, STORY, openRoom } from './boxes-and-kitties-chatroom-e2e-fixture.js';
import { CHATROOM_BUILTIN_STYLES } from '../public/scripts/extensions/in-chat-agents/companion/chatroom-styles.js';
import { emptyRoom, writeRoom } from '../src/boxes-and-kitties/store/chatroom.js';
import { campaignDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';

// The Chatroom's nine looks at 393x852 with touch and at 1280x900, against the mock provider: one saved room with a feed
// in each, and a style picked in play, with the room's files fetched only when its page is opened.

const TEXT = ['name', 'label', 'to', 'by', 'text', 'text .bk-room-quote', 'event', 'lead', 'share', 'option span', 'face'].map(name => `.bk-room-${name}`);


for (const device of ['phone', 'desktop']) {
    const phone = device === 'phone';

    test(`all nine Chatroom looks read well on ${device}`, async ({ app }, info) => {
        test.setTimeout(420000);
        const { page, id, call, tab, room } = await openRoom(app, phone);
        await call('PUT', `/campaigns/${id}/chatroom`, { revision: 0, enabled: true });
        const styles = CHATROOM_BUILTIN_STYLES.map(style => style.id);
        writeRoom(campaignDir(featureRoot(path.join(app.dataRoot, 'default-user')), id), {
            ...emptyRoom(), enabled: true, feeds: styles.map((style, at) => ({ turn: at + 1, style, look: style, rows: FEEDS[style], createdAt: null })),
        });
        await page.goto(`/boxes-and-kitties?campaign=${id}`);
        await expect(tab).toBeVisible({ timeout: 60000 });
        await press(page, tab, phone);
        await expect(room.locator('.bk-room-feed')).toHaveCount(9);
        const names = styles.map(style => style.replace(/[^a-z0-9]+/g, '-'));
        const show = async name => {
            await room.locator('.bk-room-log').evaluate((node, look) => { node.scrollTop += node.querySelector(`[data-bk-room-style='${look}']`).getBoundingClientRect().top - node.getBoundingClientRect().top; }, name);
            await settle(page);
        };
        for (const name of names) {
            const feed = room.locator(`[data-bk-room-style='${name}']`);
            await show(name);
            await expect(feed.locator('[data-bk-row=\'you\']')).toContainText('I only touched the bell once.');
            await screenshot(page, info, `after-${device}-chatroom-look-${name}`);
        }
        expect(await layoutProblems(page)).toEqual([]);
        // Nothing runs out of its feed or gets too narrow to read, down to a 360px phone.
        for (const width of phone ? [393, 360] : [1280]) {
            await page.setViewportSize({ width, height: phone ? 852 : 900 });
            await settle(page);
            const bad = await room.locator('.bk-room-feed').evaluateAll(feeds => feeds.flatMap(feed => {
                const box = feed.getBoundingClientRect();
                return [...feed.querySelectorAll('.bk-room-post, .bk-room-event, .bk-room-text')].filter(node => {
                    const rect = node.getBoundingClientRect();
                    return rect.right > box.right + 1 || rect.left < box.left - 1 || node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== 'inline';
                }).map(node => `${feed.dataset.bkRoomStyle} ${node.className}`);
            }));
            expect(bad, `${width}px`).toEqual([]);
            // A label the page adds, such as 'Breaking', is never broken in the middle of a word.
            const broken = await room.locator('.bk-room-lead').evaluateAll(nodes => nodes.filter(node => {
                const words = node.ownerDocument.createRange();
                words.selectNodeContents(node);
                return new Set([...words.getClientRects()].map(rect => Math.round(rect.top))).size > 1 && !/\s/.test(node.textContent.trim());
            }).map(node => node.textContent));
            expect(broken, `${width}px`).toEqual([]);
            const deepest = await room.locator('[data-bk-depth=\'3\'] .bk-room-text').evaluate(node => node.getBoundingClientRect().width);
            expect(deepest, `${width}px`).toBeGreaterThan(200);
        }
        if (phone) await page.setViewportSize({ width: 393, height: 852 });
        for (const theme of ['Neconyan Calico', 'Neconyan Calico Dark']) {
            for (const [accent, rgba] of [['default', null], ['pale', 'rgba(110,231,183,1)'], ['dark', 'rgba(126,34,206,1)']]) {
                await useTheme(page, theme);
                if (rgba) await useAccent(page, rgba);
                await settle(page);
                expect(await contrastProblems(page, { text: names.flatMap(name => TEXT.map(part => `[data-bk-room-style='${name}'] ${part}`)) }), `${theme}, ${accent} accent`).toEqual([]);
                if (!rgba) continue;
                for (const name of ['reddit', 'thread-board-4chan']) {
                    await show(name);
                    await screenshot(page, info, `after-${device}-chatroom-look-${name}-${accent}-${theme.endsWith('Dark') ? 'dark' : 'light'}`);
                }
            }
        }
        await useStyle(page, 'windows-98');
        for (const theme of ['Neconyan Calico', 'Neconyan Calico Dark']) {
            await useTheme(page, theme);
            await settle(page);
            const text = names.flatMap(name => TEXT.map(part => `[data-bk-room-style='${name}'] ${part}`));
            expect(await contrastProblems(page, { text }), `Windows 98, ${theme}`).toEqual([]);
        }
    });

    test(`a style picked in play decides the next feed, and the room loads only when opened, on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const { page, id, call, tab, room } = await openRoom(app, phone);
        const files = [];
        const lazy = /\/(?:table-chatroom|room-feed)\.js|\/builder\/room\.js|-chatroom\.css/;
        page.on('request', request => { if (lazy.test(request.url())) files.push(new URL(request.url()).pathname.split('/').pop()); });
        app.provider.mode.reply = body => {
            const isRoom = JSON.stringify(body.messages ?? '').includes('Run a live audience chatroom');
            return { choices: [{ message: { role: 'assistant', content: isRoom ? `chatroom-style|mixed\n${FEEDS.reddit.slice(0, -1).join('\n')}\nchatroom-end` : STORY } }] };
        };
        const play = async () => {
            const { state } = await call('GET', `/campaigns/${id}`);
            await call('POST', `/campaigns/${id}/choose`, { seq: state.seq, choiceId: state.choices.offered.find(choice => choice.risk !== 'deadly').id });
            await expect.poll(async () => (await call('GET', `/campaigns/${id}/chatroom`)).feeds.at(-1)?.turn ?? 0, { timeout: 60000 }).toBe(state.turn);
        };
        // From a fresh start: at the table with the room off, then on with its tab showing, nothing of it is fetched.
        await page.goto(`/boxes-and-kitties?campaign=${id}`);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
        await expect(tab).toBeHidden();
        expect(files).toEqual([]);
        await call('PUT', `/campaigns/${id}/chatroom`, { revision: 0, enabled: true });
        await expect(tab).toBeVisible();
        expect(files).toEqual([]);
        await press(page, tab, phone);
        await expect(room.locator('.bk-room-style')).toBeVisible();
        expect(files.sort()).toEqual(['neconyan-boxes-and-kitties-chatroom.css', 'room-feed.js', 'table-chatroom.js']);
        await play();
        const feeds = room.locator('.bk-room-feed');
        await expect(feeds).toHaveCount(1, { timeout: 30000 });
        await room.locator('.bk-room-style').selectOption('reddit');
        await expect.poll(async () => (await call('GET', `/campaigns/${id}/chatroom`)).style).toBe('reddit');
        await play();
        await expect(feeds).toHaveCount(2, { timeout: 30000 });
        await expect(feeds.nth(0)).toHaveAttribute('data-bk-room-style', 'in-world');
        await expect(feeds.nth(1)).toHaveAttribute('data-bk-room-style', 'reddit');
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-chatroom-style-picked`);
    });
}
