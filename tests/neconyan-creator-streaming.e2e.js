/* global globalThis, document, getComputedStyle */
import { expect } from '@playwright/test';
import { acknowledgeActiveSettings, test } from './neconyan-conversation-durable-fixture.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';

async function waitForAppReady(page) {
    // The shell API appears before settings finish. A reload can stay on the
    // workspace skeleton longer than the acknowledgement helper's own window.
    // Poll the async import: waitForFunction treats an async predicate's Promise
    // as truthy and would return before APP_READY exists.
    await expect.poll(async () => page.evaluate(async () => {
        const { eventSource, event_types } = await import('/scripts/events.js');
        return eventSource.autoFireLastArgs.has(event_types.APP_READY);
    }), { timeout: 60000, message: 'The app completes startup after reload' }).toBe(true);
}

for (const phone of [false, true]) {
    test(`Catelier prefills and streams a real provider reply on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(180000);
        const account = await app.account({ phone, configureSettings(saved) {
            const profile = saved.extension_settings.connectionManager.profiles[0];
            saved.extension_settings.connectionManager.profiles.push({ ...profile, id: 'kimi', name: 'Kimi writing', model: 'kimi-k3.1-pro' });
        } });
        const page = await account.open({ workspace: false });
        await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
        await page.locator('#sb_character_tab_creator').click();
        const creator = page.locator('#sb_character_creator_panel');
        await creator.getByRole('button', { name: 'Create a character', exact: true }).click();
        await creator.getByRole('button', { name: 'Writing instructions', exact: true }).click();
        await creator.getByLabel('Prefill', { exact: true }).fill('{');
        await creator.getByLabel('Connection profile', { exact: true }).selectOption('kimi');
        await creator.getByLabel('Partial prefill', { exact: true }).fill('<think>Plan the character carefully.</think>{"fields":');
        await creator.getByLabel('Stream live output', { exact: true }).check();
        await creator.getByLabel('Prefill', { exact: true }).scrollIntoViewIfNeeded();
        await page.screenshot({ path: `../screenshots/catelier-prefill-after-${phone ? 'phone' : 'desktop'}.png` });
        // Desktop covers a saved Kimi profile; phone covers the unchanged current connection path.
        if (phone) await creator.getByLabel('Connection profile', { exact: true }).selectOption('');
        await creator.getByRole('button', { name: 'Drafts', exact: true }).click();
        const stored = (await account.post('/api/creator/list')).drafts[0];
        // Drafts renders before the queued save reaches the account. The phone
        // branch also clears the profile here, which queues another save. Wait
        // for the exact three saved choices before asserting them.
        await expect.poll(async () => {
            const draft = (await account.post('/api/creator/get', { id: stored.id })).draft;
            const connection = draft.writing?.connection;
            return connection?.prefill === '{'
                && typeof connection.partialPrefill === 'string'
                && connection.partialPrefill.includes('<think>')
                && connection.stream === true;
        }, { message: 'Catelier saved the prefill, partial prefill and live stream choices' }).toBe(true);
        const saved = (await account.post('/api/creator/get', { id: stored.id })).draft;
        expect(saved.writing.connection.prefill).toBe('{');
        expect(saved.writing.connection.partialPrefill).toContain('<think>');
        expect(saved.writing.connection.stream).toBe(true);
        await page.reload();
        await page.waitForFunction(() => typeof globalThis.NeconyanShell?.openCreator === 'function');
        // The shell API exists before startup settings finish loading. Wait for the
        // app's complete event, then for a real server acknowledgement.
        await waitForAppReady(page);
        await acknowledgeActiveSettings(page);
        await page.evaluate(async id => globalThis.NeconyanShell.openCreator({ draftId: id }), stored.id);
        await creator.getByRole('button', { name: 'Writing partner', exact: true }).click();
        await creator.getByLabel('What would you like to work on?', { exact: true }).fill('Describe a patient shipwright.');
        app.provider.mode.streamReply = { reasoning: 'Considering the dossier.', first: (phone ? '"fields":' : '') + '{"description":"A patient', rest: 'shipwright."},"questions":[],"coverage":["Added description"]}' };
        await creator.getByRole('button', { name: 'Ask for a proposal', exact: true }).click();
        const live = creator.getByLabel('Model reply', { exact: true });
        await expect(live).toHaveValue('{"fields":{"description":"A patient', { timeout: 30000 });
        // Streaming output leads the section so it stays visible while the model writes.
        expect(await creator.locator('[data-creator-live-reply]').evaluate(node => node === node.parentElement.firstElementChild)).toBe(true);
        expect(app.provider.calls.at(-1).completedAt).toBeNull();
        const lastMessage = app.provider.calls.at(-1).messages.at(-1);
        expect(lastMessage.role).toBe('assistant');
        if (!phone) expect(lastMessage.partial).toBe(true);
        await live.scrollIntoViewIfNeeded();
        await expect(creator.getByLabel('Model reasoning', { exact: true })).toHaveValue('Considering the dossier.');
        await page.screenshot({ path: `../screenshots/catelier-stream-after-${phone ? 'phone' : 'desktop'}.png` });
        for (const accent of [null, 'rgba(245, 235, 210, 1)', 'rgba(45, 20, 70, 1)']) {
            if (accent) await page.evaluate(rgba => {
                for (const id of ['sb-accent-primary-picker', 'sb-accent-secondary-picker']) document.getElementById(id).dispatchEvent(new CustomEvent('change', { detail: { rgba } }));
            }, accent);
            await settleCssTransitions(page);
            const measured = await creator.getByRole('button', { name: 'Expand Model reply', exact: true }).evaluate(node => {
                const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
                const ctx = canvas.getContext('2d');
                const rgba = value => {
                    ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = value; ctx.fillRect(0, 0, 1, 1);
                    return [...ctx.getImageData(0, 0, 1, 1).data];
                };
                let background = [0, 0, 0];
                const ancestors = []; for (let parent = node; parent; parent = parent.parentElement) ancestors.unshift(parent);
                for (const parent of ancestors) {
                    const [r, g, b, a] = rgba(getComputedStyle(parent).backgroundColor);
                    background = [r, g, b].map((channel, i) => channel * a / 255 + background[i] * (1 - a / 255));
                }
                const luminance = rgb => rgb.slice(0, 3).map(c => c / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
                const foreground = luminance(rgba(getComputedStyle(node.querySelector('i')).color));
                const backdrop = luminance(background);
                return { contrast: (Math.max(foreground, backdrop) + 0.05) / (Math.min(foreground, backdrop) + 0.05), height: node.getBoundingClientRect().height };
            });
            expect(measured.contrast).toBeGreaterThanOrEqual(3);
            if (phone) expect(measured.height).toBeGreaterThanOrEqual(44);
        }
        const geometry = await live.evaluate(node => ({ width: node.getBoundingClientRect().width, right: node.getBoundingClientRect().right, viewport: globalThis.innerWidth, readonly: node.readOnly }));
        expect(geometry.width).toBeGreaterThan(200);
        expect(geometry.right).toBeLessThanOrEqual(geometry.viewport);
        expect(geometry.readonly).toBe(true);
        await creator.getByRole('button', { name: 'Expand Model reply', exact: true }).click();
        const expanded = page.getByRole('dialog', { name: 'Model reply', exact: true });
        await expect(expanded.getByRole('textbox')).toHaveAttribute('readonly', '');
        app.provider.mode.writeStream(' ');
        await expect(expanded.getByRole('textbox')).toHaveValue('{"fields":{"description":"A patient ');
        await expanded.getByRole('button', { name: 'Done', exact: true }).click();
        app.provider.mode.finishStream();
        await expect(creator.getByLabel('Proposed text', { exact: true })).toHaveValue('A patient shipwright.', { timeout: 30000 });
        expect((await account.post('/api/creator/get', { id: stored.id })).draft.card.data.description).toBe('');
    });
}

async function openWritingPartner(account, prefill) {
    const page = await account.open({ workspace: false });
    await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
    await page.locator('#sb_character_tab_creator').click();
    const creator = page.locator('#sb_character_creator_panel');
    await creator.getByRole('button', { name: 'Create a character', exact: true }).click();
    await creator.getByRole('button', { name: 'Writing instructions', exact: true }).click();
    await creator.getByLabel('Prefill', { exact: true }).fill(prefill);
    return { page, creator };
}

test('Catelier accepts an echoed prefill that comes back with different spacing', async ({ app }) => {
    test.setTimeout(180000);
    const account = await app.account();
    const { creator } = await openWritingPartner(account, '{\n  "fields": {');
    await creator.getByRole('button', { name: 'Writing partner', exact: true }).click();
    await creator.getByLabel('What would you like to work on?', { exact: true }).fill('Describe a patient shipwright.');
    app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: '\n\n{"fields":{"description":"A patient shipwright."},"questions":[],"coverage":["Added description"]}' }, finish_reason: 'stop' }] };
    await creator.getByRole('button', { name: 'Ask for a proposal', exact: true }).click();
    await expect(creator.getByLabel('Proposed text', { exact: true })).toHaveValue('A patient shipwright.', { timeout: 30000 });
    expect(app.provider.calls.at(-1).messages.at(-1)).toEqual({ role: 'assistant', content: '{\n  "fields": {' });
    await expect(creator.getByText(/returned incomplete text/)).toHaveCount(0);
});

test('Catelier streams an echoed prefill that follows a code fence', async ({ app }) => {
    test.setTimeout(180000);
    const account = await app.account();
    const { creator } = await openWritingPartner(account, '{');
    await creator.getByLabel('Connection profile', { exact: true }).selectOption('durable');
    await creator.getByLabel('Stream live output', { exact: true }).check();
    await creator.getByRole('button', { name: 'Writing partner', exact: true }).click();
    await creator.getByLabel('What would you like to work on?', { exact: true }).fill('Describe a patient shipwright.');
    app.provider.mode.streamReply = { first: '\n```json\n{"fields":{"description":"A patient shipwright', rest: '."},"questions":[],"coverage":["Added description"]}\n```' };
    await creator.getByRole('button', { name: 'Ask for a proposal', exact: true }).click();
    const live = creator.getByLabel('Model reply', { exact: true });
    await expect(live).toHaveValue('{"fields":{"description":"A patient shipwright', { timeout: 30000 });
    app.provider.mode.finishStream();
    await expect(creator.getByLabel('Proposed text', { exact: true })).toHaveValue('A patient shipwright.', { timeout: 30000 });
});

const descriptionReply = fields => JSON.stringify({ fields: { description: 'A patient shipwright.' }, questions: [], coverage: ['Added description'] }).slice(fields.length);

test('Catelier keeps a prose prefill out of the proposal JSON', async ({ app }) => {
    test.setTimeout(180000);
    const account = await app.account();
    const { creator } = await openWritingPartner(account, 'Sure! Here is the JSON:');
    await creator.getByLabel('Connection profile', { exact: true }).selectOption('durable');
    await creator.getByLabel('Stream live output', { exact: true }).check();
    await creator.getByRole('button', { name: 'Writing partner', exact: true }).click();
    await creator.getByLabel('What would you like to work on?', { exact: true }).fill('Describe a patient shipwright.');
    // The model ignores the prose and writes a whole proposal, first as a stream and then in full.
    app.provider.mode.streamReply = { first: '{"fields":{"description":"A patient', rest: descriptionReply('{"fields":{"description":"A patient') };
    await creator.getByRole('button', { name: 'Ask for a proposal', exact: true }).click();
    // The live reply shows what the model was asked to write; only the JSON reaches the proposal.
    await expect(creator.getByLabel('Model reply', { exact: true })).toHaveValue(/^Sure! Here is the JSON:\{"fields":\{"description":"A patient/, { timeout: 30000 });
    app.provider.mode.finishStream();
    await expect(creator.getByLabel('Proposed text', { exact: true })).toHaveValue('A patient shipwright.', { timeout: 30000 });
    expect(app.provider.calls.at(-1).messages.at(-1)).toEqual({ role: 'assistant', content: 'Sure! Here is the JSON:' });
    await expect(creator.getByText(/returned incomplete text/)).toHaveCount(0);
});

test('Catelier keeps a seeded reasoning prefill out of the proposal JSON on other models', async ({ app }) => {
    test.setTimeout(180000);
    const account = await app.account();
    for (const [prefill, reply] of [
        // A closed reasoning block: the model continues the visible part.
        ['<think>Check the {fake} brace.</think>\n{"fields":', '{"description":"A patient shipwright."},"questions":[],"coverage":["Added description"]}'],
        // An open one: the model finishes its reasoning and closes it with a lone tag.
        ['<think>Planning for {user}', '\nand the {braces} in it.\n</think>\n' + '{"fields":' + descriptionReply('{"fields":')],
    ]) {
        const { creator } = await openWritingPartner(account, prefill);
        await creator.getByRole('button', { name: 'Writing partner', exact: true }).click();
        await creator.getByLabel('What would you like to work on?', { exact: true }).fill('Describe a patient shipwright.');
        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }] };
        await creator.getByRole('button', { name: 'Ask for a proposal', exact: true }).click();
        await expect(creator.getByLabel('Proposed text', { exact: true })).toHaveValue('A patient shipwright.', { timeout: 30000 });
        expect(app.provider.calls.at(-1).messages.at(-1)).toEqual({ role: 'assistant', content: prefill });
        await expect(creator.getByText(/returned incomplete text/)).toHaveCount(0);
    }
});

test('Catelier keeps cancelled, length-limited and disconnected streams out of the card', async ({ app }) => {
    test.setTimeout(180000);
    const account = await app.account();
    const page = await account.open({ workspace: false });
    await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
    await page.locator('#sb_character_tab_creator').click();
    const creator = page.locator('#sb_character_creator_panel');
    await creator.getByRole('button', { name: 'Create a character', exact: true }).click();
    await creator.getByRole('button', { name: 'Writing instructions', exact: true }).click();
    await creator.getByLabel('Connection profile', { exact: true }).selectOption('durable');
    await creator.getByLabel('Stream live output', { exact: true }).check();
    await creator.getByRole('button', { name: 'Writing partner', exact: true }).click();
    await creator.getByLabel('What would you like to work on?', { exact: true }).fill('Write a description.');
    app.provider.mode.streamReply = { first: '{"fields":{"description":"Do not apply this', rest: '"}}' };
    await creator.getByRole('button', { name: 'Ask for a proposal', exact: true }).click();
    await expect(creator.getByLabel('Model reply', { exact: true })).toHaveValue(/Do not apply/, { timeout: 30000 });
    await creator.getByRole('button', { name: 'Cancel active request', exact: true }).click();
    await expect(creator.locator('[data-creator-live-status]')).toHaveText('Cancelled. Nothing was applied.');
    expect(app.provider.calls).toHaveLength(1);
    delete app.provider.mode.streamReply;
    const completeJson = JSON.stringify({ fields: { description: 'Still incomplete.' }, questions: [], coverage: [] });
    app.provider.mode.streamEvents = [{ choices: [{ index: 0, delta: { content: completeJson }, finish_reason: 'length' }] }];
    await creator.getByLabel('What would you like to work on?', { exact: true }).fill('Try again.');
    await creator.getByRole('button', { name: 'Ask for a proposal', exact: true }).click();
    await expect(creator.getByText(/ran out of output space/).first()).toBeVisible({ timeout: 30000 });
    delete app.provider.mode.streamEvents;
    app.provider.mode.streamRaw = `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: completeJson } }] })}\n\n`;
    await creator.getByLabel('What would you like to work on?', { exact: true }).fill('Try once more.');
    await creator.getByRole('button', { name: 'Ask for a proposal', exact: true }).click();
    await expect(creator.getByText(/disconnected before completing/).first()).toBeVisible({ timeout: 30000 });
    delete app.provider.mode.streamRaw;
    const refusedJson = JSON.stringify({ fields: { description: 'I cannot help with this request.' }, questions: [], coverage: [] });
    app.provider.mode.streamEvents = [{ choices: [{ index: 0, delta: { content: refusedJson }, finish_reason: 'stop' }] }];
    await creator.getByLabel('What would you like to work on?', { exact: true }).fill('Try another description.');
    await creator.getByRole('button', { name: 'Ask for a proposal', exact: true }).click();
    await expect(creator.getByText(/The model refused the request/).first()).toBeVisible({ timeout: 30000 });
    await expect(creator.locator('[data-creator-live-status]')).toHaveText('Request failed. Nothing was applied.');
    await creator.getByRole('button', { name: 'Drafts', exact: true }).click();
    const stored = (await account.post('/api/creator/list')).drafts[0];
    const saved = (await account.post('/api/creator/get', { id: stored.id })).draft;
    expect(saved.card.data.description).toBe('');
    expect(saved.proposals.every(proposal => !proposal.fields?.description)).toBe(true);
});
