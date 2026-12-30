/* global document, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { expect } from '@playwright/test';
import { send, test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(180000);

const SHOTS = process.env.QIG_TOOL_SCREENSHOTS || '';
const OPENER = 'I finished just as the light faded.';
const PLAN = 'Show the harbour drawing.';
const FINISH = 'Let the sketch speak for itself.';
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
function toolProvider(app, withProse = false) {
    app.provider.mode.reply = body => {
        const offered = (body.tools || []).some(tool => tool.function?.name === 'generate_image');
        const answered = (body.messages || []).some(message => message.role === 'tool');
        if (offered && !answered) {
            return { choices: [{ index: 0, message: { role: 'assistant', content: withProse ? OPENER : '', reasoning_content: withProse ? PLAN : '', tool_calls: [{ id: 'call-picture', type: 'function',
                function: { name: 'generate_image', arguments: JSON.stringify({ prompt: PICTURE }) } }] }, finish_reason: 'tool_calls' }] };
        }
        return { choices: [{ index: 0, message: { role: 'assistant', content: REPLY, reasoning_content: withProse ? FINISH : '' }, finish_reason: 'stop' }] };
    };
}

function enableTerminal(saved) {
    const extensions = saved.extension_settings;
    const terminal = 'third-party/Neconyan-Terminal-UI';
    extensions.bundledOptInProcessedExtensions = [...new Set([...(extensions.bundledOptInProcessedExtensions || []), terminal])];
    extensions.disabledExtensions = (extensions.disabledExtensions || []).filter(id => id !== terminal);
}

async function toolAccount(app, { phone = false, stream = false, terminal = false, qig = {}, power = {}, settings = {} } = {}) {
    const images = await app.images();
    images.mode.reply = { images: [stripedPng().toString('base64')] };
    toolProvider(app);
    const account = await app.account({ phone, activeConnection: true, settings, configureSettings(saved) {
        if (terminal) enableTerminal(saved);
        saved.oai_settings.function_calling = true;
        saved.oai_settings.stream_openai = stream;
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
        reasoning: message.extra?.reasoning,
    })));
}

async function chooseReplies(page, value) {
    await page.evaluate(() => window.NeconyanShell.openTab('right', 'settings'));
    await page.locator('.sb-settings-tab-btn[data-tab="advanced"]').click();
    const select = page.locator('#reply_generation_location');
    if (!(await select.isVisible())) await page.locator('#sb-reply-display-drawer > .inline-drawer-header').click();
    await expect(select).toBeVisible();
    const saved = page.waitForResponse(response => response.url().endsWith('/api/settings/save')
        && response.request().postDataJSON()?.power_user?.reply_generation_location === value);
    await select.selectOption(value);
    expect((await saved).ok()).toBe(true);
    await page.locator('#user-settings-block .sb-shell-close').click();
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

async function captureReply(page, name) {
    if (!SHOTS) return;
    await page.evaluate(() => document.fonts.ready);
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none !important; }' });
    const sample = await page.evaluate(async () => {
        const { chat } = await import('/script.js');
        const rows = Array.from(document.querySelectorAll('#chat > .mes[mesid], .sb-conversation-message[data-message-id]'), row => {
            const boxes = {};
            for (const selector of ['.mes', '.mes_block', '.mes_text', '.ch_name', '.mes_buttons', '.mes_reasoning_details', '.mes_img', '.tool-reply-steps', '.sb-conversation-message-text']) {
                const element = selector === '.mes' ? row : row.querySelector(selector);
                if (!element) continue;
                const { backgroundColor, border, padding, margin, display } = window.getComputedStyle(element);
                boxes[selector] = { rect: element.getBoundingClientRect().toJSON(), backgroundColor, border, padding, margin, display };
            }
            return { id: row.getAttribute('mesid') ?? row.dataset.messageId, boxes, text: row.innerText };
        });
        return { chat, rows };
    });
    await fs.mkdir(SHOTS, { recursive: true });
    await fs.writeFile(path.join(SHOTS, `${name}.json`), JSON.stringify(sample, null, 2));
    await shot(page, name);
}

for (const phone of [true, false]) {
    const viewport = phone ? 'phone' : 'desktop';
    test(`${viewport} compact tool reply keeps both passages and the original picture`, async ({ app }) => {
        const { account, images } = await toolAccount(app, { phone, power: { chat_display: 1 } });
        toolProvider(app, true);
        const page = await openChat(account);
        await expect(page.locator('body')).toHaveClass(/\bbubblechat\b/);
        if (SHOTS && process.env.QIG_TOOL_HARBOUR) {
            // The local image endpoint expects PNG data. Keep the bundled picture's original dimensions.
            const art = await fs.readFile(new URL('../default/content/backgrounds/Neconyan - Foggy Harbour.jpg', import.meta.url));
            const png = await page.evaluate(async data => {
                const img = new window.Image();
                img.src = 'data:image/jpeg;base64,' + data;
                await img.decode();
                const canvas = document.createElement('canvas');
                canvas.width = img.naturalWidth;
                canvas.height = img.naturalHeight;
                canvas.getContext('2d').drawImage(img, 0, 0);
                return canvas.toDataURL('image/png').split(',')[1];
            }, art.toString('base64'));
            images.mode.reply = { images: [png] };
        }
        await captureReply(page, `${viewport}-ordinary`);
        const input = page.locator('#send_textarea');
        await input.fill('Can I see what you drew?');
        await input.press('Enter');
        const rows = page.locator('#chat > .mes[mesid]');
        await expect(rows.last().locator('.mes_text')).toHaveText(REPLY, { timeout: 60000 });
        const image = rows.locator('img.mes_img').first();
        await expect(image, page.consoleLines.join('\n')).toBeVisible();
        await image.evaluate(img => img.decode());
        await rows.last().scrollIntoViewIfNeeded();
        await captureReply(page, `${viewport}-reply`);
        const chat = await chatState(page);
        expect(chat.slice(-4)).toMatchObject([{ mes: OPENER }, { media: [{ source: 'generated' }] }, { tool: true }, { mes: REPLY }]);
        expect(images.calls).toHaveLength(1);
        const followUp = app.provider.calls.find(call => call.messages?.some(message => message.role === 'tool'));
        expect(followUp.messages.find(message => message.role === 'tool')).toMatchObject({ tool_call_id: 'call-picture', content: expect.stringContaining(PICTURE) });
        const toggle = page.getByRole('button', { name: '3 steps hidden' });
        await expect(toggle).toBeVisible();
        await expect(rows.locator('.mes_text').filter({ hasText: 'Generated image' })).toBeHidden();
        await expect(rows.locator('.mes_text').filter({ hasText: OPENER })).toBeVisible();
        const first = chat.length - 4;
        for (const index of [first, first + 1]) {
            await expect(rows.nth(index).locator('.mes_buttons:visible, .swipe_right:visible, .deep-swipe-right:visible, .deep-swipe-left-outer:visible')).toHaveCount(0);
        }
        await expect(rows.last().locator('.mes_buttons')).toBeHidden();
        await expect(page.locator('#chat > .mes[data-tool-reply] .mes_buttons :is(button, [tabindex]):visible')).toHaveCount(0);
        const start = await rows.nth(first).boundingBox();
        const middle = await rows.nth(first + 1).boundingBox();
        const end = await rows.last().boundingBox();
        expect(middle.y).toBeCloseTo(start.y + start.height, 0);
        expect(end.y).toBeCloseTo(middle.y + middle.height, 0);
        expect(await rows.nth(first + 2).boundingBox()).toBeNull();
        await expect(rows.nth(first + 1).locator('.name_text')).toBeHidden();
        await expect(rows.last().locator('.name_text')).toBeHidden();
        await expect(rows.nth(first).locator('.name_text')).toBeVisible();
        await captureReply(page, `${viewport}-folded`);
        const actions = page.getByRole('button', { name: 'Show message actions' });
        await actions.click();
        await expect(rows.nth(first).locator('.mes_buttons .mes_button:focus')).toBeVisible();
        await expect(rows.locator('details[open]')).toHaveCount(0);
        await expect(page.locator('#curEditTextarea')).toHaveCount(0);
        await expect(rows.nth(first).locator('.mes_buttons .mes_button:focus')).toBeInViewport();
        await captureReply(page, `${viewport}-actions`);
        await page.getByRole('button', { name: 'Hide steps' }).click();
        await toggle.click();
        await expect(rows.locator('.mes_reasoning:visible')).toHaveText([PLAN, FINISH]);
        await expect(rows.locator('.mes_text details[open] code')).toContainText('call-picture');
        await expect(rows.nth(first).locator('.mes_reasoning_summary')).toBeFocused();
        await expect(rows.nth(first).locator('.mes_reasoning_summary')).toBeInViewport();
        await captureReply(page, `${viewport}-expanded`);
        if (SHOTS) {
            await rows.nth(first + 2).locator('.mes_text details > summary').evaluate(el => el.scrollIntoView({ block: 'start' }));
            await captureReply(page, `${viewport}-details`);
        }
        await page.getByRole('button', { name: 'Hide steps' }).press('Enter');
        await expect(toggle).toBeFocused();
        expect(await chatState(page)).toEqual(chat);
        expect(images.calls).toHaveLength(1);
    });
}

async function exportTurn(page, name, first, last) {
    await page.evaluate(() => {
        window.toolExport = null;
        const observer = new window.MutationObserver(() => {
            const surface = document.querySelector('.sb-message-screenshot-surface');
            if (!surface) return;
            observer.disconnect();
            window.toolExport = { text: surface.textContent, pictures: surface.querySelectorAll('img.mes_img').length, controls: surface.querySelectorAll('.tool-reply-steps, .tool-reply-actions').length };
        });
        observer.observe(document.getElementById('chat'), { childList: true });
    });
    await page.locator('#wand_message_screenshot').dispatchEvent('click');
    await page.locator('#message_screenshot_start_id').fill(String(first));
    await page.locator('#message_screenshot_end_id').fill(String(last));
    const pending = page.waitForEvent('download');
    await page.locator('.message_screenshot_popup .popup-button-ok').dispatchEvent('click');
    const download = await pending;
    if (SHOTS) await download.saveAs(path.join(SHOTS, name + '.png'));
    // Verify the real PNG contains both alternating hues of the striped fixture.
    const pixels = await page.evaluate(async source => {
        const image = new window.Image();
        image.src = 'data:image/png;base64,' + source;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const data = ctx.getImageData(0, 0, image.width, image.height).data;
        let green = 0, cyan = 0;
        for (let i = 0; i < data.length; i += 4) {
            if (data[i] > 60 || data[i + 1] < 170) continue;
            if (data[i + 2] < 65) green++;
            if (data[i + 2] > 130) cyan++;
        }
        return { green, cyan };
    }, (await fs.readFile(await download.path())).toString('base64'));
    expect(pixels.green).toBeGreaterThan(200);
    expect(pixels.cyan).toBeGreaterThan(200);
    return page.evaluate(() => window.toolExport);
}

test('tool steps and native actions leave the saved turn and screenshot range intact', async ({ app }) => {
    const { account, images } = await toolAccount(app, { power: { chat_display: 1, expand_message_actions: true, show_swipe_num_all_messages: true } });
    toolProvider(app, true);
    const page = await openChat(account);
    const input = page.locator('#send_textarea');
    await input.fill('Can I see what you drew?');
    await input.press('Enter');
    const toggle = page.getByRole('button', { name: '3 steps hidden' });
    await expect(toggle).toBeVisible({ timeout: 60000 });
    const rows = page.locator('#chat > .mes[mesid]');
    const chat = await chatState(page);
    const count = app.provider.calls.length;
    const first = chat.length - 4;
    const last = chat.length - 1;
    const picture = rows.nth(first + 1).locator('img.mes_img');
    await expect(picture).toBeVisible();
    await picture.evaluate(img => img.decode());
    const before = await exportTurn(page, 'export-closed', first, last);
    const saves = [];
    page.on('request', request => {
        if (request.method() === 'POST' && /\/api\/chats\/(group\/)?save$/.test(request.url())) saves.push(request.url());
    });
    const fullChat = () => page.evaluate(async () => JSON.stringify((await import('/script.js')).chat));
    const stored = await fullChat();
    expect(before.pictures).toBe(1);
    expect(before.controls).toBe(0);
    expect(before.text).toContain(OPENER);
    expect(before.text).toContain(REPLY);
    expect(before.text).not.toContain(PLAN);
    expect(before.text).not.toContain(FINISH);
    expect(before.text).not.toContain('call-picture');
    await toggle.press('Space');
    await expect(rows.nth(first).locator('.mes_reasoning_summary')).toBeFocused();
    await expect(rows.nth(last - 1).locator('.code-copy')).toBeVisible();
    expect(await exportTurn(page, 'export-open', first, last)).toEqual(before);
    await page.getByRole('button', { name: 'Hide steps' }).click();
    await expect(toggle).toBeFocused();
    expect(await exportTurn(page, 'export-refolded', first, last)).toEqual(before);
    const actions = page.getByRole('button', { name: 'Show message actions' });
    await actions.press('Enter');
    await expect(rows.nth(first).locator('.mes_buttons .mes_button:focus')).toBeVisible();
    await expect(page.locator('#curEditTextarea')).toHaveCount(0);
    await page.getByRole('button', { name: 'Hide steps' }).click();
    expect(saves).toEqual([]);
    expect(await fullChat()).toBe(stored);
    await input.press('ArrowUp');
    await expect(rows.last().locator('#curEditTextarea')).toHaveValue(REPLY);
    await rows.last().locator('.mes_edit_cancel').click();
    expect(await chatState(page)).toEqual(chat);
    expect(images.calls).toHaveLength(1);
    expect(app.provider.calls).toHaveLength(count);
    await page.close();
    const reopened = await openChat(account);
    await expect(reopened.getByRole('button', { name: '3 steps hidden' })).toBeVisible();
    expect(await chatState(reopened)).toEqual(chat);
});

for (const outcome of ['complete', 'stop', 'connection lost']) {
    test(`streamed tool follow-up stays expanded until complete (${outcome})`, async ({ app }) => {
        const { account } = await toolAccount(app, { stream: true, power: { chat_display: 1 } });
        const mode = app.provider.mode;
        const first = 'The morning light';
        const rest = ' falls on the harbour.';
        mode.streamReply = body => body.messages.some(message => message.role === 'tool')
            ? { first, rest } : { toolCall: { text: OPENER, parts: [
                { id: 'call-picture', type: 'function', function: { name: 'generate_image', arguments: '{"prompt":' } },
                { function: { arguments: JSON.stringify(PICTURE) + '}' } },
            ] } };
        const page = await openChat(account);
        const rows = page.locator('#chat > .mes[mesid]');
        const held = () => app.provider.calls.filter(call => call.finishStream);
        const steps = page.locator('#chat .tool-reply-steps');
        try {
            await page.locator('#send_textarea').fill('Can I see what you drew?');
            await page.locator('#send_textarea').press('Enter');
            await expect.poll(() => held().length, { timeout: 60000 }).toBe(1);
            held()[0].finishStream();
            await expect.poll(() => held().length, { timeout: 60000 }).toBe(2);
            await expect(rows.last().locator('.mes_text')).toContainText(first);
            await expect(steps).toHaveCount(0);
            if (outcome === 'stop') await page.locator('#mes_stop').click();
            if (outcome === 'connection lost') mode.failStream();
            held()[1].finishStream();
            await expect.poll(() => page.evaluate(async () => (await import('/script.js')).isGenerating()), { timeout: 60000 }).toBe(false);
            await expect(steps).toHaveCount(outcome === 'complete' ? 1 : 0);
            await captureReply(page, 'stream-' + outcome);
            const message = await page.evaluate(async () => (await import('/script.js')).chat.at(-1));
            expect(message.mes).toBe(outcome === 'complete' ? first + rest : first);
            if (outcome === 'connection lost') expect(message.extra.generation_outcome.status).toBe('truncated');
            await page.close();
            const reopened = await openChat(account);
            await expect(reopened.locator('#chat > .mes[mesid]').last().locator('.mes_text')).toHaveText(message.mes);
            if (outcome !== 'stop') await expect(reopened.locator('#chat .tool-reply-steps')).toHaveCount(outcome === 'complete' ? 1 : 0);
        } finally {
            for (const call of held()) call.finishStream();
        }
    });
}

test('Document reveals a generic multi-round tool reply with no opening prose', async ({ app }) => {
    const { account } = await toolAccount(app, { power: { chat_display: 2 } });
    const page = await openChat(account);
    await page.evaluate(async () => {
        const { ToolManager } = await import('/scripts/tool-calling.js');
        ToolManager.registerFunctionTool({
            name: 'check_harbour', displayName: 'Check harbour', description: 'Read the conditions.',
            parameters: { type: 'object', properties: { item: { type: 'string' } }, required: ['item'] },
            action: ({ item }) => ({ weather: 'clear', tide: 'high', ferry: 'six' })[item],
        });
    });
    const requests = [['weather', 'tide'], ['ferry']];
    app.provider.mode.reply = () => {
        const items = requests.shift();
        const message = items ? { role: 'assistant', content: '', tool_calls: items.map(item => ({
            id: 'call-' + item, type: 'function', function: { name: 'check_harbour', arguments: JSON.stringify({ item }) },
        })) } : { role: 'assistant', content: 'Take the six o’clock ferry.\n\n<details><summary>My notes</summary>Bring a coat.</details>' };
        return { choices: [{ index: 0, message, finish_reason: items ? 'tool_calls' : 'stop' }] };
    };
    await page.locator('#send_textarea').fill('Can we sail tomorrow?');
    await page.locator('#send_textarea').press('Enter');
    const toggle = page.getByRole('button', { name: '3 steps hidden' });
    await expect(toggle).toBeVisible({ timeout: 60000 });
    const rows = page.locator('#chat > .mes[mesid]');
    await expect(rows.last().locator('details').filter({ hasText: 'My notes' })).not.toHaveAttribute('open');
    const actions = page.getByRole('button', { name: 'Show message actions' });
    await expect(actions).toBeVisible();
    await actions.click();
    await expect(rows.last().locator('.mes_buttons .mes_button:focus')).toBeVisible();
    await expect(rows.locator('details[open]')).toHaveCount(0);
    const hide = page.getByRole('button', { name: 'Hide steps' });
    await hide.click();
    await toggle.press('Enter');
    const batches = rows.locator('.mes_text details[open]');
    await expect(batches).toHaveCount(2);
    await expect(batches.first().locator('summary')).toBeFocused();
    await expect(batches.first().locator('summary')).toBeInViewport();
    await expect(batches.first().locator('.code-copy')).toBeVisible();
    const calls = JSON.parse(await batches.first().locator('code').textContent());
    expect(calls).toMatchObject([{ parameters: { item: 'weather' }, result: 'clear' }, { parameters: { item: 'tide' }, result: 'high' }]);
    await expect(batches.last().locator('code')).toContainText('six');
    await expect(rows.last().locator('details').filter({ hasText: 'My notes' })).not.toHaveAttribute('open');
    await hide.click();
    await expect(toggle).toBeFocused();
    await expect(toggle).toBeInViewport();

    // Document exposes native actions only on the last row, including when
    // the same mounted turn becomes historical and later returns to the tail.
    await page.evaluate(async () => {
        const core = await import('/script.js');
        const message = { name: 'User', mes: 'Thank you.', is_user: true, is_system: false, send_date: Date.now(), extra: {} };
        core.chat.push(message);
        core.addOneMessage(message);
    });
    await expect(rows.last().locator('.mes_text')).toHaveText('Thank you.');
    await expect(toggle).toBeVisible();
    await expect(actions).toHaveCount(0);
    await page.evaluate(async () => (await import('/script.js')).deleteLastMessage());
    await expect(actions).toBeVisible();
    await actions.press('Enter');
    await expect(rows.last().locator('.mes_buttons .mes_button:focus')).toBeVisible();
});

async function generatedTurn(app, power = {}, terminal = false) {
    const { account, images } = await toolAccount(app, { terminal, power: { chat_display: 1, ...power } });
    toolProvider(app, true);
    const page = await openChat(account);
    await page.locator('#send_textarea').fill('Can I see what you drew?');
    await page.locator('#send_textarea').press('Enter');
    const steps = page.getByRole('button', { name: '3 steps hidden' });
    await expect(steps).toBeVisible({ timeout: 60000 });
    const rows = page.locator('#chat > .mes[mesid]');
    const chat = await chatState(page);
    return { page, rows, steps, images, chat, first: chat.length - 4, last: chat.length - 1 };
}

test('a first expanded export leaves authored closed details alone', async ({ app }) => {
    const { page, rows, first, last } = await generatedTurn(app);
    await page.evaluate(async index => {
        const core = await import('/script.js');
        const message = core.chat[index];
        message.mes += '\n\n<details data-tool-reply-open="true"><summary>Personal notes</summary>Not for export</details>';
        await core.updateMessageBlock(index, message);
    }, last);
    const notes = rows.last().locator('.mes_text details');
    await expect(notes).toHaveAttribute('data-tool-reply-open', 'true');
    await expect(notes).not.toHaveAttribute('open');
    await rows.nth(first + 1).locator('img.mes_img').evaluate(img => img.decode());
    await page.getByRole('button', { name: '3 steps hidden' }).click();
    await expect(notes).not.toHaveAttribute('open');
    const exported = await exportTurn(page, 'export-expanded-first', first, last);
    expect(exported.text).toContain('Personal notes');
    expect(exported.text).not.toContain('Not for export');
    expect(exported.text).not.toContain(PLAN);
    expect(exported.text).not.toContain('call-picture');
});

test('redrawing a tool row keeps the disclosure connected to the current panel', async ({ app }) => {
    const { page, rows, first, steps } = await generatedTurn(app);
    const details = rows.nth(first + 2).locator('.mes_text details');
    await details.evaluate(el => { window.initialToolPanel = el; });
    await page.evaluate(async id => {
        const core = await import('/script.js');
        await core.updateMessageBlock(id, core.chat[id]);
    }, first + 2);
    expect(await details.evaluate(el => el !== window.initialToolPanel)).toBe(true);
    await expect.poll(() => details.evaluate(el => Boolean(el.id) && document.querySelector('#chat .tool-reply-steps')?.getAttribute('aria-controls').split(' ').includes(el.id))).toBe(true);
    await steps.click();
    await expect(details).toHaveAttribute('open');
    await expect(details.locator('code')).toContainText('call-picture');
});

test('removing a native image reveals all surviving rows and leaves its file alone', async ({ app }) => {
    const { page, rows, first, chat } = await generatedTurn(app);
    const media = rows.nth(first + 1);
    const files = [];
    page.on('request', request => { if (request.url().includes('/delete')) files.push(request.url()); });
    await media.locator('img.mes_img').hover();
    await media.locator('.mes_media_delete').click();
    const dialog = page.locator('dialog[open]').filter({ hasText: 'Delete media from message?' });
    const checkbox = dialog.locator('#delete_media_files_checkbox');
    await checkbox.uncheck();
    await expect(checkbox).not.toBeChecked();
    await dialog.getByRole('button', { name: 'Delete one', exact: true }).click();
    await expect(media.locator('img.mes_img')).toHaveCount(0);
    expect((await chatState(page))[first + 1].media).toEqual([]);
    expect(files).toEqual([]);
    await expect(page.locator('#chat .tool-reply-controls')).toHaveCount(0);
    await expect(media.locator('.mes_text')).toHaveText(chat[first + 1].mes);
    await expect(media.locator('.mes_text')).toBeVisible();
    await expect(rows.nth(first + 2).locator('.mes_text details summary')).toBeVisible();
});

for (const edit of ['summary', 'pre', 'picture']) {
    test('in-place replacement reveals a changed ' + edit, async ({ app }) => {
        const { page, rows, first } = await generatedTurn(app);
        const target = edit === 'picture' ? first + 1 : first + 2;
        await page.evaluate(async ({ id, edit }) => {
            const core = await import('/script.js');
            const message = core.chat[id];
            if (edit === 'picture') {
                message.extra.media[0].title = 'A different, manually selected picture';
                core.appendMediaToMessage(message, window.jQuery('#chat .mes[mesid="' + id + '"]'));
            } else {
                message.mes = message.mes.replace(edit === 'summary' ? '</summary>' : '</pre>', 'My amendment</' + edit + '>');
                await core.updateMessageBlock(id, message);
            }
        }, { id: target, edit });
        await expect(page.locator('#chat .tool-reply-controls')).toHaveCount(0);
        const panel = rows.nth(first + 2).locator('.mes_text details');
        await expect(panel).toBeVisible();
        if (edit !== 'picture') await expect(panel).toContainText('My amendment');
    });
}

test('native copy, click-to-edit, jump, delete and undo target the original messages', async ({ app }) => {
    const { page, rows, steps, first, last, chat } = await generatedTurn(app, { click_to_edit: true, confirm_message_delete: true });
    const hide = page.getByRole('button', { name: 'Hide steps' });
    await rows.nth(first).locator('.mes_text').click();
    await expect(rows.nth(first).locator('#curEditTextarea')).toHaveValue(OPENER);
    await rows.nth(first).locator('.mes_edit_cancel').click();
    if (await hide.isVisible()) await hide.click();
    await expect(steps).toBeVisible();
    await page.evaluate(async index => {
        await (await import('/scripts/slash-commands.js')).executeSlashCommandsOnChatInput('/chat-jump ' + index);
    }, last - 1);
    await expect(rows.nth(last - 1).locator('.mes_text details summary')).toBeInViewport();
    await expect(hide).toBeVisible();
    await hide.click();
    await page.getByRole('button', { name: 'Show message actions' }).click();
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    for (const [index, text] of [[first, OPENER], [first + 1, 'Generated image'], [last, REPLY]]) {
        await rows.nth(index).locator('.mes_copy').click();
        await expect.poll(() => page.evaluate(() => window.navigator.clipboard.readText())).toBe(text);
    }
    await rows.nth(first + 1).locator('.mes_delete').click();
    await page.locator('dialog.popup:visible').getByRole('button', { name: 'Delete Message', exact: true }).click();
    const undo = page.locator('.neconyan-undo-action');
    await expect(undo).toBeVisible();
    expect(await chatState(page)).toEqual(chat.filter((_, i) => i !== first + 1));
    await expect(page.locator('#chat .tool-reply-controls')).toHaveCount(0);
    await undo.click();
    await expect(steps).toBeVisible();
    expect(await chatState(page)).toEqual(chat);
    await page.getByRole('button', { name: 'Chat tools', exact: true }).click();
    await page.locator('#option_delete_mes').click();
    await expect(page.locator('#dialogue_del_mes')).toBeVisible();
    await rows.nth(last - 1).click({ position: { x: 120, y: 16 } });
    await expect(rows.nth(last - 1).locator('.del_checkbox')).toBeChecked();
    await page.locator('#dialogue_del_mes_ok').click();
    await expect(undo).toBeVisible();
    expect(await chatState(page)).toEqual(chat.slice(0, last - 1));
    await undo.click();
    await expect(steps).toBeVisible();
    expect(await chatState(page)).toEqual(chat);
});

test('branching and reloading through a grouped turn retains only the requested range', async ({ app }) => {
    const { page, steps, chat, first, last } = await generatedTurn(app);
    const original = await page.evaluate(() => window.SillyTavern.getContext().chatId);
    for (const position of [first + 1, last]) {
        await page.evaluate(async id => {
            const { branchChat } = await import('/scripts/bookmarks.js');
            await branchChat(id);
        }, position);
        await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chatId)).not.toBe(original);
        expect(await chatState(page)).toEqual(chat.slice(0, position + 1));
        await expect(steps).toHaveCount(position === last ? 1 : 0);
        await page.evaluate(async name => (await import('/script.js')).openCharacterChat(name), original);
        await expect(steps).toBeVisible();
        expect(await chatState(page)).toEqual(chat);
    }
});

test('folded final swipe, back and regeneration preserve all preceding records', async ({ app }) => {
    const { page, rows, images, chat, last } = await generatedTurn(app);
    const next = 'She hands the sketch to you.';
    const replacement = 'She signs the picture.';
    app.provider.mode.reply = { choices: [{ index: 0, message: { role: 'assistant', content: next }, finish_reason: 'stop' }] };
    const final = rows.last();
    await final.locator('.swipe_right').click();
    await expect(final.locator('.mes_text')).toHaveText(next, { timeout: 60000 });
    await final.locator('.swipe_left').click();
    await expect(final.locator('.mes_text')).toHaveText(REPLY);
    expect(await chatState(page)).toEqual(chat);
    app.provider.mode.reply = { choices: [{ index: 0, message: { role: 'assistant', content: replacement }, finish_reason: 'stop' }] };
    await page.evaluate(async () => { await (await import('/script.js')).Generate('regenerate'); });
    await expect(final.locator('.mes_text')).toHaveText(replacement, { timeout: 60000 });
    expect((await chatState(page)).slice(0, last)).toEqual(chat.slice(0, last));
    expect(images.calls).toHaveLength(1);
});

test('only complete mounted tool turns fold after pagination, replacement and mode changes', async ({ app }) => {
    const { page, steps, rows, last } = await generatedTurn(app, {}, true);
    const controls = page.locator('#chat .tool-reply-controls');
    const hide = page.getByRole('button', { name: 'Hide steps' });
    // Simulate a pruned older edge, then use the normal loader to restore it.
    await page.evaluate(() => {
        const rows = [...document.querySelectorAll('#chat > .mes[mesid]')];
        rows.slice(0, -3).forEach(row => row.remove());
    });
    await expect(controls).toHaveCount(0);
    await page.evaluate(async () => (await import('/script.js')).showMoreMessages(3));
    await expect(steps).toBeVisible();
    await rows.last().evaluate(row => row.remove());
    await expect(controls).toHaveCount(0);
    await page.evaluate(async () => (await import('/script.js')).showNewerMessages(1));
    await expect(steps).toBeVisible();
    await page.evaluate(async () => {
        const core = await import('/script.js');
        core.chat.push(...window.structuredClone(core.chat.slice(-5)));
        await core.printMessages();
    });
    await expect(steps).toHaveCount(2);
    await steps.first().click();
    await expect(hide).toHaveCount(1);
    await expect(steps).toHaveCount(1);
    await hide.click();
    await page.evaluate(async () => (await import('/script.js')).printMessages());
    await expect(steps).toHaveCount(2);
    const terminal = page.locator('#sbterm-enabled');
    await terminal.evaluate(el => { el.checked = true; el.dispatchEvent(new window.Event('change', { bubbles: true })); });
    await expect(page.locator('body')).toHaveClass(/sbterm/);
    await expect(controls).toHaveCount(0);
    await terminal.evaluate(el => { el.checked = false; el.dispatchEvent(new window.Event('change', { bubbles: true })); });
    await expect(steps).toHaveCount(2);
    await expect(rows.nth(last).locator('.mes_text')).toHaveText(REPLY);
});

for (const [outcome, label] of [['decline', 'Image generation declined'], ['cancel', 'Image generation cancelled'], ['failure', 'Tool call failed']]) {
    test('tool notice appears before interaction on image ' + outcome, async ({ app }) => {
        const { account, images } = await toolAccount(app, { qig: { reviewBeforeGenerate: outcome === 'cancel', confirmBeforeGenerate: outcome === 'decline' } });
        if (outcome === 'failure') images.mode.reply = { images: [] };
        const page = await openChat(account);
        await page.locator('#send_textarea').fill('Show the harbour.');
        await page.locator('#send_textarea').press('Enter');
        if (outcome === 'decline') await page.locator('dialog[open]').filter({ hasText: 'Generate image?' }).getByRole('button', { name: 'Cancel' }).click();
        if (outcome === 'cancel') await page.locator('#qig-review-cancel').click();
        const notice = page.locator('#chat .tool-reply-notice');
        await expect(notice).toBeVisible({ timeout: 60000 });
        await expect(notice).toHaveText(label);
        await expect(page.locator('#chat .tool-reply-steps')).toHaveCount(0);
        expect(images.calls.length).toBe(outcome === 'failure' ? 1 : 0);
    });
}

test('hidden tool delivery keeps an edited caption and native picture zoom', async ({ app }) => {
    const { account } = await toolAccount(app, { qig: { insertAsHiddenReply: true }, power: { chat_display: 1 } });
    toolProvider(app, true);
    const page = await openChat(account);
    await page.locator('#send_textarea').fill('Show the harbour.');
    await page.locator('#send_textarea').press('Enter');
    const steps = page.getByRole('button', { name: '3 steps hidden' });
    await expect(steps).toBeVisible({ timeout: 60000 });
    const picture = page.locator('#chat > .mes[is_system="true"]').filter({ has: page.locator('img.mes_img') });
    await expect(picture).toBeVisible();
    await expect(picture.locator('.mes_text')).toBeHidden();
    await picture.locator('img.mes_img').click();
    const zoom = page.locator('dialog[open] img.img_enlarged');
    await expect(zoom).toBeVisible();
    await zoom.click();
    await expect(zoom).toHaveClass(/zoomed/);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Show message actions' }).click();
    await picture.locator('.mes_edit').click();
    const caption = 'Dusk from the end of the pier.';
    await picture.locator('#curEditTextarea').fill(caption);
    await picture.locator('.mes_edit_done').click();
    const hide = page.getByRole('button', { name: 'Hide steps' });
    if (await hide.isVisible()) await hide.click();
    await expect(steps).toBeVisible();
    await expect(picture.locator('.mes_text')).toHaveText(caption);
    await expect(picture.locator('.mes_text')).toBeVisible();
});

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
    const media = page.locator('#chat > .mes[mesid]').last().locator('img.mes_img');
    await expect(media).toHaveCount(1);
    await expect(media).toBeVisible();
    await media.evaluate(img => img.decode());
    await expect(page.locator('#chat .tool-reply-steps')).toHaveCount(0);
    await shot(page, 'desktop-roleplay-server');
});

test('desktop a server reply continues after a browser image tool turn, an old reasoning marker and reload', async ({ app }) => {
    const { account, images } = await toolAccount(app);
    const page = await openChat(account);
    const submissions = [];
    page.on('request', request => { if (request.url().endsWith('/api/roleplay/workflow/submit')) submissions.push(request.url()); });
    const input = page.locator('#send_textarea');
    await input.fill('Can I see what you drew?');
    await input.press('Enter');
    await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text')).toHaveText(REPLY, { timeout: 60000 });
    expect(images.calls).toHaveLength(1);
    expect(submissions).toEqual([]);
    const afterTool = await chatState(page);
    const toolRow = afterTool.find(message => message.tool);
    expect(toolRow, JSON.stringify(afterTool)).toBeTruthy();
    expect(toolRow.reasoning).toBeUndefined();
    expect(afterTool.some(message => message.media.some(media => media.source === 'generated'))).toBe(true);
    // Existing chats saved before the fix carry the harmless empty marker the old page wrote onto the tool record.
    await page.evaluate(async () => {
        const core = await import('/script.js');
        const row = core.chat.find(message => message.extra?.tool_invocations);
        row.extra.reasoning = '';
        await core.saveChatConditional();
    });
    await chooseReplies(page, 'server');
    const next = 'She turns the page to the next sketch.';
    app.provider.mode.reply = { choices: [{ index: 0, message: { role: 'assistant', content: next }, finish_reason: 'stop' }] };
    const accepted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/workflow/submit') && response.status() !== 409);
    await input.fill('What happens next?');
    await input.press('Enter');
    const response = await accepted;
    expect(response.ok(), await response.text()).toBe(true);
    await account.settled((await response.json()).jobId);
    await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text')).toHaveText(next, { timeout: 60000 });
    await expect(page.locator('.toast-error')).toHaveCount(0);
    const afterServer = await chatState(page);
    expect(afterServer.filter(message => message.media.some(media => media.source === 'generated'))).toHaveLength(1);
    expect(afterServer.find(message => message.tool)?.reasoning).toBe('');
    expect(afterServer.find(message => message.tool)?.mes).toContain('The picture is now shown in the chat');
    expect(afterServer.map(message => message.mes)).toEqual(expect.arrayContaining([
        'Can I see what you drew?', 'Generated image', REPLY, 'What happens next?', next,
    ]));
    const chatId = await page.evaluate(async () => (await import('/script.js')).getCurrentChatId());
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 120000 });
    await page.evaluate(async ({ avatar, chatId }) => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        if (core.getCurrentChatId() !== chatId) await core.openCharacterChat(chatId);
    }, { avatar: account.avatar, chatId });
    await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text')).toHaveText(next, { timeout: 60000 });
    const afterReload = 'The sketchbook closes gently.';
    app.provider.mode.reply = { choices: [{ index: 0, message: { role: 'assistant', content: afterReload }, finish_reason: 'stop' }] };
    const reloadedAccepted = page.waitForResponse(r => r.url().endsWith('/api/roleplay/workflow/submit') && r.status() !== 409);
    await page.locator('#send_textarea').fill('And after that?');
    await page.locator('#send_textarea').press('Enter');
    const reloadedResponse = await reloadedAccepted;
    expect(reloadedResponse.ok(), await reloadedResponse.text()).toBe(true);
    await account.settled((await reloadedResponse.json()).jobId);
    await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text')).toHaveText(afterReload, { timeout: 60000 });
    await expect(page.locator('.toast-error')).toHaveCount(0);
    const finalState = await chatState(page);
    expect(finalState.filter(message => message.media.some(media => media.source === 'generated'))).toHaveLength(1);
    expect(finalState.find(message => message.tool)?.reasoning).toBe('');
    expect(finalState.map(message => message.mes)).toEqual(expect.arrayContaining([
        'Can I see what you drew?', 'Generated image', REPLY, 'What happens next?', next, 'And after that?', afterReload,
    ]));
    await expect(page.locator('#chat .mes[mesid] img.mes_img').first()).toBeVisible();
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
