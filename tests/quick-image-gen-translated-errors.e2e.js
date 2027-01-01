/* global globalThis, document, window */
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(180000);

const GENERATION_FAILED = 'Generierung fehlgeschlagen:';
const STABILITY_URL = 'https://api.stability.ai/**';
// Two by two pixels: the app takes a picture of one pixel for a blank one.
const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM4EWVjU3GCAUIBACegBbXJqDWxAAAAAElFTkSuQmCC';
const LOCAL_URL = 'http://127.0.0.1:17861';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, HEAD, OPTIONS' };
const PROFILE_FAILED = 'The selected separate AI profile \'${0}\' failed: ${1} Check the profile\'s API type, endpoint, and API key in Connection Manager. The request was NOT sent to the main chat AI.';
const UNREACHABLE = 'Cannot reach ${0} (CORS). Enable enableCorsProxy in Neconyan\'s config.yaml or launch A1111 with --cors-allow-origins=${1}';

// German for the new captions, served to the page only. Active and Default are captions of the app too ("Aktiv", "Standard").
const captions = {
    '${0} API key required': 'API-Schlüssel für ${0} fehlt',
    'scoped.qig.provider_error': 'Fehler ${1} von ${0}: ${2}',
    'Delete pool "${0}"? Filters in this pool will be moved to "${1}" if needed.': 'Pool „${0}“ löschen? Seine Filter kommen nach „${1}“.',
    'Overwrite "${0}"?': '„${0}“ überschreiben?',
    'LLM prompt failed: ${0}': 'LLM-Prompt fehlgeschlagen: ${0}',
    [PROFILE_FAILED]: 'Das KI-Profil „${0}“ ist fehlgeschlagen: ${1} Prüfe es im Verbindungsmanager.',
    [UNREACHABLE]: '${0} ist nicht erreichbar. Erlaubte Herkunft: ${1}',
    'Unknown mode "${0}". Use palette, direct or inject.': 'Den Modus „${0}“ gibt es nicht. Nimm palette, direct oder inject.',
};

async function openGerman(app, qig = {}) {
    const account = await app.account({ seedConversation: false, configureSettings(saved) {
        saved.extension_settings['quick-image-gen'] = {
            _syncCacheId: randomUUID(), setupWizardSeen: true, provider: 'stability', stabilityKey: '',
            useLastMessage: false, useLLMPrompt: false, twoStepPrompt: false, appendQuality: false,
            useSTStyle: false, useWorldInfo: false, reviewBeforeGenerate: false, autoInsert: false,
            batchCount: 1, width: 1024, height: 1024, ...qig,
        };
    } });
    await account.context.addInitScript(() => globalThis.localStorage.setItem('language', 'de-de'));
    await account.context.route(/\/locales\/neconyan\/de-de\.json(?:\?|$)/, async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), ...captions } });
    });
    const page = await account.open({ workspace: false });
    await expect(page.locator('html')).toHaveAttribute('lang', 'de-de');
    // Proof that the page localiser is at work: an unmarked "Default" does become "Standard".
    await page.evaluate(() => {
        const probe = document.createElement('span');
        probe.id = 'translated-errors-probe';
        probe.textContent = 'Default';
        document.body.append(probe);
    });
    await expect(page.locator('#translated-errors-probe')).toHaveText('Standard');
    await page.waitForFunction(() => document.querySelector('#qig-generate-btn'));
    await page.evaluate(() => window.NeconyanShell.openIncludedTool('quick-image-gen'));
    await expect(page.locator('#qig-prompt')).toBeVisible();
    return { account, page };
}

async function generate(page) {
    await page.locator('#qig-prompt').fill('A calico cat reading by a window.');
    await page.locator('#qig-generate-btn').click();
}

const notice = (page, start) => page.locator('.toast-message').filter({ hasText: start }).first();

async function logText(page) {
    await page.evaluate(() => document.querySelector('.qig-logs-btn').click());
    const content = page.locator('#qig-logs-content');
    await expect(content).not.toBeEmpty();
    return content.textContent();
}

async function answer(page, text) {
    const dialog = page.locator('dialog[open]').last();
    await dialog.locator('.popup-input').fill(text);
    await dialog.locator('.popup-button-ok').click();
}

test('a configuration called Default keeps its name in the question to overwrite it', async ({ app }) => {
    const { page } = await openGerman(app);
    await page.locator('#qig-config-save').click();
    await answer(page, 'Default');
    await expect(page.locator('#qig-config-select option', { hasText: /^Default · Stability AI$/ })).toBeAttached();
    // Saving over the selected configuration does not ask, so it is deselected first.
    await page.locator('#qig-config-select').selectOption('');
    await expect(page.locator('#qig-config-del')).toBeDisabled();
    await page.locator('#qig-config-save').click();
    await answer(page, 'Default');
    const question = page.locator('dialog[open] .qig-dialog-text').last();
    await expect(question).toHaveText('„Default“ überschreiben?');
});

test('a filter pool called Active keeps its name, the pool of the app is translated', async ({ app }) => {
    const { page } = await openGerman(app);
    const added = page.evaluate(() => window.addFilterPoolGlobal());
    await answer(page, 'Active');
    await added;

    await page.evaluate(() => { void window.addContextualFilter(); });
    const names = page.locator('#qig-fd-pools-wrap .qig-pool-choice-name');
    await expect(names).toHaveCount(2);
    await expect.soft(names).toHaveText(['Standard', 'Active']);
    await page.locator('#qig-fd-cancel').click();

    await page.evaluate(() => window.showContextualFilterManager());
    await page.locator('#qig-filter-manager-popup [data-qig-action="delete-pool"]:not([disabled])').click();
    await expect(page.locator('dialog[open] .qig-dialog-text').last())
        .toHaveText('Pool „Active“ löschen? Seine Filter kommen nach „Standard“.');
});

test('a missing API key is reported in German, the Logs window stays English', async ({ app }) => {
    const { page } = await openGerman(app);
    await generate(page);
    await expect.soft(notice(page, 'Stability')).toHaveText(`${GENERATION_FAILED} API-Schlüssel für Stability AI fehlt`);
    expect(await logText(page)).toContain('Stability AI API key required');
});

test('a service that answers 401 keeps its name and words in a German notice', async ({ app }) => {
    const { account, page } = await openGerman(app, { stabilityKey: 'fixture-stability-key' });
    let requests = 0;
    // "Active" is a caption of the app; the words of the service are never looked up.
    await account.context.route(STABILITY_URL, route => {
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
        requests += 1;
        return route.fulfill({ status: 401, headers: CORS, json: { message: 'Active' } });
    });
    await generate(page);
    await expect.soft(notice(page, '401')).toHaveText(`${GENERATION_FAILED} Fehler 401 von Stability: Active`);
    const log = await logText(page);
    expect(log).toContain('Stability error 401: Active');
    expect(log).not.toContain('Fehler 401');
    expect(requests).toBe(1);
});

test('/qig with a mode that does not exist says so in German and makes no picture', async ({ app }) => {
    const { account, page } = await openGerman(app, { stabilityKey: 'fixture-stability-key' });
    let requests = 0;
    await account.context.route(STABILITY_URL, route => {
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
        requests += 1;
        return route.fulfill({ status: 200, headers: CORS, json: { artifacts: [{ base64: PICTURE }] } });
    });
    let pictures = 0;
    page.on('request', request => { if (new URL(request.url()).pathname === '/api/images/upload') pictures += 1; });
    const run = command => page.evaluate(async text => (await window.SillyTavern.getContext().executeSlashCommandsWithOptions(text)).pipe, command);

    for (const command of ['/qig mode=bogus a cat', '/qig mode=bogus quiet=true a cat']) await test.step(command, async () => {
        await page.evaluate(() => globalThis.toastr.remove());
        expect(await run(command)).toBe('QIG failed: Unknown mode "bogus". Use palette, direct or inject.');
        await expect(page.locator('.toast-warning .toast-message')).toHaveText('Den Modus „bogus“ gibt es nicht. Nimm palette, direct oder inject.');
        expect(requests).toBe(0);
        expect(pictures).toBe(0);
    });

    // The same command without a mode still makes a picture, so the zero above is no accident of this setup.
    await test.step('/qig a cat', async () => {
        expect(await run('/qig a cat')).toBe('QIG: generation complete (1 image(s)).');
        expect(requests).toBe(1);
    });
    await test.step('/qig quiet=true a cat', async () => {
        expect(await run('/qig quiet=true a cat')).toMatch(/^\/user\/images\//);
        expect(requests).toBe(2);
        expect(pictures).toBeGreaterThan(0);
    });
});

test('a separate AI profile that fails is reported in German with its reason as written', async ({ app }) => {
    app.provider.mode.httpError = { status: 400, body: { error: { message: 'Fixture refused the request.' } } };
    const { page } = await openGerman(app, { useLLMPrompt: true, llmOverrideEnabled: true, llmOverrideProfileId: 'durable' });
    await generate(page);
    const toast = notice(page, 'durable');
    await expect.soft(toast).toHaveText(/^LLM-Prompt fehlgeschlagen: Das KI-Profil „durable“ ist fehlgeschlagen: .+ Prüfe es im Verbindungsmanager\.$/);
    const log = await logText(page);
    const reason = log.match(/LLM Override failed \(profile: durable\): (.+)/)?.[1];
    expect(reason).toBeTruthy();
    await expect.soft(toast).toContainText(reason);
    expect(log).toContain('The request was NOT sent to the main chat AI.');
});

test('a local image server that cannot be reached is reported in German with its address', async ({ app }) => {
    const { account, page } = await openGerman(app, { provider: 'local', localType: 'a1111', localUrl: LOCAL_URL });
    await account.context.route(`${LOCAL_URL}/**`, route => route.abort('connectionrefused'));
    await generate(page);
    const toast = notice(page, LOCAL_URL);
    await expect.soft(toast).toHaveText(new RegExp(`^${GENERATION_FAILED} ${LOCAL_URL}/\\S+ ist nicht erreichbar\\. Erlaubte Herkunft: ${app.url}$`));
    // The Logs window never shows addresses.
    expect(await logText(page)).toContain('Error: Cannot reach [URL redacted] (CORS).');
});

test('a filter called Default keeps its name in the labels of its move buttons', async ({ app }) => {
    const { page } = await openGerman(app);
    await page.evaluate(() => { void window.addContextualFilter(); });
    await page.locator('#qig-fd-name').fill('Default');
    await page.locator('#qig-fd-keywords').fill('cat');
    await page.locator('#qig-fd-save').click();
    await page.evaluate(() => window.showContextualFilterManager());
    const up = page.locator('#qig-filter-manager-popup [data-qig-action="move-filter"][data-qig-value="up"]');
    const down = page.locator('#qig-filter-manager-popup [data-qig-action="move-filter"][data-qig-value="down"]');
    // "Move ${0} up" is a caption of the app ("${0} nach oben verschieben"); the name inside it stays as typed.
    await expect.soft(up).toHaveAttribute('aria-label', 'Default nach oben verschieben');
    await expect.soft(down).toHaveAttribute('aria-label', 'Default nach unten verschieben');
    await expect.soft(up).toHaveAttribute('title', 'Innerhalb dieser Priorität nach oben verschieben');
});
