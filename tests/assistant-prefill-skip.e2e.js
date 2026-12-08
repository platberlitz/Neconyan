/* global window */
import { createServer } from 'node:http';
import { once } from 'node:events';
import { expect } from '@playwright/test';
import { acknowledgeActiveSettings, test } from './neconyan-conversation-durable-fixture.js';
import { startNativeReply } from './native-roleplay-helpers.js';

test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server and fake provider.');

test.setTimeout(180000);

const prefill = 'She lowers her voice: ';
const reply = 'The door closes behind them.';
const notice = 'This model does not accept assistant prefills, so the prefill was skipped and the reply was written without it.';

/** Refuses every request that ends with an assistant message, as a model without prefill support does. */
async function refusingProvider() {
    const calls = [];
    const server = createServer(async (request, response) => {
        if (!request.url.endsWith('/chat/completions')) {
            response.writeHead(200, { 'Content-Type': 'application/json' });
            return response.end(JSON.stringify({ object: 'list', data: [{ id: 'conversation-fixture', object: 'model' }] }));
        }
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        calls.push(body);
        if (body.messages.at(-1)?.role === 'assistant') {
            response.writeHead(400, { 'Content-Type': 'application/json' });
            return response.end(JSON.stringify({ error: { message: 'Assistant prefill is not supported with this model.' } }));
        }
        if (body.stream) {
            response.writeHead(200, { 'Content-Type': 'text/event-stream' });
            response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: reply } }] })}\n\n`);
            response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
            return response.end('data: [DONE]\n\n');
        }
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }] }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return { url: `http://127.0.0.1:${server.address().port}/v1`, calls, close: () => new Promise(resolve => server.close(resolve)) };
}

async function openChat(account) {
    const page = await account.open({ workspace: false });
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, account.avatar);
    await expect(page.locator('#send_textarea')).toBeVisible();
    return page;
}

async function startBrowserReply(page) {
    await page.locator('#send_textarea').fill('What happens next?');
    await page.evaluate(async () => {
        const core = await import('/script.js');
        window.fixtureGeneration = core.Generate('normal').catch(error => {
            window.fixtureGenerationError = error.message;
        });
    });
    await page.evaluate(() => window.fixtureGeneration);
    expect(await page.evaluate(() => window.fixtureGenerationError)).toBeUndefined();
}

/** Non-squashed system prompts are sent after the chat history, so the last non-system message is what the model continues from. */
const lastTurn = messages => messages.filter(message => message.role !== 'system').at(-1);
const hasPrefill = body => body.messages.some(message => message.role === 'assistant' && String(message.content).includes(prefill.trim()));

const toast = page => page.locator('#toast-container .toast-info .toast-message', { hasText: notice });

async function expectSkippedPrefill({ page, account, app, provider, viewport, name }) {
    await expect(toast(page)).toBeVisible();
    await page.screenshot({ path: `../screenshots/assistant-prefill-skipped-${name}-${viewport}.png`, scale: 'css' });
    const saved = await page.evaluate(async () => {
        const chat = (await import('/script.js')).chat;
        return { mes: chat.at(-1).mes, isUser: chat.at(-1).is_user };
    });
    expect(saved.isUser).toBe(false);
    expect(saved.mes).toBe(reply);
    await expect(page.locator('#chat .mes[is_user="false"] .mes_text').last()).toHaveText(reply);
    expect(provider.calls.length).toBe(2);
    expect(provider.calls[0].messages.some(message => message.role === 'assistant' && String(message.content).includes(prefill.trim()))).toBe(true);
    expect(hasPrefill(provider.calls[0])).toBe(true);
    expect(hasPrefill(provider.calls[1])).toBe(false);
    expect(lastTurn(provider.calls[1].messages).role).toBe('user');
    expect(lastTurn(provider.calls[0].messages).role).toBe('assistant');
    expect(JSON.stringify(provider.calls[0].messages)).not.toContain('"prefill":true');
    expect(app.navigationErrors).toEqual([]);
}

for (const phone of [false, true]) {
    const viewport = phone ? 'phone' : 'desktop';

    test(`${viewport}: a Start Reply With the model refuses is skipped, with a short notice, and the reply arrives without it`, async ({ app }) => {
        const provider = await refusingProvider();
        try {
            const account = await app.account({ phone, activeConnection: true, configureSettings: saved => {
                saved.oai_settings.custom_url = provider.url;
                saved.power_user.user_prompt_bias = prefill;
            } });
            const page = await openChat(account);
            await startBrowserReply(page);
            await expectSkippedPrefill({ page, account, provider, viewport, name: 'browser', app });
        } finally { await provider.close(); }
    });

    test(`${viewport}: the same applies to a streamed reply`, async ({ app }) => {
        const provider = await refusingProvider();
        try {
            const account = await app.account({ phone, activeConnection: true, configureSettings: saved => {
                saved.oai_settings.custom_url = provider.url;
                saved.oai_settings.stream_openai = true;
                saved.power_user.user_prompt_bias = prefill;
            } });
            const page = await openChat(account);
            await startBrowserReply(page);
            await expectSkippedPrefill({ page, account, provider, viewport, name: 'browser-stream', app });
            expect(provider.calls[1].stream).toBe(true);
        } finally { await provider.close(); }
    });
}

test('a Roleplay reply written by the server job skips the refused prefill and says so', async ({ app }) => {
    const provider = await refusingProvider();
    try {
        const account = await app.account({ activeConnection: true, configureSettings: saved => {
            saved.oai_settings.custom_url = provider.url;
            saved.power_user.user_prompt_bias = prefill;
        } });
        const page = await openChat(account);
        await acknowledgeActiveSettings(page);
        await page.locator('#send_textarea').fill('What happens next?');
        const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/workflow/submit') && response.ok());
        await startNativeReply(page);
        await account.settled((await (await submitted).json()).jobId);
        await expect(toast(page)).toBeVisible({ timeout: 30000 });
        await page.screenshot({ path: '../screenshots/assistant-prefill-skipped-server-job-desktop.png', scale: 'css' });
        expect(provider.calls.length).toBe(2);
        expect(hasPrefill(provider.calls[0])).toBe(true);
        expect(hasPrefill(provider.calls[1])).toBe(false);
        expect(lastTurn(provider.calls[0].messages).role).toBe('assistant');
        expect(lastTurn(provider.calls[1].messages).role).toBe('user');
        await expect.poll(async () => page.evaluate(async () => (await import('/script.js')).chat.at(-1)?.mes), { timeout: 30000 }).toBe(reply);
        expect(await page.evaluate(async () => (await import('/script.js')).chat.at(-1).extra.assistant_prefill_skipped)).toBe(true);
        expect(app.navigationErrors).toEqual([]);
    } finally { await provider.close(); }
});
