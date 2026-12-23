/* global document, window */
/**
 * Bundled presets contain {{dialoguecolors}}. A reply sent from the page must never
 * carry that text to the model while Dialogue Colors is off, however it was turned
 * off, and must carry the same instruction as ever while it is on.
 */
import { expect } from '@playwright/test';
import { test, waitForAgentsFirstStart } from './neconyan-conversation-durable-fixture.js';

test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(240000);

const EXTENSION = 'third-party/sillytavern-character-colors';
const SOURCE = `/scripts/extensions/${EXTENSION}/src`;
const MARKED = /DC-MARKER-BEFORE ([\s\S]*?) DC-MARKER-AFTER/;

async function openRoleplay(app, { modern, listDisabled = false }) {
    const account = await app.account({ activeConnection: true, configureSettings(settings) {
        settings.power_user.experimental_macro_engine = modern;
        settings.power_user.collapse_newlines = false;
        if (listDisabled) settings.extension_settings.disabledExtensions.push(EXTENSION);
        settings.oai_settings.prompts = [...settings.oai_settings.prompts, { identifier: 'dc-macro-marker',
            name: 'Dialogue colours marker', content: 'DC-MARKER-BEFORE {{dialoguecolors}} DC-MARKER-AFTER',
            role: 'system', system_prompt: false, injection_position: 0, injection_depth: 4, injection_order: 100 }];
        settings.oai_settings.prompt_order.find(item => String(item.character_id) === '100001').order
            .push({ identifier: 'dc-macro-marker', enabled: true });
    } });
    const page = await account.open({ workspace: false, readyTimeout: 120000 });
    await page.addLocatorHandler(page.locator('#qig-setup-wizard'), wizard => wizard.locator('button').last().click());
    // Legacy macro mode offers to switch the new engine on. Decline, as someone keeping the old mode would.
    await page.addLocatorHandler(page.locator('dialog.popup[open]', { hasText: 'Experimental Macro Engine' }),
        dialog => dialog.locator('.popup-button-cancel').click());
    await waitForAgentsFirstStart(page);
    await selectCharacter(page, account.avatar);
    // The page really runs in the macro mode this case names.
    expect(await page.evaluate(async () => (await import('/scripts/power-user.js')).power_user.experimental_macro_engine)).toBe(modern);
    return { account, page };
}

async function selectCharacter(page, avatar) {
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        await core.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, avatar);
}

/** Press the extension's own Enabled checkbox. */
async function setEnabled(page, enabled) {
    await page.waitForFunction(() => window.__dialogueColorsRuntime_v1?.initialized === true && document.getElementById('dc-enabled'));
    await page.evaluate(enabled => {
        const box = document.getElementById('dc-enabled');
        if (box.checked !== enabled) box.click();
    }, enabled);
    expect(await page.evaluate(async source => (await import(`${source}/state.js`)).settings.enabled, SOURCE)).toBe(enabled);
}

/** Choose the prompt-based colouring and return the instruction the preset should deliver. */
async function promptColouring(page) {
    const instruction = await page.evaluate(async source => {
        const { settings } = await import(`${source}/state.js`);
        Object.assign(settings, { coloringEngine: 'llm', promptMode: 'inject', autoPromptMode: true, themeMode: 'dark', colorTheme: 'neon' });
        return (await import(`${source}/main.js`)).resolveDialogueColorsMacro();
    }, SOURCE);
    expect(instruction).toContain('[Dialogue Colors');
    return instruction;
}

/** Send from the composer and return what the model received between the markers. */
async function sentInstruction(app, page, text) {
    const own = () => app.provider.calls.filter(call => call.messages?.some(message => String(message.content).includes(text)));
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
    await expect.poll(() => own().length, { timeout: 60000 }).toBeGreaterThan(0);
    await expect.poll(() => page.evaluate(async () => (await import('/script.js')).is_send_press), { timeout: 60000 }).toBe(false);
    const prompt = own()[0].messages.map(message => String(message.content)).join('\n');
    const marked = prompt.match(MARKED);
    expect(marked, prompt).toBeTruthy();
    return { marked: marked[1], leaks: prompt.split('{{dialoguecolors}}').length - 1 };
}

const NOTHING = { marked: '', leaks: 0 };

/** These replies must come from the page itself, not from the server-run path. */
function watchServerReplies(page) {
    const submitted = [];
    page.on('request', request => { if (/\/api\/roleplay\/(?:workflow|group)\/submit$/.test(request.url())) submitted.push(request.url()); });
    return submitted;
}

for (const modern of [true, false]) {
    const mode = modern ? 'modern' : 'legacy';

    test(`${mode} macros: switching Dialogue Colors off sends nothing and switching it on again restores the instruction`, async ({ app }) => {
        const { page } = await openRoleplay(app, { modern });
        const serverReplies = watchServerReplies(page);
        await setEnabled(page, true);
        const instruction = await promptColouring(page);
        expect(await sentInstruction(app, page, 'Reply while on.')).toEqual({ marked: instruction, leaks: 0 });
        await setEnabled(page, false);
        expect(await sentInstruction(app, page, 'Reply while off.')).toEqual(NOTHING);
        await setEnabled(page, true);
        const restored = await promptColouring(page);
        expect(await sentInstruction(app, page, 'Reply while on again.')).toEqual({ marked: restored, leaks: 0 });
        expect(serverReplies).toEqual([]);
    });

    test(`${mode} macros: a page that loads with Dialogue Colors off sends nothing until it is switched on`, async ({ app }) => {
        const { account, page } = await openRoleplay(app, { modern });
        await setEnabled(page, false);
        await page.reload();
        await page.waitForFunction(() => window.durableFixtureAppReady === true, null, { timeout: 60000 });
        await selectCharacter(page, account.avatar);
        const serverReplies = watchServerReplies(page);
        await setEnabled(page, false);
        expect(await sentInstruction(app, page, 'Reply after loading off.')).toEqual(NOTHING);
        await setEnabled(page, true);
        const instruction = await promptColouring(page);
        expect(await sentInstruction(app, page, 'Reply after switching on.')).toEqual({ marked: instruction, leaks: 0 });
        expect(serverReplies).toEqual([]);
    });

    test(`${mode} macros: a page that loads with Dialogue Colors disabled in the Extensions list sends nothing`, async ({ app }) => {
        const { page } = await openRoleplay(app, { modern, listDisabled: true });
        const serverReplies = watchServerReplies(page);
        // The extension's own code really did not run.
        expect(await page.evaluate(() => typeof window.__dialogueColorsRuntime_v1)).toBe('undefined');
        expect(await sentInstruction(app, page, 'Reply without the extension.')).toEqual(NOTHING);
        expect(serverReplies).toEqual([]);
    });

    test(`${mode} macros: disabling Dialogue Colors in the Extensions list sends nothing before the page reloads`, async ({ app }) => {
        const { page } = await openRoleplay(app, { modern });
        const serverReplies = watchServerReplies(page);
        await setEnabled(page, true);
        const instruction = await promptColouring(page);
        // The list's switch makes this same call and leaves the reload until its window closes.
        const disable = name => page.evaluate(async name => (await import('/scripts/extensions.js')).disableExtension(name, false), name);
        await disable('third-party/Neconyan-Terminal-UI');
        expect(await sentInstruction(app, page, 'Reply after disabling another.')).toEqual({ marked: instruction, leaks: 0 });
        await disable(EXTENSION);
        expect(await sentInstruction(app, page, 'Reply after disabling it.')).toEqual(NOTHING);
        expect(serverReplies).toEqual([]);
    });
}
