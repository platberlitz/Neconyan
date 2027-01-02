/* global window, document */
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { once } from 'node:events';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { startNativeReply } from './native-roleplay-helpers.js';

const MESSAGE = 'Settings could not be saved: Neconyan could not reach its server, so your changes are not saved. Check your internet connection, then try again.';

/**
 * A proxy that answers like the one in front of a hosted Neconyan: a failed request gets an empty 502.
 * `state.refuse` settings saves never reach the server; `state.lose` reach it but their answers are lost.
 */
async function startProxy(target) {
    const state = { refuse: 0, lose: 0, saves: [] };
    const server = http.createServer((request, response) => {
        const entry = {};
        let refused = false;
        let lost = false;
        if (request.url.startsWith('/api/settings/save')) {
            state.saves.push(entry);
            if (state.refuse > 0) { state.refuse--; refused = true; }
            else if (state.lose > 0) { state.lose--; lost = true; }
        }
        const fail = () => { entry.status = 502; response.writeHead(502); response.end(); };
        if (refused) {
            request.resume();
            request.on('end', fail);
            return;
        }
        const url = new URL(request.url, target);
        const upstream = http.request({ host: url.hostname, port: url.port, path: request.url, method: request.method, headers: request.headers, agent: false }, answer => {
            entry.stored = answer.statusCode;
            if (lost) {
                answer.resume();
                answer.on('end', fail);
                return;
            }
            entry.status = answer.statusCode;
            response.writeHead(answer.statusCode, answer.headers);
            answer.pipe(response);
        });
        upstream.on('error', () => { if (response.headersSent) response.destroy(); else fail(); });
        response.on('close', () => upstream.destroy());
        request.pipe(upstream);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return { state, url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

async function open(app, proxy) {
    const account = await app.account({ activeConnection: true, seedConversation: false, contextOptions: { baseURL: proxy.url } });
    const page = await account.open({ workspace: false });
    await page.evaluate(async avatar => {
        window.saveMessages = [];
        for (const kind of ['error', 'warning']) {
            const original = window.toastr[kind];
            window.toastr[kind] = function (text, title, ...rest) {
                window.saveMessages.push(`${title}: ${text}`);
                return original.call(this, text, title, ...rest);
            };
        }
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        if (!await core.saveSettings(0, { returnResult: true })) throw new Error('The starting save failed.');
    }, account.avatar);
    proxy.state.saves.length = 0;
    const file = path.join(app.dataRoot, 'default-user', 'settings.json');
    return {
        page,
        context: account.context,
        change: value => page.evaluate(async value => {
            const core = await import('/script.js');
            const { extension_settings } = await import('/scripts/extensions.js');
            extension_settings.saveRetryProbe = value;
            core.saveSettingsDebounced();
        }, value),
        saveNow: value => page.evaluate(async value => {
            const core = await import('/script.js');
            const { extension_settings } = await import('/scripts/extensions.js');
            extension_settings.saveRetryProbe = value;
            return core.saveSettings(0, { returnResult: true });
        }, value),
        messages: () => page.evaluate(() => window.saveMessages),
        dialogs: () => page.evaluate(() => [...document.querySelectorAll('dialog[open]')].map(dialog => dialog.textContent)),
        expectOnDisk: (value, timeout = 15000) => expect.poll(async () => {
            return JSON.parse(await fs.readFile(file, 'utf8')).extension_settings.saveRetryProbe;
        }, { timeout }).toBe(value),
    };
}

test.describe('settings saves over a connection that gets cut', () => {
    test.setTimeout(180000);
    let proxy;
    test.beforeEach(async ({ app }) => { proxy = await startProxy(app.url); });
    test.afterEach(() => proxy.close());

    test('a short cut is saved without a message', async ({ app }) => {
        const view = await open(app, proxy);

        await test.step('the save never reached the server', async () => {
            proxy.state.refuse = 1;
            await view.change('refused');
            await view.expectOnDisk('refused');
        });

        await test.step('the save was stored but its answer was lost', async () => {
            proxy.state.lose = 1;
            expect(await view.saveNow('answer lost')).toBe(true);
            await view.expectOnDisk('answer lost');
            expect(await view.saveNow('after the lost answer')).toBe(true);
            await view.expectOnDisk('after the lost answer');
        });

        await test.step('the save happened during a server-side reply', async () => {
            let finish;
            const held = new Promise(resolve => { finish = resolve; });
            app.provider.mode.reply = async () => {
                await held;
                return { choices: [{ message: { role: 'assistant', content: 'A reply made on the server.' }, finish_reason: 'stop' }] };
            };
            const calls = app.provider.calls.length;
            await view.page.locator('#send_textarea').fill('Question during a save.');
            // The save that comes before the send is cut as well.
            proxy.state.refuse = 1;
            await startNativeReply(view.page);
            await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBeGreaterThan(calls);
            proxy.state.refuse = 1;
            await view.change('during a reply');
            await view.expectOnDisk('during a reply');
            finish();
            await expect(view.page.locator('#chat .mes_text').last()).toContainText('A reply made on the server.', { timeout: 30000 });
        });

        expect(await view.messages()).toEqual([]);
        expect(await view.dialogs()).toEqual([]);
    });

    test('a real outage is reported once and saved when it ends', async ({ app }) => {
        const view = await open(app, proxy);

        await test.step('the message appears once and a server-side send is held back', async () => {
            proxy.state.refuse = Infinity;
            await view.change('during the outage');
            await expect.poll(view.messages, { timeout: 15000 }).toEqual([MESSAGE]);
            expect(proxy.state.saves).toHaveLength(3);
            expect(await view.saveNow('changed again')).toBe(false);
            expect((await view.messages()).filter(message => message === MESSAGE)).toHaveLength(1);

            const calls = app.provider.calls.length;
            await view.page.locator('#send_textarea').fill('Question during the outage.');
            await startNativeReply(view.page);
            // The send checks the settings ten times, about 10 s in all, before it refuses.
            await expect.poll(async () => (await view.messages()).filter(message => message !== MESSAGE), { timeout: 20000 })
                .toEqual([expect.stringContaining('Save the active connection settings before generating a reply.')]);
            expect((await view.messages()).filter(message => message === MESSAGE)).toHaveLength(1);
            expect(app.provider.calls).toHaveLength(calls);
        });

        await test.step('the change is saved by itself once the server answers', async () => {
            proxy.state.refuse = 0;
            await view.expectOnDisk('changed again', 45000);
            expect((await view.messages()).filter(message => message === MESSAGE)).toHaveLength(1);
        });
    });

    test('a change made offline is saved when the connection returns', async ({ app }) => {
        const view = await open(app, proxy);
        await view.context.setOffline(true);
        await view.change('offline');
        await expect.poll(view.messages, { timeout: 15000 }).toEqual([MESSAGE]);
        await view.context.setOffline(false);
        // Sooner than the 30 s timer, so this is the browser reporting the connection back.
        await view.expectOnDisk('offline', 10000);
        expect(await view.messages()).toEqual([MESSAGE]);
    });

    test('losing every answer to a stored save does not look like another device', async ({ app }) => {
        const view = await open(app, proxy);
        proxy.state.lose = 3;
        expect(await view.saveNow('stored without an answer')).toBe(false);
        await view.expectOnDisk('stored without an answer');
        expect(await view.saveNow('changed afterwards')).toBe(true);
        await view.expectOnDisk('changed afterwards');
        expect(await view.messages()).toEqual([MESSAGE]);
        expect(await view.dialogs()).toEqual([]);
    });
});
