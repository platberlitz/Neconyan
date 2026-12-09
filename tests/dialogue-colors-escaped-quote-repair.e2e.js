/* global window, getComputedStyle */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

// eslint-disable-next-line playwright/no-skipped-test -- This fixture must use an explicitly disposable server.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(180000);

const extension = '/scripts/extensions/third-party/sillytavern-character-colors/src';
const MAKIMA = '#ff9a3c';
const DENJI = '#70cfff';
// A reply saved by the older Agents 'Combined reply' bug: every quote, tag attributes included, carries a backslash.
const DAMAGED = String.raw`<font color=\"${MAKIMA}\">\"You are,\"</font> Makima says. <font color=\"${MAKIMA}\">\"You're far too easy to read.\"</font>

<font color=\"${DENJI}\">\"Because you keep talkin'-\"</font> Denji mutters.`;
const REPAIRED = DAMAGED.replaceAll('\\"', '"');
const OLDER_SWIPE = String.raw`<font color=\"${DENJI}\">\"Later,\"</font> Denji says.`;
const CODE = String.raw`Pochita taps the note: ${'`'}printf("\"woof\"")${'`'} still prints quotes.`;
const rgb = hex => `rgb(${[1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).join(', ')})`;

async function openDamagedChat(app, { phone, engine }) {
    const account = await app.account({ phone });
    const page = await account.open({ workspace: false });
    await page.evaluate(({ avatar, extension, engine, messages }) => {
        // Observe completion separately: Chromium can report 'Promise was collected' on a long evaluate.
        const state = window.__dcQuoteSetup = { done: false, error: null };
        (async () => {
            const core = await import('/script.js');
            const dc = await import(`${extension}/state.js`);
            await dc.runtimeState.ready;
            const quiet = () => Object.assign(dc.settings, {
                enabled: true, autoColorize: false, llmAttributionCheck: false,
                autoScanNewMessages: false, keepCardCharacter: false, autoPersonaCharacter: false,
            });
            quiet();
            await core.getCharacters();
            await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
            const template = core.chat[0];
            const message = (mes, extra = {}) => ({ ...template, name: 'Makima', mes, swipes: undefined, swipe_id: undefined, extra: {}, ...extra });
            core.chat.splice(0, core.chat.length,
                message(messages.damaged, { swipes: [messages.damaged, messages.olderSwipe], swipe_id: 0 }),
                message(messages.code),
            );
            if (!await core.saveChatConditional()) throw new Error('The damaged chat was not saved.');
            await core.reloadCurrentChat();
            // Opening a chat reloads its colour settings, so pick the engine afterwards, as the panel does.
            quiet();
            const picker = window.document.getElementById('dc-engine');
            picker.value = engine;
            picker.dispatchEvent(new Event('change'));
            if (dc.isDomEngine() !== (engine === 'dom')) throw new Error(`Dialogue Colors did not switch to ${engine}.`);
            window.NeconyanExtensions.focusUnit('Dialogue Colors');
        })().then(() => { state.done = true; }, error => {
            state.error = error.stack || error.message || String(error);
            state.done = true;
        });
    }, { avatar: account.avatar, extension, engine, messages: { damaged: DAMAGED, olderSwipe: OLDER_SWIPE, code: CODE } });
    await page.waitForFunction(() => window.__dcQuoteSetup.done);
    expect(await page.evaluate(() => window.__dcQuoteSetup.error)).toBeNull();
    await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toContainText('\\"You are,\\"');
    return page;
}

const savedChat = page => page.evaluate(() => window.SillyTavern.getContext().chat.map(message => ({ mes: message.mes, swipes: message.swipes })));
const reloadSavedChat = page => page.evaluate(async () => {
    await (await import('/script.js')).reloadCurrentChat();
    return window.SillyTavern.getContext().chat.map(message => ({ mes: message.mes, swipes: message.swipes }));
});

async function pressRecolor(page, phone) {
    const press = locator => phone ? locator.tap() : locator.click();
    const section = page.locator('#dc-page-process');
    if (!await section.evaluate(element => element.open)) await press(section.locator(':scope > summary'));
    await expect(section).toHaveAttribute('open', '');
    await page.locator('#dc-recolor').scrollIntoViewIfNeeded();
    await press(page.locator('#dc-recolor'));
    return press;
}

for (const { engine, phone } of [{ engine: 'dom', phone: true }, { engine: 'dom', phone: false }, { engine: 'llm', phone: false }, { engine: 'llm', phone: true }]) {
    const viewport = phone ? 'phone' : 'desktop';
    test(`${viewport} ${engine} Recolor entire chat fixes quotes saved with backslashes and can undo it`, async ({ app }) => {
        const page = await openDamagedChat(app, { phone, engine });
        const press = await pressRecolor(page, phone);
        if (engine === 'llm') {
            const dialog = page.locator('.dc-dialog');
            await expect(dialog).toContainText('Quotes saved with a stray backslash');
            await press(dialog.locator('[data-dialog-value="confirm"]'));
        }

        const toast = page.locator('#toast-container .toast-info', { hasText: 'Fixed escaped quotes in 1 message.' });
        await expect(toast).toBeVisible();
        await expect.poll(async () => (await savedChat(page))[0].mes.includes('\\')).toBe(false);

        // The shown reply is fixed, its older swipe and the code sample in the next message are left alone.
        const [fixed, code] = await savedChat(page);
        if (engine === 'dom') expect(fixed.mes).toBe(REPAIRED);
        expect(fixed.mes).toContain('"You are,"');
        expect(fixed.swipes).toEqual([fixed.mes, OLDER_SWIPE]);
        expect(code.mes).toBe(CODE);

        // On screen the quotes show without backslashes and each line keeps its saved colour.
        const text = page.locator('#chat .mes[mesid="0"] .mes_text');
        await expect(text).not.toContainText('\\');
        await expect(text).toContainText('"You are,"');
        const colours = await text.locator('font').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).color));
        expect(colours).toHaveLength(3);
        expect(colours).not.toContain('rgb(0, 112, 255)');
        if (engine === 'dom') expect(colours).toEqual([rgb(MAKIMA), rgb(MAKIMA), rgb(DENJI)]);

        if (engine === 'llm') {
            // The fix is saved with the chat.
            await expect.poll(async () => (await reloadSavedChat(page))[0].mes).toBe(fixed.mes);
            return;
        }
        // The toast puts the damaged text back when pressed, and that is saved too.
        await press(toast.locator('.dc-undo-message'));
        await expect.poll(async () => (await savedChat(page))[0].mes).toBe(DAMAGED);
        await expect.poll(async () => (await reloadSavedChat(page))[0]).toEqual({ mes: DAMAGED, swipes: [DAMAGED, OLDER_SWIPE] });
    });
}

test('desktop Recolor entire chat leaves a chat without escaped quotes as it was', async ({ app }) => {
    const page = await openDamagedChat(app, { phone: false, engine: 'dom' });
    await page.evaluate(async () => {
        const core = await import('/script.js');
        core.chat.splice(0, 1);
        await core.saveChatConditional();
        await core.reloadCurrentChat();
    });
    await pressRecolor(page, false);
    await expect.poll(async () => (await reloadSavedChat(page)).map(message => message.mes)).toEqual([CODE]);
    await expect(page.locator('#toast-container .toast-info', { hasText: 'Fixed escaped quotes' })).toHaveCount(0);
});
