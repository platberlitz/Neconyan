/* global window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(180000);
// eslint-disable-next-line playwright/no-skipped-test -- Uses an owned server, because a person's own extension has to be installed.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires the disposable Conversation fixture.');

async function installReadyProbe(app) {
    const folder = path.join(app.dataRoot, 'default-user', 'extensions', 'ready-probe');
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, 'manifest.json'), JSON.stringify({
        display_name: 'Ready Probe', loading_order: 5, requires: [], optional: [], js: 'index.js', author: 'test', version: '1.0.0',
    }));
    await fs.writeFile(path.join(folder, 'index.js'), `
        import { characters, eventSource, event_types, getCurrentChatId, settingsReady } from '/script.js';
        const probe = window.readyProbe = { order: [], atReady: [], late: 0 };
        for (const name of ['EXTENSION_SETTINGS_LOADED', 'SETTINGS_LOADED', 'APP_INITIALIZED', 'APP_READY']) {
            eventSource.on(event_types[name], () => { probe.order.push(name); });
        }
        eventSource.on(event_types.APP_READY, () => {
            probe.atReady.push({
                home: Boolean(document.querySelector('.welcomePanel')),
                characters: characters.length > 0,
                chat: getCurrentChatId() ?? null,
                settingsReady,
                otherExtensions: typeof window.DialogueColorsInterceptor === 'function',
            });
        });
    `);
}

// Unchanged behaviour: Home's own listener runs first and is awaited, so it was already drawn for later listeners.
for (const phone of [true, false]) {
    test(`a person's own extension sees the same start as before on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        const account = await app.account({ phone, seedConversation: false, configureSettings(settings) {
            settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanTutorialHidden.v1': 'true' };
            settings.power_user.auto_load_chat = false;
        } });
        await installReadyProbe(app);
        const page = await account.open({ workspace: false });
        const probe = await page.evaluate(async () => {
            const { eventSource, event_types } = await import('/script.js');
            eventSource.on(event_types.APP_READY, () => { window.readyProbe.late++; });
            await new Promise(resolve => window.setTimeout(resolve, 500));
            return window.readyProbe;
        });
        expect(probe.order).toEqual(['EXTENSION_SETTINGS_LOADED', 'SETTINGS_LOADED', 'APP_INITIALIZED', 'APP_READY']);
        expect(probe.atReady).toEqual([{ home: true, characters: true, chat: null, settingsReady: true, otherExtensions: true }]);
        expect(probe.late).toBe(1);
        expect(app.navigationErrors).toEqual([]);
    });
}
