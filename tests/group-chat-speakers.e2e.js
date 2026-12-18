/* global document, getComputedStyle, innerWidth, innerHeight, localStorage */
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { createSceneGroup, groupAccount, openSceneGroup, readSceneChat, sendSceneMessage, textReply } from './group-chat-fixture.js';

test.setTimeout(180000);

const germanRegenerate = 'Letzte Antwort als Adventure neu generieren';
const containsRect = (outer, inner) => inner.left >= outer.left - 1 && inner.right <= outer.right + 1
    && inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1;

async function installHeldSpeakerLocale(context, lang) {
    await context.addInitScript(locale => localStorage.setItem('language', locale), lang);
    if (lang !== 'de-de') return;
    const held = JSON.parse(await readFile(new URL('./fixtures/group-name-collisions-de.json', import.meta.url), 'utf8'));
    await context.route(/\/locales\/neconyan\/de-de\.json(?:\?|$)/, async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), ...held } });
    });
}

for (const { lang, phone, labelText, viewport, lines } of [
    { lang: 'de-de', phone: true, labelText: germanRegenerate, viewport: [393, 852], lines: 2 },
    { lang: 'en', phone: true, labelText: 'Regenerate last reply as Adventure', viewport: [393, 852], lines: 1 },
    { lang: 'de-de', phone: false, labelText: germanRegenerate, viewport: [1280, 900], lines: 2 },
]) {
    test(`M140 Regenerate label fits the speaker popup (${lang}, ${viewport.join('x')})`, async ({ app }, testInfo) => {
        const account = await app.account({ phone, activeConnection: true, configureSettings(saved) {
            saved.power_user.auto_swipe = false;
            saved.power_user.auto_continue = { enabled: false };
        } });
        await installHeldSpeakerLocale(account.context, lang);
        const name = 'Adventure';
        const created = await account.context.request.post('/api/characters/create', { headers: account.headers,
            data: { ch_name: name, description: 'A fellow adventurer.', first_mes: 'Hello from Adventure.' } });
        expect(created.ok()).toBe(true);
        const avatar = await created.text();
        const group = await createSceneGroup(account, { members: [account.avatar, avatar] });
        const page = await account.open({ workspace: false });
        await expect(page.locator('html')).toHaveAttribute('lang', lang);
        await openSceneGroup(page, group);
        app.provider.mode.reply = () => textReply('The door is still closed.');
        await sendSceneMessage(page, 'Check the door.');
        await expect.poll(async () => (await readSceneChat(page)).at(-1)?.mes, { timeout: 30000 }).toBe('The door is still closed.');
        await expect.poll(() => page.evaluate(async () => (await import('/scripts/group-chats.js')).is_group_generating)).toBe(false);
        const speaker = page.locator(`.group_speaker_avatar[data-avatar=${JSON.stringify(avatar)}]`);
        await speaker.press('Shift+F10');
        const popup = page.locator('dialog.popup[open]').filter({ has: page.locator('.group_speaker_memory') });
        const action = popup.locator('.popup-controls > div[data-result="6"]');
        const label = action.locator(':scope > span');
        await expect(label).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        const geometry = await action.evaluate(button => {
            const rect = element => element.getBoundingClientRect().toJSON();
            const label = button.querySelector(':scope > span');
            const range = document.createRange();
            range.selectNodeContents(label);
            const style = getComputedStyle(label);
            return {
                viewport: [innerWidth, innerHeight],
                overlay: rect(button.closest('dialog')),
                action: rect(button),
                label: rect(label),
                labelScrollWidth: label.scrollWidth,
                labelClientWidth: label.clientWidth,
                lineHeight: Number.parseFloat(style.lineHeight),
                lines: [...range.getClientRects()].map(line => line.toJSON()),
                whiteSpace: style.whiteSpace,
                textOverflow: style.textOverflow,
                overflowWrap: style.overflowWrap,
                siblings: [...button.parentElement.children].filter(control => control !== button && control.getClientRects().length)
                    .map(control => ({ result: control.dataset.result, text: control.textContent, rect: rect(control) })),
            };
        });
        await testInfo.attach('speaker-popup-geometry', { body: JSON.stringify(geometry, null, 2), contentType: 'application/json' });
        await testInfo.attach('speaker-popup', { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
        await expect(label).toHaveText(labelText);
        expect(geometry.viewport).toEqual(viewport);
        expect(new Set(geometry.lines.map(line => line.top)).size).toBe(lines);
        expect(containsRect(geometry.overlay, geometry.action)).toBe(true);
        expect(geometry.labelScrollWidth).toBeLessThanOrEqual(geometry.labelClientWidth + 1);
        // Range rectangles include the font's vertical metrics, which can extend past its CSS line box.
        expect(geometry.label.height + 1).toBeGreaterThanOrEqual(lines * geometry.lineHeight);
        for (const line of geometry.lines) {
            expect(containsRect(geometry.action, line)).toBe(true);
            expect(line.left).toBeGreaterThanOrEqual(geometry.label.left - 1);
            expect(line.right).toBeLessThanOrEqual(geometry.label.right + 1);
        }
        expect(geometry.action.height).toBeGreaterThanOrEqual(40);
        expect(geometry.siblings.find(sibling => sibling.result === '5').rect.width).toBeGreaterThanOrEqual(geometry.action.width);

        app.provider.mode.reply = () => textReply('Adventure examines the door.');
        await action.click();
        await expect.poll(async () => (await readSceneChat(page)).at(-1), { timeout: 30000 })
            .toMatchObject({ name, original_avatar: avatar, mes: 'Adventure examines the door.', swipe_id: 1 });
    });
}

test('the speaker menu regenerates as another member and each swipe keeps its name and avatar', async ({ app }) => {
    const account = await groupAccount(app);
    const group = await createSceneGroup(account);
    const page = await account.open({ workspace: false });
    await openSceneGroup(page, group);
    await expect(page.locator('#group_next_up')).toContainText('Scene Kit');
    await expect(page.locator('.group_speaker_avatar.is-next-up')).toHaveText('Scene Kit');
    app.provider.mode.reply = () => textReply('Kit opens the door.');
    await sendSceneMessage(page, 'Kit, open the door.');
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/group-chats.js')).is_group_generating), { timeout: 30000 }).toBe(false);
    await expect(page.locator('#chat .mes_text').last()).toContainText('Kit opens the door.', { timeout: 30000 });
    app.provider.mode.reply = () => textReply('Mira asks Scene Kit about the lock.');
    await page.locator('.group_speaker_avatar').filter({ hasText: 'Scene Mira' }).click({ button: 'right' });
    await page.getByText('Regenerate last reply as Scene Mira', { exact: true }).click();
    await expect.poll(async () => (await readSceneChat(page)).at(-1)?.mes, { timeout: 30000 }).toBe('Mira asks Scene Kit about the lock.');
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/group-chats.js')).is_group_generating), { timeout: 30000 }).toBe(false);
    expect((await readSceneChat(page)).at(-1)).toMatchObject({ name: 'Scene Mira', original_avatar: group.members[1], swipe_id: 1 });
    await page.evaluate(async () => { const core = await import('/script.js'); await core.swipe(null, 'left', { forceSwipeId: 0, forceDuration: 0 }); });
    expect((await readSceneChat(page)).at(-1)).toMatchObject({ name: 'Scene Kit', original_avatar: group.members[0], mes: 'Kit opens the door.' });
    await expect(page.locator('#chat .mes').last().locator('.name_text').first()).toHaveText('Scene Kit');
    await page.evaluate(async () => { const core = await import('/script.js'); await core.swipe(null, 'right', { forceSwipeId: 1, forceDuration: 0 }); });
    await expect(page.locator('#chat .mes').last().locator('.name_text').first()).toHaveText('Scene Mira');
    app.provider.mode.reply = () => textReply('Mira examines it again.');
    await page.evaluate(async () => { const core = await import('/script.js'); await core.swipe(null, 'right', { forceSwipeId: 2, forceDuration: 0 }); });
    await expect.poll(async () => (await readSceneChat(page)).at(-1)?.mes, { timeout: 30000 }).toBe('Mira examines it again.');
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/group-chats.js')).is_group_generating), { timeout: 30000 }).toBe(false);
    expect((await readSceneChat(page)).at(-1)).toMatchObject({ name: 'Scene Mira', original_avatar: group.members[1], swipe_id: 2 });
    await page.locator('#send_textarea').fill('Everyone, I am still drafting this.');
    app.provider.mode.reply = () => textReply('Mira waits while you draft.');
    await page.evaluate(async () => { const core = await import('/script.js'); await core.swipe(null, 'right', { forceSwipeId: 3, forceDuration: 0 }); });
    await expect.poll(async () => (await readSceneChat(page)).at(-1)?.mes, { timeout: 30000 }).toBe('Mira waits while you draft.');
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/group-chats.js')).is_group_generating), { timeout: 30000 }).toBe(false);
    expect((await readSceneChat(page)).at(-1)).toMatchObject({ name: 'Scene Mira', original_avatar: group.members[1], swipe_id: 3 });
    await expect(page.locator('#send_textarea')).toHaveValue('Everyone, I am still drafting this.');
    await page.locator('#send_textarea').fill('');
    await page.evaluate(async () => { const core = await import('/script.js'); await core.swipe(null, 'left', { forceSwipeId: 1, forceDuration: 0 }); });
    await expect.poll(() => page.evaluate(async () => (await import('/script.js')).flushPendingChatSaves({ silent: true }))).toBe(true);
    await page.reload();
    await expect(page.locator('body')).toHaveClass(/neconyan-rail-ready/, { timeout: 60000 });
    await openSceneGroup(page, group);
    expect((await readSceneChat(page)).at(-1)).toMatchObject({ name: 'Scene Mira', original_avatar: group.members[1], swipe_id: 1 });
    await page.locator('.group_speaker_avatar').filter({ hasText: 'Scene Mira' }).click({ button: 'right' });
    await page.getByRole('button', { name: 'Mute', exact: true }).click();
    // Muted members stay on the rail, greyed out, so they can be unmuted from there.
    await expect(page.locator('.group_speaker_avatar').filter({ hasText: 'Scene Mira' })).toHaveClass(/\bis-muted\b/);
    await page.locator('#group_scene_open').click();
    await page.locator('.group_scene_member').filter({ hasText: 'Scene Mira' }).click({ button: 'right' });
    await page.getByRole('button', { name: 'Unmute', exact: true }).click();
    await expect(page.locator('.group_speaker_avatar').filter({ hasText: 'Scene Mira' })).not.toHaveClass(/\bis-muted\b/);
});
