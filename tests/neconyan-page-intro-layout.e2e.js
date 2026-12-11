/* global document, window */
import { expect, test } from '@playwright/test';
import { acknowledgeSettingsSave, isScopedSettingsRead } from './chat-scroll-regression-helpers.js';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';

const views = [
    { name: 'desktop Chromium', browserName: 'chromium', phone: false },
    { name: 'desktop Firefox', browserName: 'firefox', phone: false },
    { name: 'iPhone Chromium stand-in', browserName: 'chromium', phone: true },
];

async function expectReadable(intro, singleLine = false) {
    const geometry = await intro.evaluate(node => {
        const label = node.querySelector('.neconyan-native-kicker');
        const toggle = node.querySelector('.neconyan-page-intro-toggle');
        const tour = node.querySelector('.neconyan-tool-tour-button');
        const text = document.createRange();
        text.selectNodeContents(label);
        return {
            clipped: label.scrollWidth > label.clientWidth + 1 || label.scrollHeight > label.clientHeight + 1,
            lines: text.getClientRects().length,
            overlap: toggle.getBoundingClientRect().right > tour.getBoundingClientRect().left,
            overflow: node.scrollWidth > node.clientWidth + 1,
        };
    });
    expect(geometry.clipped).toBe(false);
    expect(geometry.overlap).toBe(false);
    expect(geometry.overflow).toBe(false);
    if (singleLine) expect(geometry.lines).toBeLessThan(1.1);
}

for (const view of views) {
    test.describe(`${view.name}`, () => {
        for (const theme of ['calico', 'windows-98']) {
            test(`${theme} mini headers fit their labels and wrap long translations`, async ({ playwright }, info) => {
                test.setTimeout(120000);
                const browser = await playwright[view.browserName].launch();
                const context = await browser.newContext({
                    ...(view.phone ? IPHONE_SAFARI_CONTEXT : { viewport: { width: 1280, height: 900 } }),
                    baseURL: info.project.use.baseURL,
                    serviceWorkers: 'block',
                    reducedMotion: 'reduce',
                });
                context.setDefaultTimeout(30000);
                context.setDefaultNavigationTimeout(30000);
                try {
                    if (view.phone) await installIPhoneSafari(context, { standalone: true });
                    const page = await context.newPage();
                    await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));
                    await page.route('**/api/settings/get', async route => {
                        if (isScopedSettingsRead(route.request())) return route.continue();
                        const response = await route.fetch();
                        const data = await response.json();
                        const settings = JSON.parse(data.settings || '{}');
                        settings.firstRun = false;
                        settings.accountStorage ??= {};
                        settings.accountStorage['NeconyanTutorialStatus.v1'] = 'skipped';
                        for (const key of ['character-library', 'group-library', 'character-import', 'persona']) {
                            settings.accountStorage[`neconyanToolTourInvite.${key}`] = 'seen';
                            settings.accountStorage[`neconyanPageIntroExpanded.${key}`] = 'false';
                        }
                        await route.fulfill({ response, json: { ...data, settings: JSON.stringify(settings) } });
                    });
                    await test.step('open the app with the tutorial dismissed', async () => {
                        await page.goto('/');
                        await expect(page.locator('body')).toHaveClass(/neconyan-rail-ready/, { timeout: 90000 });
                        await page.evaluate(() => document.fonts.ready);
                    });
                    await test.step(`apply ${theme} theme`, async () => {
                        await page.evaluate(theme => window.NeconyanShell.applyTheme(theme), theme);
                        if (theme !== 'calico') await page.waitForFunction(() => document.querySelector('link[data-sb-shell-style="windows-98"]')?.sheet);
                    });
                    for (const [tab, key] of [['characters', 'character-library'], ['groups', 'group-library'], ['import', 'character-import'], ['persona', 'persona']]) {
                        await test.step(`${theme} ${tab} intro`, async () => {
                            await page.evaluate(tab => window.NeconyanShell.openTab('characters', tab), tab);
                            // The previous page can still be visible while the requested tab opens.
                            const toggle = page.locator(`.neconyan-page-intro-toggle[aria-controls="neconyan-page-intro-${key}"]`);
                            const intro = page.locator('.neconyan-tool-page-intro').filter({ has: toggle });
                            await expect(intro).toBeVisible();
                            await expect(toggle).toBeVisible();
                            if (view.phone) await applyIOSOnlyCss(page);
                            await expectReadable(intro, true);
                            await toggle.click();
                            await expect(toggle).toHaveAttribute('aria-expanded', 'true');
                            await expect(intro.locator('.neconyan-tool-page-copy')).toBeVisible();
                            await expectReadable(intro, true);
                            await toggle.click();
                            await expect(intro.locator('.neconyan-tool-page-copy')).toBeHidden();
                            const label = intro.locator('.neconyan-native-kicker');
                            const original = await label.textContent();
                            for (const text of ['All your characters and their adventures together in one place', 'EineSehrLangeUnunterbrocheneÜbersetzteAbschnittsüberschrift'.repeat(3)]) {
                                await label.evaluate((node, text) => { node.textContent = text; }, text);
                                await expectReadable(intro);
                            }
                            await label.evaluate((node, text) => { node.textContent = text; }, original);
                            await intro.locator('.neconyan-tool-tour-button').click();
                            await expect(page.locator('#neconyan-tool-tour')).toBeVisible();
                            await page.locator('#neconyan-tool-tour .neconyan-tool-tour-close').click();
                        });
                    }
                } finally {
                    for (const page of context.pages()) await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
                    await context.close();
                    await browser.close();
                }
            });
        }
    });
}
