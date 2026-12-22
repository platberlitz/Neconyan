/* global window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { openMacros, savedMacroState, selectMacroCharacter } from './macro-enhanced-native-helpers.js';

test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(180000);

/** Finish legitimate settings and chat writes without filtering the preview window. */
async function settlePersistence(page) {
    expect(await page.evaluate(async () => {
        const core = await import('/script.js');
        const { cancelDebounce } = await import('/scripts/utils.js');
        // Chat/character saves can schedule a settings write; finish them first,
        // then cancel that debounce and save the settled settings last.
        if (!await core.flushPendingChatSavesForNavigation()) return false;
        cancelDebounce(core.saveSettingsDebounced);
        return core.saveSettings(0, { returnResult: true });
    })).toBe(true);
}

test('A dirty pronoun draft cannot overwrite the newly selected persona', async ({ app }) => {
    const { page, workbench } = await openMacros(app, false, { configureSettings: settings => {
        settings.power_user.personas[settings.user_avatar] = 'First persona';
        settings.power_user.personas['macro-second.png'] = 'Second persona';
        settings.extension_settings.MacroEnhanced = {
            ...settings.extension_settings.MacroEnhanced,
            pronouns: { personas: { [settings.user_avatar]: 'she/her', 'macro-second.png': 'they/them' } },
        };
    } });
    const first = await page.evaluate(() => window.SillyTavern.getContext().userAvatar);
    await workbench.getByRole('tab', { name: 'Setup', exact: true }).click();
    const input = workbench.locator('.me-pronoun-input').first();
    await expect(input).toHaveValue('she/her');
    await input.fill('he/him');
    await page.evaluate(async () => {
        const { setUserAvatar } = await import('/scripts/personas.js');
        await setUserAvatar('macro-second.png', { toastPersonaNameChange: false, readOnlyRoute: true });
    });
    await expect(input).toHaveValue('he/him');
    await expect(input.locator('..').getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
    const notice = workbench.locator('.me-pronoun-draft:visible');
    await expect(notice).toContainText('First persona');
    await notice.getByRole('button', { name: 'Save pronouns for First persona', exact: true }).click();
    await expect(input).toHaveValue('they/them');
    expect(await page.evaluate(first => {
        const saved = window.SillyTavern.getContext().extensionSettings.MacroEnhanced.pronouns.personas;
        return [saved[first], saved['macro-second.png']];
    }, first)).toEqual(['he/him', 'they/them']);
    expect(app.provider.calls).toHaveLength(0);
});

test('Shorthand and frozen previews produce real results without leaving saved state', async ({ app }) => {
    const { page, account, workbench } = await openMacros(app);
    // The rail is ready before startup finishes. Wait for the app-ready event, or
    // startup account-storage writes can schedule their delayed settings save
    // after the flush below and land while previews are being measured.
    await page.waitForFunction(async () => {
        const { eventSource, event_types } = await import('/scripts/events.js');
        return eventSource.autoFireLastArgs.has(event_types.APP_READY);
    }, undefined, { timeout: 60000 });
    await selectMacroCharacter(page, account.avatar);
    // Settle settings and chat writes caused by opening the workbench and selecting
    // the character. These are legitimate startup writes, not preview writes.
    await settlePersistence(page);
    // Installing a fake clock after startup cannot cancel timers created by the
    // native clock. Let the real startup debounces finish before observing saves.
    await page.waitForTimeout(2000);
    await settlePersistence(page);
    const saves = [];
    page.on('request', request => {
        if (request.method() === 'POST' && /\/api\/(?:(?:chats|groups)\/.*save|settings\/save)$/.test(new URL(request.url()).pathname)) {
            saves.push(request.url());
        }
    });
    const before = await savedMacroState(page);
    // The initial character greeting can advance its counter after the Playground opens.
    // Start this preview from the settled chat so its change list measures the input below.
    await workbench.getByRole('button', { name: 'Start fresh', exact: true }).click();
    await expect(workbench.locator('.me-changes .me-section-note')).toHaveText('Nothing would change.');
    await expect.poll(() => savedMacroState(page)).toBe(before);
    const input = workbench.getByLabel('Macro text', { exact: true });
    await input.fill('{{.hp = 5}}{{.hp}} / {{$score = 7}}{{$score}} / {{freeze::trial::hello}}');
    await expect(workbench.locator('.me-result-output')).toHaveText('5 / 7 / hello');
    await expect(workbench.locator('.me-changes-name')).toHaveText(['hp', 'score', 'frozen:trial']);
    await expect(workbench.locator('.me-changes .me-section-note')).toHaveText('Values that would change: 3. Nothing is saved.');
    await expect.poll(() => savedMacroState(page)).toBe(before);
    await input.press('Control+Enter');
    await expect(workbench.locator('.me-result-output')).toHaveText('5 / 7 / hello');
    await expect.poll(() => savedMacroState(page)).toBe(before);
    // Observe longer than the real one-second save debounce; no preview write
    // may reach the server, even after its delayed callbacks have had time to run.
    await page.waitForTimeout(1500);
    expect(saves).toEqual([]);
    await input.fill('{{setvar::hp::5}}{{.hp}} / {{.hp = 9}}{{getvar::hp}} / {{setglobalvar::score::3}}{{$score}} / {{$score += 2}}{{getglobalvar::score}}');
    await expect(workbench.locator('.me-result-output')).toHaveText('5 / 9 / 3 / 5');
    await page.waitForTimeout(1500);
    expect(saves).toEqual([]);
    expect(await savedMacroState(page)).toBe(before);
    expect(app.provider.calls).toHaveLength(0);
});

test('Chat values and counters refresh after commands and generation events', async ({ app }) => {
    const { page, account, workbench } = await openMacros(app);
    await selectMacroCharacter(page, account.avatar);
    await workbench.getByRole('tab', { name: 'This chat', exact: true }).click();
    const panel = workbench.locator('#me-panel-chat');
    await page.evaluate(() => window.SillyTavern.getContext().substituteParams('{{freeze::liveRefresh::a saved value}}'));
    await expect(panel.getByText('liveRefresh', { exact: true })).toBeVisible();
    await page.evaluate(async () => {
        await window.SillyTavern.getContext().executeSlashCommandsWithOptions('/me-unfreeze liveRefresh');
    });
    await expect(panel.getByText('liveRefresh', { exact: true })).toHaveCount(0);
    const count = await page.evaluate(async () => {
        const ctx = window.SillyTavern.getContext();
        const before = ctx.chatMetadata.MacroEnhanced.counters.generations;
        await ctx.eventSource.emit(ctx.eventTypes.GENERATION_STARTED, 'normal', {}, false);
        return before + 1;
    });
    await expect(panel).toContainText(`Generations: ${count}.`);
    await workbench.getByRole('tab', { name: 'Setup', exact: true }).click();
    await page.evaluate(async () => {
        await window.SillyTavern.getContext().executeSlashCommandsWithOptions('/me-workbench');
    });
    await expect(workbench.getByRole('tab', { name: 'Playground', exact: true })).toHaveAttribute('aria-selected', 'true');
    expect(app.provider.calls).toHaveLength(0);
});

test('Reopening a one-message chat does not recount the greeting or schedule a metadata save', async ({ app }) => {
    const { page, account, workbench } = await openMacros(app);
    await page.waitForFunction(async () => {
        const { eventSource, event_types } = await import('/scripts/events.js');
        return eventSource.autoFireLastArgs.has(event_types.APP_READY);
    }, undefined, { timeout: 60000 });
    await selectMacroCharacter(page, account.avatar);
    await settlePersistence(page);
    await page.waitForTimeout(2000);
    await settlePersistence(page);

    const beforeReopen = await page.evaluate(() => {
        const ctx = window.SillyTavern.getContext();
        return {
            chatFile: ctx.getCurrentChatId(),
            state: JSON.stringify(ctx.chatMetadata.MacroEnhanced),
            counters: { ...ctx.chatMetadata.MacroEnhanced.counters },
        };
    });
    expect(beforeReopen.counters.charMessages).toBe(1);
    expect(beforeReopen.counters.userMessages).toBe(0);

    await page.evaluate(() => {
        window.__meMetadataSaveCalls = 0;
        const ctx = window.SillyTavern.getContext();
        const original = ctx.saveMetadataDebounced;
        ctx.saveMetadataDebounced = function (...args) {
            window.__meMetadataSaveCalls += 1;
            return original.apply(this, args);
        };
    });

    await page.evaluate(async name => {
        const core = await import('/script.js');
        await core.openCharacterChat(name);
    }, beforeReopen.chatFile);
    await page.waitForTimeout(1500);

    const afterReopen = await page.evaluate(() => {
        const ctx = window.SillyTavern.getContext();
        return {
            metadataSaveCalls: window.__meMetadataSaveCalls,
            state: JSON.stringify(ctx.chatMetadata.MacroEnhanced),
            counters: { ...ctx.chatMetadata.MacroEnhanced.counters },
        };
    });
    expect(afterReopen.metadataSaveCalls).toBe(0);
    expect(afterReopen.counters.charMessages).toBe(1);
    expect(afterReopen.counters.userMessages).toBe(0);
    expect(afterReopen.state).toBe(beforeReopen.state);

    await workbench.getByRole('tab', { name: 'This chat', exact: true }).click();
    await expect(workbench.locator('#me-panel-chat')).toContainText('Your messages: 0. Replies: 1. Swipes: 0. Generations: 0.');
    expect(app.provider.calls).toHaveLength(0);
});
