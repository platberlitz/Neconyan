/* global window, document, localStorage, chrome, getComputedStyle */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(360000);
const root = fileURLToPath(new URL('../', import.meta.url));
const screenshots = path.join(root, 'screenshots', 'language-choice');
const marker = 'NeconyanLanguagePolicy.v1';
const acknowledgement = 'NeconyanLanguageChoice.v1';
const portugueseCaption = 'Português (Brasil)';

async function profile(channel, languages, phone = false) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'language-choice-test-'));
    fs.mkdirSync(path.join(directory, 'Default'));
    fs.writeFileSync(path.join(directory, 'Default', 'Preferences'), JSON.stringify({ intl: {
        accept_languages: languages.join(','), selected_languages: languages.join(','),
    } }));
    const context = await chromium.launchPersistentContext(directory, { channel, headless: true, locale: undefined,
        serviceWorkers: 'block', viewport: phone ? { width: 393, height: 852 } : { width: 1280, height: 900 },
        hasTouch: phone, isMobile: phone });
    return { context, page: context.pages()[0], async close() {
        await context.close();
        fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } };
}

async function api(context, url) {
    const token = (await (await context.request.get(url + '/csrf-token')).json()).token;
    return async (route, data = {}) => {
        const response = await context.request.post(url + route, { headers: { 'X-CSRF-Token': token }, data });
        expect(response.ok(), route + ': ' + await response.text()).toBe(true);
        const text = await response.text();
        return text ? JSON.parse(text) : {};
    };
}

async function waitForApp(page) {
    await page.waitForFunction(() => Boolean(window.SillyTavern?.getContext) && !document.getElementById('preloader'), null, { timeout: 120000 });
    // APP_READY runs after the loader has gone; the marker prevents assertions racing the prompt's dynamic import.
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), null, { timeout: 120000 });
}

async function openApp(page, url) {
    await page.goto(url);
    await waitForApp(page);
}

const language = page => page.evaluate(() => window.SillyTavern.getContext().getCurrentLocale());
const localChoice = page => page.evaluate(key => ({
    preference: localStorage.getItem('language'),
    record: JSON.parse(localStorage.getItem(key)),
}), acknowledgement);
const fixedChoice = locale => ({ preference: locale, record: { mode: 'fixed', locale, handled: true } });
const portugueseOptions = picker => picker.locator('option[value^="pt"]');

async function expectPortugueseOption(picker, selected = true) {
    await expect(portugueseOptions(picker)).toHaveCount(1);
    await expect(portugueseOptions(picker)).toHaveAttribute('value', 'pt-br');
    await expect(portugueseOptions(picker)).toHaveText(portugueseCaption);
    if (selected) {
        await expect(picker).toHaveValue('pt-br');
        await expect(picker.locator('option:checked')).toHaveText(portugueseCaption);
    }
}

async function expectAppLocale(page, code) {
    await expect.poll(() => language(page)).toBe(code);
    await expect(page.locator('html')).toHaveAttribute('lang', code);
    await expect(page.locator('#language-choice-prompt')).toHaveCount(0);
}

async function seedProfile(context, { preference = null, record = null }) {
    await context.addInitScript(({ preference, record, acknowledgement }) => {
        if (window.sessionStorage.getItem('m132-seeded')) return;
        if (preference !== null) localStorage.setItem('language', preference);
        if (record !== null) localStorage.setItem(acknowledgement, JSON.stringify(record));
        window.sessionStorage.setItem('m132-seeded', '1');
    }, { preference, record, acknowledgement });
}

async function settingsPicker(page) {
    const picker = page.locator('#ui_language_select');
    if (!await picker.isVisible()) await page.locator('#neconyan-workspace-rail [data-neconyan-route="settings"]').click();
    await expect(picker).toBeVisible();
    return picker;
}

async function chooseAppLanguage(page, picker, value, locale = value) {
    await Promise.all([page.waitForEvent('load'), picker.selectOption(value)]);
    await waitForApp(page);
    await expectAppLocale(page, locale);
}

async function confirmPortugueseOffer(page) {
    const picker = page.locator('#language-choice-select');
    await picker.selectOption('pt-br');
    await expectPortugueseOption(picker);
    const confirm = page.locator('dialog.language-choice-popup .popup-button-ok');
    await expect(confirm).toHaveText('Use Português (Brasil)');
    await Promise.all([page.waitForEvent('load'), confirm.click()]);
    await waitForApp(page);
    await expectAppLocale(page, 'pt-br');
    expect(await localChoice(page)).toEqual(fixedChoice('pt-br'));
}

async function expectFollowingBrowser(page, url, code, caption) {
    await page.goto(url + '/login?noauto=1');
    await expect(page.locator('html')).toHaveAttribute('lang', code);
    const login = page.locator('#loginLanguage');
    await expectPortugueseOption(login, false);
    await expect(login).toHaveValue('browser');
    await expect(login.locator('option:checked')).toHaveText(caption);
    await openApp(page, url);
    await expectAppLocale(page, code);
    const picker = await settingsPicker(page);
    await expectPortugueseOption(picker, false);
    await expect(picker).toHaveValue('');
    await expect(picker.locator('option:checked')).toHaveText(caption);
}

function prepareLanguageSettings(settings, newInstallation = false) {
    settings.firstRun = false;
    settings.accountStorage['NeconyanTutorialStatus.v1'] = 'skipped';
    if (newInstallation) settings.accountStorage[marker] = 'browser';
    else delete settings.accountStorage[marker];
}

async function moveLanguageToTop(context, code, channel) {
    const settings = await context.newPage();
    await settings.goto(channel === 'msedge' ? 'edge://settings/languages' : 'chrome://settings/languages');
    await settings.waitForFunction(() => Boolean(chrome.languageSettingsPrivate));
    await settings.evaluate(value => {
        chrome.languageSettingsPrivate.enableLanguage(value);
        chrome.languageSettingsPrivate.moveLanguage(value, 'TOP');
    }, code);
    await settings.close();
}

for (const channel of ['chromium', 'msedge']) {
    test(`${channel}: migration, existing automatic translations and saved choices`, async ({ app }) => {
        for (const entry of [
            { name: 'new', newInstallation: true, expected: 'de-de' },
            { name: 'existing', prompt: true, expected: 'en' },
            { name: 'skipped-onboarding', firstRun: true, prompt: true, expected: 'en' },
            { name: 'existing-automatic', languages: ['de-DE', 'de', 'en-US', 'en'], expected: 'de-de' },
            { name: 'saved-English', stored: 'en', expected: 'en' },
            { name: 'saved-Italian', stored: 'it-it', expected: 'it-it' },
            { name: 'saved-browser', stored: 'browser', expected: 'de-de' },
            { name: 'dictionary-failed', stored: 'it-it', expected: 'en', failDictionary: true },
        ]) {
            const session = await profile(channel, entry.languages || ['de', 'en-US', 'en']);
            const { context, page } = session;
            try {
                const post = await api(context, app.url);
                await post('/api/users/login', { handle: 'default-user', password: '' });
                const settings = JSON.parse((await post('/api/settings/get')).settings);
                settings.firstRun = Boolean(entry.firstRun);
                settings.accountStorage['NeconyanTutorialStatus.v1'] = 'skipped';
                if (entry.newInstallation) settings.accountStorage[marker] = 'browser';
                else delete settings.accountStorage[marker];
                await post('/api/settings/save', settings);
                if (entry.stored) await context.addInitScript(value => {
                    // Seed once: reloads must read what the actual settings controls subsequently wrote.
                    if (!localStorage.getItem('language') && !localStorage.getItem('NeconyanLanguageChoice.v1')) localStorage.setItem('language', value);
                }, entry.stored);
                if (entry.failDictionary) await page.route('**/locales/**/it-it.json', route => route.abort());
                if (entry.failDictionary) await page.route('**/locales/it-it.json', route => route.abort());
                await openApp(page, app.url);
                await expect.poll(() => language(page), { message: entry.name }).toBe(entry.expected);
                if (entry.prompt) {
                    await expect(page.locator('#language-choice-prompt')).toBeVisible();
                    await expect(page.locator('#language-choice-select')).toHaveValue('de-de');
                    await expect(page.locator('#language-choice-select option')).toHaveCount(19);
                    await expect(page.locator('.popup-button-ok').filter({ hasText: 'Use Deutsch' })).toBeVisible();
                    if (entry.name === 'existing') {
                        await page.keyboard.press('Escape');
                        await expect(page.locator('#language-choice-prompt')).toHaveCount(0);
                        await page.reload();
                        await openApp(page, app.url);
                        await expect.poll(() => language(page)).toBe('en');
                        await expect(page.locator('#language-choice-prompt')).toHaveCount(0);
                        await moveLanguageToTop(context, 'it', channel);
                        await openApp(page, app.url);
                        await expect.poll(() => language(page)).toBe('en');
                        await expect(page.locator('#language-choice-prompt')).toHaveCount(0);
                        // A later settings choice explicitly opts back into browser following.
                        await chooseAppLanguage(page, await settingsPicker(page), '', 'it-it');
                    } else {
                        await confirmPortugueseOffer(page);
                    }
                } else {
                    await expect(page.locator('#language-choice-prompt')).toHaveCount(0);
                }
                if (entry.name === 'new' || entry.name === 'saved-browser') {
                    await moveLanguageToTop(context, 'it', channel);
                    await openApp(page, app.url);
                    await expect.poll(() => language(page)).toBe('it-it');
                    await expect(page.locator('#language-choice-prompt')).toHaveCount(0);
                }
            } finally { await session.close(); }
        }
    });

    test(`${channel}: M132 recorded and explicit browser modes stay selected as the browser language changes`, async ({ app }) => {
        const browserChoice = { preference: 'browser', record: { mode: 'fixed', locale: 'en', handled: true } };
        for (const { choice, expected } of [
            {
                choice: { preference: null, record: { mode: 'browser', locale: 'pt-pt', handled: true } },
                expected: { preference: null, record: { mode: 'browser', locale: 'pt-br', handled: true } },
            },
            { choice: browserChoice, expected: browserChoice },
        ]) {
            const session = await profile(channel, ['pt-BR', 'en-US', 'en']);
            const { context, page } = session;
            try {
                const post = await api(context, app.url);
                await post('/api/users/login', { handle: 'default-user', password: '' });
                const settings = JSON.parse((await post('/api/settings/get')).settings);
                prepareLanguageSettings(settings);
                await post('/api/settings/save', settings);
                await seedProfile(context, choice);
                await expectFollowingBrowser(page, app.url, 'pt-br', 'Seguir o idioma do navegador');
                await moveLanguageToTop(context, 'it', channel);
                await expectFollowingBrowser(page, app.url, 'it-it', 'Segui la lingua del browser');
                expect(await localChoice(page)).toEqual(expected);
            } finally { await session.close(); }
        }
    });

    for (const phone of [false, true]) {
        test(`${channel}: sign-in selector preserves input, focus and preference (${phone ? 'phone' : 'desktop'})`, async ({ app }) => {
            const session = await profile(channel, ['de', 'en-US', 'en'], phone);
            const { context, page } = session;
            try {
                const post = await api(context, app.url);
                await post('/api/users/login', { handle: 'default-user', password: '' });
                await post('/api/users/change-password', { handle: 'default-user', oldPassword: '', newPassword: 'language-fixture' });
                await post('/api/users/create', { handle: 'second', name: 'Second account', password: '', admin: false });
                await context.clearCookies();
                await page.goto(app.url + '/login');
                await expect(page.locator('#loginLanguage option')).toHaveCount(19);
                await expect(page.locator('html')).toHaveAttribute('lang', 'de-de');
                await page.locator('.userSelect').filter({ hasText: 'default-user' }).click();
                await page.locator('#userPassword').fill('language-fixture');
                await page.locator('#userPassword').focus();
                for (const code of ['it-it', 'pt-br', 'en', 'de-de']) {
                    await page.locator('#loginLanguage').selectOption(code);
                    await expect(page.locator('html')).toHaveAttribute('lang', code);
                    await expect(page.locator('#userPassword')).toHaveValue('language-fixture');
                    await expect(page.locator('#userPassword')).toBeFocused();
                }
                // Failed dictionary loading restores English, and does not disturb credentials or sign-in.
                await page.route('**/locales/**/it-it.json', route => route.abort());
                await page.route('**/locales/it-it.json', route => route.abort());
                await page.locator('#loginLanguage').selectOption('it-it');
                await expect(page.locator('html')).toHaveAttribute('lang', 'en');
                await expect(page.locator('h1')).toHaveText('Meowlcome back');
                await expect(page.locator('#userPassword')).toHaveValue('language-fixture');
                await page.locator('#loginLanguage').selectOption('pt-br');
                await expect(page.locator('html')).toHaveAttribute('lang', 'pt-br');
                await expectPortugueseOption(page.locator('#loginLanguage'));
                expect(await localChoice(page)).toEqual(fixedChoice('pt-br'));
                fs.mkdirSync(screenshots, { recursive: true });
                await page.screenshot({ path: path.join(screenshots, `signin-${channel}-${phone ? 'phone' : 'desktop'}-after.png`) });
                const geometry = await page.locator('#loginLanguage').evaluate(select => ({ height: select.getBoundingClientRect().height,
                    overflow: document.documentElement.scrollWidth > window.innerWidth }));
                expect(geometry.height).toBeGreaterThanOrEqual(44);
                expect(geometry.overflow).toBe(false);
                await page.reload();
                await expect(page.locator('html')).toHaveAttribute('lang', 'pt-br');
                await expectPortugueseOption(page.locator('#loginLanguage'));
                expect(await localChoice(page)).toEqual(fixedChoice('pt-br'));
                await page.locator('.userSelect').filter({ hasText: 'default-user' }).click();
                await page.locator('#userPassword').fill('language-fixture');
                await page.locator('#loginButton').click();
                await page.waitForURL(app.url + '/');
                await waitForApp(page);
                await expectAppLocale(page, 'pt-br');
            } finally { await session.close(); }
        });
    }
}

test('M132 an older profile with a pt-BR browser can dismiss the Portuguese offer and keep English', async ({ app }) => {
    const account = await app.account({
        seedConversation: false,
        contextOptions: { locale: 'pt-BR' },
        configureSettings: settings => prepareLanguageSettings(settings),
    });
    const page = await account.open({ workspace: false });
    const prompt = page.locator('dialog.language-choice-popup');
    await expect(prompt).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    expect(await language(page)).toBe('en');
    expect(await localChoice(page)).toEqual({ preference: null, record: { mode: 'legacy', locale: 'en', handled: false } });
    await expectPortugueseOption(prompt.locator('#language-choice-select'));
    await expect(prompt.locator('.popup-button-ok')).toHaveText('Use Português (Brasil)');
    await prompt.getByRole('button', { name: 'Keep English', exact: true }).click();
    await expect(prompt).toHaveCount(0);
    expect(await localChoice(page)).toEqual(fixedChoice('en'));
    await page.reload();
    await waitForApp(page);
    await expectAppLocale(page, 'en');
    const picker = await settingsPicker(page);
    await expect(picker).toHaveValue('en');
    await expect(picker.locator('option:checked')).toHaveText('English');
});

for (const entry of [
    {
        name: 'an older profile matching pt-PT', browser: 'pt-PT', newInstallation: false,
        mode: 'legacy', value: 'pt-br', caption: portugueseCaption,
    },
    {
        name: 'a marked new profile following pt-BR', browser: 'pt-BR', newInstallation: true,
        mode: 'browser', value: '', caption: 'Seguir o idioma do navegador',
    },
]) {
    test(`M132 ${entry.name} starts in Brazilian Portuguese without an offer`, async ({ app }) => {
        const account = await app.account({
            seedConversation: false,
            contextOptions: { locale: entry.browser },
            configureSettings: settings => prepareLanguageSettings(settings, entry.newInstallation),
        });
        const page = await account.open({ workspace: false });
        await expectAppLocale(page, 'pt-br');
        expect(await localChoice(page)).toEqual({
            preference: null, record: { mode: entry.mode, locale: 'pt-br', handled: true },
        });
        const picker = await settingsPicker(page);
        await expectPortugueseOption(picker, false);
        await expect(picker).toHaveValue(entry.value);
        await expect(picker.locator('option:checked')).toHaveText(entry.caption);
    });
}

test('M132 the app uses one canonical Portuguese option with cached or mixed indexes', async ({ app }) => {
    const account = await app.account({
        seedConversation: false,
        contextOptions: { locale: 'en-US' },
        configureSettings: settings => prepareLanguageSettings(settings),
    });
    await seedProfile(account.context, { record: { mode: 'fixed', locale: 'pt-pt', handled: true } });
    const old = { lang: 'pt-pt', display: portugueseCaption };
    const conflicting = { ...old, display: 'Legacy metadata appears here' };
    const canonical = { lang: 'pt-br', display: portugueseCaption };
    let index = [old];
    await account.context.route('**/locales/lang.json', route => route.fulfill({ json: index }));
    const page = await account.context.newPage();
    for (const languages of [[old], [conflicting, canonical], [canonical, conflicting]]) {
        index = languages;
        await openApp(page, app.url);
        await expectAppLocale(page, 'pt-br');
        await expectPortugueseOption(await settingsPicker(page));
        expect(await localChoice(page)).toEqual({ preference: null, record: { mode: 'fixed', locale: 'pt-br', handled: true } });
    }
});

/** Records browser POST attempts and their outcomes, including requests aborted during a reload. */
function observeSettingsSaves(context) {
    const requests = new Map();
    const pending = new Set();
    let lastEvent = Date.now();
    let phase = 'initial';
    context.on('request', request => {
        if (new URL(request.url()).pathname !== '/api/settings/save' || request.method() !== 'POST') return;
        const data = request.postDataJSON();
        requests.set(request, { phase, accountStorage: data?.accountStorage, fields: Object.keys(data ?? {}) });
        pending.add(request);
        lastEvent = Date.now();
    });
    context.on('response', response => {
        const entry = requests.get(response.request());
        if (entry) entry.status = response.status();
    });
    const finish = (request, failure) => {
        const entry = requests.get(request);
        if (!entry) return;
        if (failure) entry.failure = failure;
        pending.delete(request);
        lastEvent = Date.now();
    };
    context.on('requestfinished', request => finish(request));
    context.on('requestfailed', request => finish(request, request.failure()?.errorText));
    return {
        get entries() { return [...requests.values()]; },
        phase(label) { phase = label; },
        async settle() {
            // Allow the normal one-second settings debounce and requests already in flight to finish.
            const started = Date.now();
            await expect.poll(() => pending.size === 0 && Date.now() - Math.max(started, lastEvent) >= 2000, {
                timeout: 15000, message: 'Browser settings requests settle',
            }).toBe(true);
        },
    };
}

test('M132 two separately signed-in browsers keep their interface language out of account settings', async ({ app, browser }, testInfo) => {
    const account = await app.account({
        seedConversation: false,
        contextOptions: { locale: 'en-US' },
        configureSettings: settings => prepareLanguageSettings(settings),
    });
    const contextB = account.context;
    const savesB = observeSettingsSaves(contextB);
    await seedProfile(contextB, { preference: 'browser' });
    const pageB = await account.open({ workspace: false });
    const pickerB = await settingsPicker(pageB);
    await expect(pickerB).toHaveValue('');
    await chooseAppLanguage(pageB, pickerB, 'en');
    expect(await localChoice(pageB)).toEqual(fixedChoice('en'));
    await savesB.settle();
    const readAccount = await api(contextB, app.url);
    const before = JSON.parse((await readAccount('/api/settings/get')).settings);
    expect(before.accountStorage).toMatchObject({
        'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanAssistantSeed.v1': 'done',
    });
    expect(before).not.toHaveProperty('language');
    expect(Object.hasOwn(before.accountStorage, 'language')).toBe(false);
    expect(Object.hasOwn(before.accountStorage, acknowledgement)).toBe(false);

    const contextA = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block', viewport: { width: 1280, height: 900 } });
    const savesA = observeSettingsSaves(contextA);
    try {
        const postA = await api(contextA, app.url);
        await postA('/api/users/login', { handle: 'default-user', password: '' });
        await seedProfile(contextA, { preference: 'Pt-pT' });
        const pageA = await contextA.newPage();
        await pageA.route('**/api/server-admin/status', route => route.fulfill({ json: { repository: { isRepo: false } } }));
        savesA.phase('first app boot with the legacy key');
        await openApp(pageA, app.url);
        await expectAppLocale(pageA, 'pt-br');
        const pickerA = await settingsPicker(pageA);
        await expectPortugueseOption(pickerA);
        await savesA.settle();

        savesA.phase('select English in Settings');
        await chooseAppLanguage(pageA, pickerA, 'en');
        expect(await localChoice(pageA)).toEqual(fixedChoice('en'));
        await savesA.settle();
        savesA.phase('select Portuguese in Settings');
        await chooseAppLanguage(pageA, await settingsPicker(pageA), 'pt-br');
        expect(await localChoice(pageA)).toEqual(fixedChoice('pt-br'));
        await savesA.settle();

        savesA.phase('reload after selecting Portuguese');
        await pageA.reload();
        await waitForApp(pageA);
        await expectAppLocale(pageA, 'pt-br');
        await expectPortugueseOption(await settingsPicker(pageA));
        expect(await localChoice(pageA)).toEqual(fixedChoice('pt-br'));
        await savesA.settle();
        const afterA = JSON.parse((await readAccount('/api/settings/get')).settings);

        const startupSavesB = savesB.entries.length;
        savesB.phase('reload with the saved English choice');
        await pageB.reload();
        await waitForApp(pageB);
        await expectAppLocale(pageB, 'en');
        expect(await localChoice(pageB)).toEqual(fixedChoice('en'));
        const englishPicker = await settingsPicker(pageB);
        await expect(englishPicker).toHaveValue('en');
        await expect(englishPicker.locator('option:checked')).toHaveText('English');
        await savesB.settle();
        const afterB = JSON.parse((await readAccount('/api/settings/get')).settings);

        await testInfo.attach('locale-account-settings', { body: JSON.stringify({
            browserA: savesA.entries, browserBReload: savesB.entries.slice(startupSavesB),
            accountStorage: { before: before.accountStorage, afterA: afterA.accountStorage, afterB: afterB.accountStorage },
        }, null, 2), contentType: 'application/json' });
        expect(savesA.entries).toEqual([]);
        expect(savesB.entries.slice(startupSavesB)).toEqual([]);
        expect(afterA).toEqual(before);
        expect(afterB).toEqual(before);
    } finally {
        await contextA.close();
    }
});

test('sign-in remains usable when storage is blocked and a dictionary response is late', async ({ app }) => {
    const session = await profile('chromium', ['de', 'en-US', 'en']);
    const { page, context } = session;
    try {
        await context.addInitScript(() => {
            window.Storage.prototype.getItem = () => { throw new Error('storage blocked'); };
            window.Storage.prototype.setItem = () => { throw new Error('storage blocked'); };
        });
        let release;
        const held = new Promise(resolve => { release = resolve; });
        let listRequests = 0;
        await page.route('**/locales/lang.json', async route => { listRequests++; await held; await route.continue(); });
        await page.route('**/locales/**de-de.json', async route => { await held; await route.continue(); });
        await page.goto(app.url + '/login?noauto=1');
        await expect.poll(() => listRequests).toBeGreaterThan(0);
        await page.locator('#loginLanguage').selectOption('en');
        release();
        await expect(page.locator('#loginLanguage option')).toHaveCount(19);
        await expect(page.locator('#loginLanguage')).toHaveValue('en');
        await expect(page.locator('html')).toHaveAttribute('lang', 'en');
        await expect(page.locator('h1')).toHaveText('Meowlcome back');
        await page.locator('#loginLanguage').selectOption('pt-br');
        await expect(page.locator('html')).toHaveAttribute('lang', 'pt-br');
        await expect(page.locator('#loginLanguage')).toBeEnabled();
    } finally { await session.close(); }
});


test('language-choice controls fit and retain label contrast with default, pale and dark accents', async ({ app }) => {
    const session = await profile('chromium', ['de', 'en-US', 'en'], true);
    const { page, context } = session;
    try {
        const post = await api(context, app.url);
        await post('/api/users/login', { handle: 'default-user', password: '' });
        const settings = JSON.parse((await post('/api/settings/get')).settings);
        delete settings.accountStorage[marker];
        settings.accountStorage['NeconyanTutorialStatus.v1'] = 'skipped';
        await post('/api/settings/save', settings);
        await openApp(page, app.url);
        await expect(page.locator('#language-choice-prompt')).toBeVisible();
        for (const viewport of [{ width: 393, height: 852 }, { width: 1280, height: 900 }]) {
            await page.setViewportSize(viewport);
            for (const theme of ['Neconyan Calico Dark', 'Neconyan Calico']) {
                await page.evaluate(name => window.$('#themes').val(name).trigger('change'), theme);
                for (const accent of ['default', 'Mint Glass', 'Plum Wine']) {
                    if (accent !== 'default') await page.evaluate(async name => {
                        const { power_user } = await import('/scripts/power-user.js');
                        const index = power_user.sb_accent_profiles.findIndex(profile => profile.name === name);
                        document.querySelector(`.sb-accent-profile-apply[data-accent-profile-index="${index}"]`).click();
                    }, accent);
                    await expect.poll(() => page.locator('dialog.popup .popup-button-ok').evaluate(button => {
                        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
                        const ctx = canvas.getContext('2d');
                        const light = color => {
                            ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1);
                            return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => {
                                value /= 255; return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
                            }).reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0);
                        };
                        const style = getComputedStyle(button), a = light(style.color), b = light(style.backgroundColor);
                        return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
                    }), { message: `${theme}, ${accent}, ${viewport.width}` }).toBeGreaterThanOrEqual(4.5);
                }
            }
            const geometry = await page.locator('#language-choice-select').evaluate(select => ({
                height: select.getBoundingClientRect().height, overflow: document.documentElement.scrollWidth > window.innerWidth,
                surface: getComputedStyle(select.closest('dialog')).backgroundColor,
            }));
            expect(geometry.height).toBeGreaterThanOrEqual(44);
            expect(geometry.overflow).toBe(false);
            expect(geometry.surface).not.toContain(' / 0.9');
        }
    } finally { await session.close(); }
});


test('a failed language index leaves the app usable without recording a false legacy language', async ({ app }) => {
    const session = await profile('chromium', ['de-DE', 'de', 'en-US', 'en']);
    const { page, context } = session;
    try {
        const post = await api(context, app.url);
        await post('/api/users/login', { handle: 'default-user', password: '' });
        const settings = JSON.parse((await post('/api/settings/get')).settings);
        delete settings.accountStorage[marker];
        settings.accountStorage['NeconyanTutorialStatus.v1'] = 'skipped';
        await post('/api/settings/save', settings);
        await page.route('**/locales/lang.json', route => route.fulfill({ json: { error: 'unavailable' } }));
        await openApp(page, app.url);
        await expect.poll(() => language(page)).toBe('en');
        expect(await page.evaluate(() => localStorage.getItem('NeconyanLanguageChoice.v1'))).toBeNull();
        await page.unroute('**/locales/lang.json');
        await openApp(page, app.url);
        await expect.poll(() => language(page)).toBe('de-de');
        await expect(page.locator('#language-choice-prompt')).toHaveCount(0);
    } finally { await session.close(); }
});
