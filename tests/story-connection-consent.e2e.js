/* global document, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { FIRST, add, backToStories, consentQuestion, expectStoryOpen, idle, openPage, openStart, openStory, passages, startBlank, tabTo } from './story-standalone-helpers.js';

test.describe.configure({ timeout: 240000 });

const MODULES = '/scripts/extensions/third-party/Neconyan-Story-Mode/src/';
const SAVED = { id: 'writer', name: 'My writer', api: 'custom', mode: 'cc', model: 'writer-model' };

/** Binds tools to saved connections the way Role Routing stores them. */
function bound(bindings, { writer = false } = {}) {
    return (saved) => {
        const { profiles } = saved.extension_settings.connectionManager;
        if (writer) profiles.push({ ...SAVED, 'api-url': profiles[0]['api-url'] });
        saved.extension_settings['Neconyan-Story-Mode'] = {
            ...saved.extension_settings['Neconyan-Story-Mode'],
            roleBindings: Object.fromEntries(Object.entries(bindings).map(([role, id]) => [role, { connectionProfileId: id }])),
        };
    };
}

const replyWith = (app, text) => {
    app.provider.mode.reply = { choices: [{ message: { content: text } }] };
};

const agree = (page) => consentQuestion(page).locator('.popup-button-ok').click();
const refuse = (page) => consentQuestion(page).locator('.popup-button-cancel').click();
const consents = (page) => page.evaluate(async (root) => (await import(root + 'api.js')).connectionConsents(), MODULES);

/** Asks for suggestions, which run on the Prewriter's connection. */
const suggest = (page) => page.evaluate(async (root) => {
    const { suggestDirections } = await import(root + 'directions.js');
    window.storySuggestion = suggestDirections().then(() => 'answered', error => error.name);
}, MODULES);
const suggestion = (page) => page.evaluate(() => window.storySuggestion);

test('a blank story asks before it swaps the saved writing connection, once per story and connection', async ({ app }) => {
    const account = await app.account({ activeConnection: true, seedConversation: false, configureSettings: bound({ continuation: 'writer' }, { writer: true }) });
    const page = await openPage(account);
    await openStart(page);
    await startBlank(page, 'The Lamplighter');
    await add(page, FIRST);
    replyWith(app, ' A bell rang below.');

    await page.locator('#sbstory-continue').click();
    await expect(consentQuestion(page)).toContainText('My writer (custom, writer-model)');
    await expect(consentQuestion(page)).toContainText('Durable fixture (custom,');
    await expect(consentQuestion(page)).toContainText('can\'t be used in a blank story yet');
    await refuse(page);
    await idle(page);
    expect(app.provider.calls).toHaveLength(0);
    expect(await passages(page)).toEqual([FIRST]);
    expect(await consents(page)).toEqual([]);

    await page.locator('#sbstory-continue').click();
    await agree(page);
    await expect.poll(() => app.provider.calls.length).toBe(1);
    await idle(page);
    await expect(page.locator('#sbstory-save')).toHaveText('Saved');
    expect(await consents(page)).toEqual([expect.objectContaining({ role: 'continuation', saved: 'writer', use: expect.objectContaining({ profile: 'durable', provider: 'custom' }) })]);

    // Agreed once: the next passage doesn't ask.
    await page.locator('#sbstory-continue').click();
    await expect.poll(() => app.provider.calls.length).toBe(2);
    await idle(page);

    // Another active model is another pair.
    await page.evaluate(() => { window.SillyTavern.getContext().chatCompletionSettings.custom_model = 'other-model'; });
    await page.locator('#sbstory-continue').click();
    await expect(consentQuestion(page)).toContainText('other-model');
    await refuse(page);
    await idle(page);
    expect(app.provider.calls).toHaveLength(2);

    // Another tool in the same story still needs its own answer.
    await suggest(page);
    await expect(consentQuestion(page)).toBeVisible();
    await refuse(page);
    expect(await suggestion(page)).toBe('AbortError');
    expect(app.provider.calls).toHaveLength(2);

    // Another story starts without the first one's answer.
    await backToStories(page);
    await startBlank(page, 'The Ferry');
    await add(page, FIRST);
    await page.locator('#sbstory-continue').click();
    await expect(consentQuestion(page)).toBeVisible();
    await refuse(page);
    await idle(page);
    expect(app.provider.calls).toHaveLength(2);
    await backToStories(page);
    await openStory(page, 'The Lamplighter');
    expect(await consents(page)).toHaveLength(1);
});

test('Forget takes a connection choice back', async ({ app }) => {
    const account = await app.account({ activeConnection: true, seedConversation: false });
    const page = await openPage(account);
    await openStart(page);
    await startBlank(page, 'The Lamplighter');
    await add(page, FIRST);
    replyWith(app, ' A bell rang below.');
    await page.locator('#sbstory-continue').click();
    await agree(page);
    await expect.poll(() => app.provider.calls.length).toBe(1);
    await idle(page);
    await expect(page.locator('#sbstory-save')).toHaveText('Saved');

    const forget = page.locator('.sbstory-consent-forget');
    await expect(forget).toHaveCount(1);
    await expect(page.locator('.sbstory-consent-row')).toContainText('Durable fixture');
    // By keyboard, the way there and back: Settings opens from More, and focus stays in the settings afterwards.
    await page.locator('#sbstory-more-button').click();
    await page.locator('#sbstory-studio-menu button', { hasText: 'Settings' }).click();
    await expect(forget).toBeVisible();
    await page.locator('#sbstory-settings').locator('input, button, select, textarea').first().focus();
    await tabTo(page, forget);
    await page.keyboard.press('Enter');
    await expect(forget).toHaveCount(0);
    expect(await consents(page)).toEqual([]);
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('#sbstory-settings')))).toBe(true);
    await page.keyboard.press('Escape');

    await page.locator('#sbstory-continue').click();
    await expect(consentQuestion(page)).toBeVisible();
    await refuse(page);
    await idle(page);
    expect(app.provider.calls).toHaveLength(1);
});

test('a missing saved connection sends nothing until the writer agrees, in card and blank stories', async ({ app }) => {
    const account = await app.account({ activeConnection: true, seedConversation: false, configureSettings: bound({ continuation: 'gone', prewriter: 'gone' }) });
    const page = await openPage(account);
    await openStart(page);
    await startBlank(page, 'The Lamplighter');
    await add(page, FIRST);
    await suggest(page);
    await expect(consentQuestion(page)).toContainText('The saved connection for Prewriter, a saved connection that no longer exists, can\'t be used right now');
    await refuse(page);
    expect(await suggestion(page)).toBe('AbortError');
    expect(app.provider.calls).toHaveLength(0);

    await page.evaluate(async () => {
        const context = window.SillyTavern.getContext();
        await context.selectCharacterById(context.characters.findIndex(item => item.name === 'Durable Nova'));
        await window.NeconyanModeLifecycle.story.setEnabled(true);
    });
    await expectStoryOpen(page);
    expect(await page.evaluate(() => window.SillyTavern.getContext().standaloneStory)).toBeNull();
    await page.locator('#send_textarea').fill(FIRST);
    await page.locator('#sbstory-add').click();
    await expect(page.locator('#send_textarea')).toHaveValue('');
    const before = await passages(page);

    await suggest(page);
    await expect(consentQuestion(page)).toContainText('a saved connection that no longer exists');
    await refuse(page);
    expect(await suggestion(page)).toBe('AbortError');
    await page.locator('#sbstory-continue').click();
    await expect(consentQuestion(page)).toContainText('This story\'s writing connection');
    await refuse(page);
    await idle(page);
    expect(app.provider.calls).toHaveLength(0);
    expect(await passages(page)).toEqual(before);

    replyWith(app, ' A bell rang below.');
    await page.locator('#sbstory-continue').click();
    await agree(page);
    await expect.poll(() => app.provider.calls.length).toBe(1);
    await idle(page);
    await expect.poll(async () => (await passages(page)).join(' ')).toContain('A bell rang below.');
    expect(await page.evaluate(() => document.querySelectorAll('dialog.popup[open]').length)).toBe(0);
});
