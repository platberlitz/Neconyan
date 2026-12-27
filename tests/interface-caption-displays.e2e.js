/* global document, localStorage, sessionStorage, window, Storage */
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { acknowledgeSettingsSave, isScopedSettingsRead } from './chat-scroll-regression-helpers.js';

test.use({ serviceWorkers: 'block' });
test.setTimeout(120000);

async function fixtureLocale(page, extra, beforeLoad, language = 'fr-fr') {
    await page.addInitScript(locale => localStorage.setItem('language', locale), language);
    await page.route(`**/locales/neconyan/${language}.json`, async route => {
        if (beforeLoad) await beforeLoad;
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), ...extra } });
    });
}

const recoveryCause = 'Your browser did not provide a definite cause. A missing normal-close event does not prove a crash.';

for (const [phase, timing, key] of [
    ['pre-agents', 'before a reply', 'before'], ['post-agents', 'after a reply', 'after'],
    ['companions', 'during Companions', 'companions'], ['idle', 'during the last observed activity', 'last_activity'],
]) {
    test(`Recovery notice keeps the same report as its ${phase} caption loads`, async ({ page }) => {
        let resume;
        const pause = new Promise(resolve => { resume = resolve; });
        await fixtureLocale(page, {
            ['scoped.crash_notice.running_' + key]: '${0} PHASE',
            'scoped.crash_report.browser_option': '${1} / B / ${0}',
            'scoped.crash_report.server_option': '${1} / S / ${0}',
            'Format Fixer': 'WrongAgent',
            'Roleplay': 'WordFixture',
            [recoveryCause]: 'RecoveryFixture.',
            'scoped.crash_notice.activity_count': 'ChatFixture ${0}.',
            'scoped.crash_report.activity_count': 'CountFixture [${1}] / ModeFixture [${0}].',
            'Last activity recorded at ${0}.': 'ClockFixture ${0}.',
        }, pause);
        await page.addInitScript(phase => {
            sessionStorage.setItem('neconyan.crash-tab.v1', 'locale-tab');
            const at = Date.now();
            sessionStorage.setItem('fixture-sample-time', String(at - 1000));
            localStorage.setItem('neconyan.crash-session.v1:locale-tab', JSON.stringify({
                schema: 1, documentId: 'locale-document', state: 'running', visibility: 'visible', heartbeatAt: at,
                snapshot: { schema: 1, pageSessionId: 'locale-document', at: at - 1000, view: 'chat', mode: 'roleplay',
                    chat: { messageCount: 4 }, generation: { phase, location: 'server' },
                    agents: { running: ['Format Fixer', 'Proofreader'].map(label => ({ label, phase: 'post', location: 'server' })) } },
                events: [],
            }));
        }, phase);
        const notice = page.locator('#neconyan-crash-notice');
        const message = notice.locator('.neconyan-crash-notice p');
        try {
            await page.goto('/', { waitUntil: 'commit' });
            await expect(notice).toContainText(`Running Format Fixer and Proofreader ${timing}.`);
            const clock = await page.evaluate(() => new Date(Number(sessionStorage.getItem('fixture-sample-time'))).toLocaleTimeString(document.documentElement.lang || undefined));
            await expect(message).toHaveText(`${recoveryCause} Last known activity. Message count: 4. Running Format Fixer and Proofreader ${timing}. Last activity recorded at ${clock}.`);
            await notice.evaluate(node => { node.dataset.original = 'yes'; });
        } finally { resume(); }
        const clock = await page.evaluate(() => new Date(Number(sessionStorage.getItem('fixture-sample-time'))).toLocaleTimeString('fr-fr'));
        await expect(message).toHaveText(`RecoveryFixture. ChatFixture 4. Format Fixer et Proofreader PHASE ClockFixture ${clock}.`);
        await expect(notice).toHaveAttribute('data-original', 'yes');
        await notice.locator('[data-crash-action="read"]').click();
        const reader = page.locator('.neconyan-crash-report');
        await expect(reader.locator('select option:checked')).toContainText('unclean-previous-page / B /');
        await expect(reader).toContainText('CountFixture [4] / ModeFixture [WordFixture].');
        await expect(reader.locator('textarea')).toHaveValue(/"label": "Format Fixer"/);
        expect(JSON.parse(await reader.locator('textarea').inputValue()).error.message).toBe(recoveryCause);
        await page.keyboard.press('Escape');
        await notice.locator('[data-crash-action="dismiss"]').click();
        await expect(notice).toHaveCount(0);
        await page.evaluate(() => window.NeconyanCrashDiagnostics.refreshPendingNotice());
        await expect(notice).toHaveCount(0);
        const result = await page.evaluate(async () => {
            const { openCrashReportReader } = await import('/scripts/crash-report-reader.js');
            const { localizeMessage, translate } = await import('/scripts/i18n.js');
            const reports = [{ runtime: 'server', kind: 'Error <b>$&', at: '2026-01-02' }, { runtime: 'browser' }];
            const content = openCrashReportReader({ browserReports: { reports }, localizeMessage, translate });
            return { labels: [...content.querySelectorAll('option')].map(n => n.textContent),
                missing: [localizeMessage('Error'), localizeMessage('Time unavailable')], raw: content.querySelector('textarea').value };
        });
        expect(result.labels).toEqual([`${result.missing[0]} / B / ${result.missing[1]}`, 'Error <b>$& / S / 2026-01-02']);
        expect(JSON.parse(result.raw)).toEqual({ runtime: 'browser' });
    });
}

test('Recovery notice without an activity sample translates the stock cause and storage error after boot', async ({ page }) => {
    let resume;
    const pause = new Promise(resolve => { resume = resolve; });
    await fixtureLocale(page, {}, pause, 'tr-tr');
    await page.addInitScript(() => {
        sessionStorage.setItem('neconyan.crash-tab.v1', 'no-sample-tab');
        localStorage.setItem('neconyan.crash-session.v1:no-sample-tab', JSON.stringify({
            schema: 1, documentId: 'previous-no-sample', state: 'running', visibility: 'visible', heartbeatAt: Date.now(),
        }));
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
            if (key === 'neconyan.crash-recoveries.v1') throw Error('fixture storage full');
            return set.call(this, key, value);
        };
    });
    const notice = page.locator('#neconyan-crash-notice');
    const message = notice.locator('.neconyan-crash-notice p');
    try {
        await page.goto('/', { waitUntil: 'commit' });
        await expect(message).toHaveText(recoveryCause + ' Could not save recovery activity. Copy it before closing this page.');
        await notice.evaluate(node => { node.dataset.original = 'yes'; });
    } finally { resume(); }
    const storage = 'Kurtarma etkinliği kaydedilemedi. Bu sayfayı kapatmadan önce kopyalayın.';
    await expect(message).toHaveText(`Tarayıcınız kesin bir neden vermedi. Eksik bir normal kapanış olayı çökmeyi kanıtlamaz. ${storage}`);
    await expect(notice).toHaveAttribute('data-original', 'yes');
    // A runtime error with the same spelling is still supplied data.
    await expect.poll(() => page.evaluate(() => window.NeconyanCrashDiagnostics.getActivity().snapshot.ready), { timeout: 60000 }).toBe(true);
    await page.evaluate(cause => {
        const api = window.NeconyanCrashDiagnostics;
        const report = api.capture('fixture-error', Error(cause));
        api.fatalReportId = report.id;
        document.dispatchEvent(new Event('visibilitychange'));
    }, recoveryCause);
    await expect(message).toContainText(recoveryCause);
});

test('Template legend translates the five descriptions and retains all ten literal code examples', async ({ page }) => {
    const keys = ['words', 'choices', 'regex', 'free_text', 'participant_name'];
    await fixtureLocale(page, Object.fromEntries(keys.map(key => [`scoped.template_legend.${key}`, 'Fixture ' + key])));
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const legend = page.locator('p').filter({ has: page.locator('[data-i18n="scoped.template_legend.words"]') });
    await expect(legend.locator('code')).toHaveText(['[[w:2-5]]', '[[opt:yes|no]]', '[[re:[A-Z]+]]', '[[free]]', '[[name]]',
        '[[emotion]]', '[[action]]', '[[thought]]', '[[line:2]]', '[[num:1-10]]']);
    await expect(legend.locator('span')).toHaveText(keys.map(key => 'Fixture ' + key));
});

test('Sage keeps its raw theme key through stock export, explicit import, update and reload', async ({ page }) => {
    await fixtureLocale(page, { 'scoped.ui_theme.sage': 'HerbFixture', Sage: 'OrdinaryFixture' });
    const shipped = JSON.parse(await readFile(new URL('../default/content/themes/Sage.json', import.meta.url), 'utf8'));
    let record = shipped;
    let saves = 0;
    await page.route('**/api/themes/save', async route => {
        saves++;
        record = route.request().postDataJSON();
        await route.fulfill({ json: { ok: true } });
    });
    await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));
    await page.route('**/api/settings/get', async route => {
        if (isScopedSettingsRead(route.request())) return route.continue();
        const response = await route.fetch();
        const data = await response.json();
        if (!Array.isArray(data.themes)) return route.fulfill({ response });
        data.themes = data.themes.filter(theme => theme.name !== 'Sage');
        if (record) data.themes.push(record);
        const settings = JSON.parse(data.settings);
        settings.firstRun = false;
        settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped' };
        data.settings = JSON.stringify(settings);
        await route.fulfill({ response, json: data });
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const card = page.locator('.nn-ui-theme-card[data-theme-name="Sage"] .nn-ui-theme-name');
    const option = page.locator('#themes option[value="Sage"]');
    const current = page.locator('.nn-ui-theme-current strong');
    const pick = () => page.locator('#themes').evaluate(select => {
        select.value = 'Sage';
        select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const exportFile = async () => {
        const downloading = page.waitForEvent('download');
        await page.locator('#ui_preset_export_button').evaluate(button => button.click());
        const download = await downloading;
        expect(download.suggestedFilename()).toBe('Sage.json');
        return JSON.parse(await readFile(await download.path(), 'utf8'));
    };
    await expect(option).toHaveText('HerbFixture');
    await pick();
    await expect(current).toHaveText('HerbFixture');
    await expect(card).toHaveText('HerbFixture');
    await page.locator('.nn-ui-theme-search').evaluate(input => {
        input.value = 'herbfixture';
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(page.locator('.nn-ui-theme-card:not(.displayNone)')).toHaveCount(1);
    await expect(page.locator('.nn-ui-theme-card:not(.displayNone)')).toHaveAttribute('data-theme-name', 'Sage');
    const before = await exportFile();
    expect(before.name).toBe('Sage');
    expect(saves).toBe(1);
    expect(before).toEqual(await page.evaluate(async () => (await import('/scripts/power-user.js')).getThemeObject('Sage')));
    expect(record).toEqual(shipped);
    await expect(option).toHaveText('HerbFixture');
    await expect(current).toHaveText('HerbFixture');
    await page.evaluate(async () => {
        const { power_user } = await import('/scripts/power-user.js');
        power_user.shadow_width = 2;
        document.querySelector('#ui-preset-update-button').click();
    });
    await expect(option).toHaveText('Sage');
    await expect(current).toHaveText('Sage');
    await expect(card).toHaveText('Sage');
    expect(record.name).toBe('Sage');
    const custom = await exportFile();
    expect(custom.name).toBe('Sage');
    expect(custom.shadow_width).toBe(2);
    expect(Object.keys(custom).sort()).toEqual(Object.keys(before).sort());
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(option).toHaveText('Sage');
    await pick();
    await expect(current).toHaveText('Sage');
    await expect(card).toHaveText('Sage');
    await expect(page.locator('#themes')).toHaveValue('Sage');
    // Imports require a free name. This account has removed its shipped copy.
    record = null;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelectorAll('.nn-ui-theme-card').length > 0);
    await expect(option).toHaveCount(0);
    await page.locator('#ui_preset_import_file').setInputFiles({
        name: 'Sage.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(shipped)),
    });
    await expect(option).toHaveText('Sage');
    await expect(current).toHaveText('Sage');
    await expect(card).toHaveText('Sage');
    await exportFile();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(option).toHaveText('Sage');
    await pick();
    await expect(current).toHaveText('Sage');
});
