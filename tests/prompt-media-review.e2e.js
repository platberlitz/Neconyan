/* global window */
import { expect } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from './neconyan-conversation-durable-fixture.js';
import { checkImageControlContrast } from './scratchpad-image-contrast-helpers.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');

for (const phone of [false, true]) test(`${phone ? 'phone' : 'desktop'} compatible preview and replacement save the current image choice`, async ({ app }, testInfo) => {
    test.setTimeout(180000);
    const account = await app.account({ phone });
    const page = await account.open({ workspace: false });
    await page.evaluate(async ({ avatar, url }) => {
        const core = await import('/script.js');
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        await core.selectCharacterById(context.characters.findIndex(char => char.avatar === avatar), { switchMenu: false });
        core.chat.push({ name: 'User', is_user: true, is_system: false, mes: 'Keep my message.', extra: {
            media: [{ type: 'image', url, title: 'An image for review' }],
        } });
        if (!await core.saveChatConditional()) throw new Error('Fixture chat was not saved.');
        void (await import('/scripts/prompt-media-ui.js')).showPromptMediaReview();
    }, { avatar: account.avatar, url: `data:image/png;base64,${png.toString('base64')}` });
    const panel = page.locator('#prompt-media-review');
    const choice = panel.getByRole('combobox', { name: 'What the model receives from this image' });
    await expect(choice).toHaveValue('include');
    const bounds = await panel.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(phone ? 393 : 1280);
    await choice.selectOption('display-only');
    await panel.getByRole('button', { name: 'Prepare a converted copy', exact: true }).click();
    const preview = page.locator('dialog').filter({ has: page.getByRole('heading', { name: 'Save this compatible copy?' }) });
    await expect(preview.getByAltText('Prepared compatible copy')).toBeVisible();
    const materialised = page.waitForResponse(response => response.url().endsWith('/images/materialise'));
    await preview.getByRole('button', { name: 'Save copy', exact: true }).click();
    expect((await materialised).ok()).toBe(true);
    await expect(panel.getByRole('button', { name: 'Save choice', exact: true })).toBeEnabled();
    await fs.mkdir('../screenshots', { recursive: true });
    await page.screenshot({ path: `../screenshots/pr-185-${phone ? 'phone' : 'desktop'}-${process.env.NECONYAN_REVIEW_SCREENSHOT_STAGE ?? 'after'}.png` });
    await expect(choice).toHaveValue('display-only');

    await choice.selectOption('caption');
    await panel.getByRole('textbox', { name: 'Type the description the model receives' }).fill('A reviewed red square.');
    await panel.locator('input[type="file"]').setInputFiles({ name: 'replacement.png', mimeType: 'image/png', buffer: png });
    await expect(preview.getByAltText('Prepared compatible copy')).toBeVisible();
    const replacement = page.waitForResponse(response => response.url().endsWith('/images/materialise'));
    await preview.getByRole('button', { name: 'Save copy', exact: true }).click();
    expect((await replacement).ok()).toBe(true);
    await expect(panel.getByRole('button', { name: 'Save choice', exact: true })).toBeEnabled();
    await expect(choice).toHaveValue('caption');
    await expect(panel.getByRole('textbox', { name: 'Type the description the model receives' })).toHaveValue('A reviewed red square.');
    const saved = await page.evaluate(async () => (await import('/script.js')).chat.at(-1));
    expect(saved.mes).toBe('Keep my message.');
    expect(saved.extra.media[0].neconyan_prompt).toMatchObject({ mode: 'caption', caption: { source: 'custom', text: 'A reviewed red square.' } });
    expect(saved.extra.media[0].url).toBe(`data:image/png;base64,${png.toString('base64')}`);
    await choice.selectOption('detach');
    await panel.getByRole('button', { name: 'Prepare a converted copy', exact: true }).click();
    await expect(panel.getByRole('status')).toContainText('To remove the image, use Save choice');
    await expect(preview).toHaveCount(0);
    expect(await page.evaluate(async () => (await import('/script.js')).chat.at(-1).extra.media.length)).toBe(1);
    const contrast = await checkImageControlContrast(page, ['#prompt-media-review fieldset button'], phone);
    await testInfo.attach('image-choice-contrast', { body: JSON.stringify(contrast, null, 2), contentType: 'application/json' });
});

test('opening legacy attachments keeps their descriptions subject to the image choice', async ({ app }) => {
    const account = await app.account();
    const page = await account.open({ workspace: false });
    const result = await page.evaluate(async () => {
        const { ensureMessageMediaIsArray } = await import('/script.js');
        const { createPromptMediaContext, selectPromptMedia, promptMediaText } = await import('/scripts/prompt-media-policy.js');
        const { promptAttachmentHash } = await import('/scripts/prompt-media-client.js');
        const context = createPromptMediaContext({ power_user: { neconyan_prompt_media: { version: 1, images: 'display-only' } } });
        const messages = [
            { mes: 'Authored text', extra: { image: '/user/images/legacy.png', title: 'Legacy image description', append_title: true } },
            { mes: 'Gallery text', extra: { image: '/user/images/second.png', image_swipes: ['/user/images/first.png', '/user/images/second.png'], title: 'Gallery image description', append_title: true } },
            { mes: 'Modern text', extra: { media: [{ type: 'image', url: '/user/images/modern.png' }], title: 'Authored message title', append_title: true } },
        ];
        for (const message of messages) ensureMessageMediaIsArray(message);
        const projection = selectPromptMedia([{}, ...messages], context, { hash: promptAttachmentHash });
        return { messages: JSON.parse(JSON.stringify(messages)), prompt: projection.records.slice(1).map((message, index) => ({
            text: promptMediaText(message, index, projection), appendTitle: Boolean(message.extra.append_title),
        })) };
    });
    expect(result.messages[0].extra.media[0].title).toBe('Legacy image description');
    expect(result.messages[1].extra.media.map(item => item.title)).toEqual(['Gallery image description', 'Gallery image description']);
    expect(result.messages[1].extra.media_index).toBe(1);
    expect(result.prompt).toEqual([
        { text: 'Authored text', appendTitle: false },
        { text: 'Gallery text', appendTitle: false },
        { text: 'Modern text', appendTitle: true },
    ]);
});

test('duplicate image repairs show the exact translated status once', async ({ app }) => {
    const account = await app.account();
    const page = await account.open({ workspace: false });
    const choices = 'This repair ID already has different choices.';
    const savedInputs = 'This repair already has different saved inputs.';
    await page.evaluate(async ({ avatar, url, choices, savedInputs }) => {
        const core = await import('/script.js');
        const { addLocaleData, getCurrentLocale } = await import('/scripts/i18n.js');
        addLocaleData(getCurrentLocale(), {
            [choices]: 'Fixture conflict: choices',
            [savedInputs]: 'Fixture conflict: saved inputs',
            'Fixture conflict: choices': 'This would be a second lookup.',
            'Fixture conflict: saved inputs': 'This would also be a second lookup.',
        });
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        await core.selectCharacterById(context.characters.findIndex(char => char.avatar === avatar), { switchMenu: false });
        core.chat.push({ name: 'User', is_user: true, is_system: false, mes: 'Keep this repair fixture.', extra: {
            media: [{ type: 'image', url, title: 'An image for review' }],
        } });
        if (!await core.saveChatConditional()) throw new Error('Fixture chat was not saved.');
        void (await import('/scripts/prompt-media-ui.js')).showPromptMediaReview();
    }, { avatar: account.avatar, url: `data:image/png;base64,${png.toString('base64')}`, choices, savedInputs });
    let firstKey;
    let mode = 'first';
    await page.route('**/api/roleplay/images/apply', async route => {
        const request = route.request().postDataJSON();
        if (mode === 'first') {
            firstKey = request.key;
            await route.continue();
        } else if (mode === 'reuse') {
            const response = await route.fetch({ postData: { ...request, key: firstKey } });
            await route.fulfill({ response });
        } else {
            // The defensive reservation guard has no ordinary UI route.
            await route.fulfill({ status: 409, json: { error: savedInputs, code: 'ROLEPLAY_IMAGE_RECOVERY' } });
        }
    });
    const panel = page.locator('#prompt-media-review');
    const choice = panel.getByRole('combobox', { name: 'What the model receives from this image' });
    const save = panel.getByRole('button', { name: 'Save choice', exact: true });
    const status = panel.getByRole('status');
    await choice.selectOption('display-only');
    await save.click();
    await expect(status).toHaveText('Saved. Change history keeps a backup of the chat from before this change: you can download it, or undo the change while the chat stays unchanged.');
    mode = 'reuse';
    await choice.selectOption('include');
    const conflict = page.waitForResponse(response => response.url().endsWith('/images/apply'));
    await save.click();
    const response = await conflict;
    expect(response.status()).toBe(409);
    expect(await response.json()).toEqual({ error: choices, code: 'ROLEPLAY_IMAGE_RECOVERY' });
    await expect(status).toHaveText('Fixture conflict: choices');
    await expect(status).toHaveAttribute('data-i18n-ignore', '');

    mode = 'mocked-reservation';
    await save.click();
    await expect(status).toHaveText('Fixture conflict: saved inputs');
    await expect(status).toHaveAttribute('data-i18n-ignore', '');
});

const confirmOk = page => page.locator('dialog.popup:not(:has(#prompt-media-review)) .popup-button-ok');
async function chatFiles(root) {
    const found = [];
    for (const entry of await fs.readdir(root, { withFileTypes: true, recursive: true })) {
        if (entry.isFile() && entry.name.endsWith('.jsonl')) found.push(path.join(entry.parentPath ?? entry.path, entry.name));
    }
    return found;
}

for (const phone of [false, true]) test(`${phone ? 'phone' : 'desktop'} a stale second window is told the change was already undone and loses Undo`, async ({ app }) => {
    test.setTimeout(240000);
    const account = await app.account({ phone });
    const pageA = await account.open({ workspace: false });
    await pageA.evaluate(async ({ avatar, url }) => {
        const core = await import('/script.js');
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        await core.selectCharacterById(context.characters.findIndex(char => char.avatar === avatar), { switchMenu: false });
        core.chat.push({ name: 'User', is_user: true, is_system: false, mes: 'Keep my message.', extra: { media: [{ type: 'image', url, title: 'An image for review' }] } });
        if (!await core.saveChatConditional()) throw new Error('Fixture chat was not saved.');
        void (await import('/scripts/prompt-media-ui.js')).showPromptMediaReview();
    }, { avatar: account.avatar, url: `data:image/png;base64,${png.toString('base64')}` });
    const panelA = pageA.locator('#prompt-media-review');
    await panelA.getByRole('combobox', { name: 'What the model receives from this image' }).selectOption('display-only');
    await panelA.getByRole('button', { name: 'Save choice', exact: true }).click();
    await expect(panelA.getByRole('status')).toContainText('Saved.');

    const pageB = await account.open({ workspace: false });
    await pageB.evaluate(async () => { void (await import('/scripts/prompt-media-ui.js')).showPromptMediaReview(); });
    const panelB = pageB.locator('#prompt-media-review');
    await panelB.getByRole('button', { name: 'Change history', exact: true }).click();
    await expect(panelB.getByRole('button', { name: 'Undo change', exact: true })).toHaveCount(1);

    await panelA.getByRole('button', { name: 'Change history', exact: true }).click();
    await panelA.getByRole('button', { name: 'Undo change', exact: true }).click();
    await confirmOk(pageA).click();
    await expect(panelA.getByRole('status')).toHaveText('Change undone.');

    const chatsRoot = path.join(app.dataRoot, 'default-user', 'chats');
    const files = await chatFiles(chatsRoot);
    expect(files).toHaveLength(1);
    const before = await fs.readFile(files[0]);
    await panelB.getByRole('button', { name: 'Undo change', exact: true }).click();
    await confirmOk(pageB).click();
    const statusB = panelB.getByRole('status');
    await expect(statusB).not.toHaveText(/Working|^$/);
    await fs.mkdir('../screenshots', { recursive: true });
    await pageB.screenshot({ path: `../screenshots/undo-twice-${phone ? 'phone' : 'desktop'}-${process.env.NECONYAN_REVIEW_SCREENSHOT_STAGE ?? 'after'}.png` });
    await expect(statusB).toHaveText('This change has already been undone.');
    expect(await fs.readFile(files[0])).toEqual(before);
    const rows = panelB.locator('fieldset');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).getByRole('button', { name: 'Undo change', exact: true })).toHaveCount(0);
    await expect(rows.nth(0).getByRole('button', { name: 'Download backup', exact: true })).toHaveCount(1);
    await expect(rows.nth(0).getByRole('button', { name: 'Delete backup', exact: true })).toHaveCount(1);
    await expect(rows.nth(1).getByRole('button', { name: 'Undo change', exact: true })).toHaveCount(1);
});
