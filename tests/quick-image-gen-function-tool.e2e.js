/* global document, window */
import path from 'node:path';
import zlib from 'node:zlib';
import { expect } from '@playwright/test';
import { send, test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(180000);

const SHOTS = process.env.QIG_TOOL_SCREENSHOTS || '';
const PICTURE = 'Nova holding up a charcoal sketch of the harbour at dusk';
const REPLY = 'She turns the sketchbook round so you can see it.';

/** A small striped PNG: Quick Image Gen rejects 1x1 and blank pictures in the browser. */
function stripedPng(size = 160) {
    const chunk = (type, data) => {
        const length = Buffer.alloc(4);
        length.writeUInt32BE(data.length);
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type), data])));
        return Buffer.concat([length, Buffer.from(type), data, crc]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(size, 0);
    header.writeUInt32BE(size, 4);
    header.set([8, 2, 0, 0, 0], 8);
    const rows = [];
    for (let y = 0; y < size; y++) {
        rows.push(0);
        for (let x = 0; x < size; x++) rows.push(x * 15, y * 15, (x + y) % 2 ? 200 : 40);
    }
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
        chunk('IDAT', zlib.deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]);
}

function shot(page, name) {
    return SHOTS ? page.screenshot({ path: path.join(SHOTS, `${name}.png`) }) : null;
}

/** Asks for one picture the first time the tool is offered, then answers in words. */
function toolProvider(app) {
    app.provider.mode.reply = body => {
        const offered = (body.tools || []).some(tool => tool.function?.name === 'generate_image');
        const answered = (body.messages || []).some(message => message.role === 'tool');
        if (offered && !answered) {
            return { choices: [{ index: 0, message: { role: 'assistant', content: '', tool_calls: [{ id: 'call-picture', type: 'function',
                function: { name: 'generate_image', arguments: JSON.stringify({ prompt: PICTURE }) } }] }, finish_reason: 'tool_calls' }] };
        }
        return { choices: [{ index: 0, message: { role: 'assistant', content: REPLY }, finish_reason: 'stop' }] };
    };
}

async function toolAccount(app, { phone = false, qig = {}, power = {}, settings = {} } = {}) {
    const images = await app.images();
    images.mode.reply = { images: [stripedPng().toString('base64')] };
    toolProvider(app);
    const account = await app.account({ phone, activeConnection: true, settings, configureSettings(saved) {
        saved.oai_settings.function_calling = true;
        Object.assign(saved.power_user, power);
        saved.extension_settings['quick-image-gen'] = { provider: 'local', localUrl: images.url.replace(/\/v1$/, ''),
            localType: 'stable-diffusion', a1111Model: 'nova.safetensors', sampler: 'euler_a', setupWizardSeen: true,
            functionTool: true, ...qig };
    } });
    return { account, images };
}

async function openChat(account) {
    const page = await account.open({ workspace: false });
    page.consoleLines = [];
    page.on('console', message => { if (['error', 'warning'].includes(message.type()) || /tool|qig|image/i.test(message.text())) page.consoleLines.push(`${message.type()}: ${message.text()}`.slice(0, 400)); });
    await page.addLocatorHandler(page.locator('#qig-setup-wizard'), async () => {
        await page.evaluate(() => document.querySelector('#qig-setup-wizard')?.remove());
    });
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, account.avatar);
    return page;
}

async function chatState(page) {
    return page.evaluate(async () => (await import('/script.js')).chat.map(message => ({
        mes: message.mes, is_user: message.is_user, is_system: message.is_system,
        media: message.extra?.media || [], tool: Boolean(message.extra?.tool_invocations),
    })));
}

for (const phone of [false, true]) {
    const viewport = phone ? 'phone' : 'desktop';

    test(`${viewport} Quick Image Gen offers Let the AI generate images in its Automation tab`, async ({ app }) => {
        const { account } = await toolAccount(app, { phone, qig: { functionTool: false } });
        const page = await account.open({ workspace: false });
        await page.evaluate(() => window.NeconyanShell.openTab('right', 'extensions'));
        await page.waitForFunction(() => window.NeconyanExtensions && document.querySelector('#qig-settings'));
        await page.evaluate(() => window.NeconyanExtensions.focusUnit('Quick Image Gen'));
        await expect(page.locator('#qig-settings')).toBeVisible();
        await page.locator('#qig-tab-automation').click();
        const toggle = page.locator('#qig-function-tool');
        const label = page.locator('label').filter({ has: toggle });
        await expect(label).toContainText('Let the AI generate images');
        await expect(toggle).not.toBeChecked();
        await label.scrollIntoViewIfNeeded();
        await shot(page, `${viewport}-settings-off`);
        await label.click();
        await expect(toggle).toBeChecked();
        await expect.poll(() => page.evaluate(async () => (await import('/scripts/extensions.js')).extension_settings['quick-image-gen'].functionTool)).toBe(true);
        const box = await label.boundingBox();
        expect(box.height).toBeGreaterThanOrEqual(phone ? 24 : 16);
        await shot(page, `${viewport}-settings-on`);
    });

    test(`${viewport} a browser Roleplay reply sends the picture the model asked for`, async ({ app }) => {
        const { account, images } = await toolAccount(app, { phone });
        const page = await openChat(account);
        await page.locator('#send_textarea').fill('Can I see what you drew?');
        await page.locator('#send_textarea').press('Enter');
        try {
            await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text')).toHaveText(REPLY, { timeout: 60000 });
        } catch (error) {
            throw new Error(error.message + '\n' + JSON.stringify({ console: page.consoleLines, images: images.calls.length,
                calls: app.provider.calls.map(call => ({ url: call.url, stream: call.stream, tools: (call.tools || []).map(tool => tool.function?.name) })) }, null, 1));
        }
        const chat = await chatState(page);
        const picture = chat.find(message => message.media.length);
        expect(picture, JSON.stringify(chat)).toBeTruthy();
        expect(picture.media[0]).toMatchObject({ type: 'image', source: 'generated' });
        expect(chat.indexOf(picture)).toBeLessThan(chat.length - 1);
        expect(chat.some(message => message.tool)).toBe(true);
        expect(images.calls.length).toBe(1);
        expect(images.calls[0].body.prompt).toContain('charcoal sketch of the harbour');
        const followUp = app.provider.calls.find(call => (call.messages || []).some(message => message.role === 'tool'));
        expect(JSON.stringify(followUp.messages)).toContain('picture is now shown in the chat');
        await expect(page.locator('#chat .mes[mesid] .mes_img_container img, #chat .mes[mesid] img.mes_img').first()).toBeVisible();
        await page.locator('#chat .mes[mesid]').last().scrollIntoViewIfNeeded();
        await shot(page, `${viewport}-roleplay-browser`);
    });
}

test('desktop Review before generating opens for a browser tool picture', async ({ app }) => {
    const { account, images } = await toolAccount(app, { qig: { reviewBeforeGenerate: true } });
    const page = await openChat(account);
    await page.locator('#send_textarea').fill('Draw it for me?');
    await page.locator('#send_textarea').press('Enter');
    const positive = page.locator('#qig-review-positive');
    await expect(positive).toBeVisible({ timeout: 60000 });
    await expect(positive).toHaveValue(/charcoal sketch of the harbour/);
    expect(images.calls.length).toBe(0);
    await shot(page, 'desktop-roleplay-review');
    await page.locator('#qig-review-primary').click();
    await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text')).toHaveText(REPLY, { timeout: 60000 });
    expect(images.calls.length).toBe(1);
    expect((await chatState(page)).some(message => message.media.length)).toBe(true);
});

test('desktop a server Roleplay reply carries the tool picture inline', async ({ app }) => {
    const { account, images } = await toolAccount(app, { qig: { reviewBeforeGenerate: true }, power: { reply_generation_location: 'server' } });
    const page = await openChat(account);
    const submissions = [];
    page.on('request', request => { if (request.url().endsWith('/api/roleplay/workflow/submit')) submissions.push(request.url()); });
    await page.locator('#send_textarea').fill('Can I see what you drew?');
    await page.locator('#send_textarea').press('Enter');
    await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text')).toContainText(REPLY, { timeout: 90000 });
    await expect.poll(async () => (await chatState(page)).at(-1).media.length, { timeout: 30000 }).toBe(1);
    const last = (await chatState(page)).at(-1);
    expect(last.media[0].url).toMatch(/^\/user\/images\//);
    expect(last.media[0].source).toBe('generated');
    expect(submissions.length).toBeGreaterThan(0);
    expect(images.calls.length).toBe(1);
    expect(app.provider.calls.some(call => (call.tools || []).some(tool => tool.function?.name === 'generate_image'))).toBe(true);
    const picture = await account.context.request.get(last.media[0].url);
    expect(picture.ok()).toBe(true);
    await expect(page.locator('#chat .mes[mesid]').last().locator('img').first()).toBeVisible();
    await shot(page, 'desktop-roleplay-server');
});

for (const phone of [false, true]) {
    const viewport = phone ? 'phone' : 'desktop';
    test(`${viewport} a Conversation reply posts the tool picture after its text`, async ({ app }) => {
        const { account, images } = await toolAccount(app, { phone });
        const page = await account.open();
        const submitted = await send(page, 'Show me what you drew?');
        await account.settled(submitted.job.id);
        const messages = (await account.branch()).messages;
        const pictures = messages.filter(message => message.extra?.conversation_mode_image);
        expect(pictures, JSON.stringify(messages.map(message => [message.role, message.mes]))).toHaveLength(1);
        expect(pictures[0].extra.image_url).toMatch(/^\/user\/images\//);
        expect(pictures[0].extra.image_prompt).toContain('charcoal sketch of the harbour');
        const textIndex = messages.findIndex(message => message.mes?.includes('sketchbook round'));
        expect(textIndex).toBeGreaterThan(-1);
        expect(messages.indexOf(pictures[0])).toBeGreaterThan(textIndex);
        expect(images.calls.length).toBe(1);
        const picture = page.locator(`.sb-conversation-message[data-message-id="${pictures[0].id}"] img[src^="/user/images/"]`);
        await expect(picture).toBeVisible({ timeout: 30000 });
        await picture.scrollIntoViewIfNeeded();
        await shot(page, `${viewport}-conversation`);
    });
}
