/* global getComputedStyle */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { layoutProblems, press, settle, useStyle } from './boxes-and-kitties-e2e-helpers.js';
import { FEEDS, STORY, openRoom } from './boxes-and-kitties-chatroom-e2e-fixture.js';
import { CHATROOM_BUILTIN_STYLES } from '../public/scripts/extensions/in-chat-agents/companion/chatroom-styles.js';

// The Chatroom's reply box at 393x852 with touch and at 1280x900: one line tall while empty, as tall as its words up to
// 8rem, then scrolling inside, and one line again once sent or cleared, with an icon-only Send level with its last line.

const WRAPS = 'The dockers only post after midnight, and never about the bell, whatever the woman counting gulls may say. ';

for (const device of ['phone', 'desktop']) {
    const phone = device === 'phone';

    test(`the reply box starts on one line and grows with its words on ${device}`, async ({ app }) => {
        test.setTimeout(240000);
        const { page, call, id, room, tab } = await openRoom(app, phone);
        app.provider.mode.reply = body => {
            const isRoom = JSON.stringify(body.messages ?? '').includes('Run a live audience chatroom');
            return { choices: [{ message: { role: 'assistant', content: isRoom ? `chatroom-style|in-world\n${FEEDS['in-world'].slice(0, -1).join('\n')}\nchatroom-end` : STORY } }] };
        };
        const path = `/campaigns/${id}`;
        await call('PUT', `${path}/chatroom`, { revision: 0, enabled: true });
        const { state } = await call('GET', path);
        await call('POST', `${path}/choose`, { seq: state.seq, choiceId: state.choices.offered.find(choice => choice.risk !== 'deadly').id });
        await press(page, tab, phone);
        await expect(room.locator('.bk-room-feed')).toHaveCount(1, { timeout: 60000 });

        const box = room.getByLabel('Respond to the chatroom');
        const send = room.getByRole('button', { name: 'Send', exact: true });
        const measure = () => room.locator('.bk-room-write').evaluate(row => {
            const [input, button] = [row.querySelector('textarea'), row.querySelector('button')];
            const [a, b] = [input.getBoundingClientRect(), button.getBoundingClientRect()];
            return {
                height: Math.round(a.height), line: parseFloat(getComputedStyle(input).lineHeight),
                scrolls: input.scrollHeight > input.clientHeight + 1,
                level: Math.abs(a.bottom - b.bottom) <= 1, target: b.width >= 44 && b.height >= 44, apart: b.left >= a.right,
            };
        });
        const fits = { scrolls: false, level: true, target: true, apart: true };

        await settle(page);
        const empty = await measure();
        expect(empty).toMatchObject(fits);
        expect(empty.height).toBeGreaterThanOrEqual(44);
        expect(empty.height).toBeLessThan(empty.line * 2 + 12);
        await expect(send).toHaveText('');
        await expect(send).toHaveAttribute('title', 'Send');
        await expect(send.locator('i')).toBeVisible();
        await expect(send).toBeDisabled();

        await box.fill('Who rang it?');
        expect(await measure()).toEqual(empty);
        await expect(send).toBeEnabled();
        // New lines and wrapped words both make room, down to an empty last line.
        await box.fill('One\nTwo\n');
        const three = await measure();
        expect(three).toMatchObject(fits);
        expect(three.height).toBeGreaterThanOrEqual(Math.floor(empty.line * 3));
        await box.fill(WRAPS.trim());
        const wrapped = await measure();
        expect(wrapped).toMatchObject(fits);
        expect(wrapped.height).toBeGreaterThan(empty.height);
        expect(await layoutProblems(page)).toEqual([]);
        // The cap: the box stops at 8rem and scrolls inside.
        await box.fill(WRAPS.repeat(8));
        expect(await measure()).toMatchObject({ ...fits, height: 128, scrolls: true });
        expect(await layoutProblems(page)).toEqual([]);
        await box.fill('');
        expect(await measure()).toEqual(empty);

        // Every look keeps the same box, and no Shell Style cuts a wrapped line off.
        for (const style of CHATROOM_BUILTIN_STYLES.map(item => item.id)) {
            await room.locator('.bk-room-style').selectOption(style);
            await expect.poll(async () => (await call('GET', `${path}/chatroom`)).style).toBe(style);
            expect(await measure(), style).toEqual(empty);
        }
        await box.fill(WRAPS.trim());
        for (const style of ['windows-98', 'windows-xp', 'windows-aero', 'macos-minimal', 'clean-minimal', 'slate-flat', 'calico']) {
            await useStyle(page, style);
            await settle(page);
            expect(await measure(), style).toMatchObject(fits);
        }

        await press(page, send, phone);
        await expect(room.locator('.bk-room-post[data-bk-row=\'you\']').last()).toContainText('The dockers only post after midnight');
        await expect(box).toHaveValue('');
        expect((await measure()).height).toBe(empty.height);
    });
}
