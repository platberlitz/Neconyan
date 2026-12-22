/* global document, window, getComputedStyle, HTMLElement */
import { expect, test } from '@playwright/test';
import { APP_URL, dismissOnboardingIfPresent, isolateSettingsSaves } from './chat-scroll-regression-helpers.js';

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(120000);

/**
 * Hold animation frames and slow timers the way a browser treats a background tab, so the
 * chat settings are grouped before the Sampling page first collects its controls.
 */
const BACKGROUND_TAB_START = ({ hold }) => {
    const start = window.performance.now();
    const realFrame = window.requestAnimationFrame.bind(window);
    const realTimeout = window.setTimeout.bind(window);
    const held = [];
    let released = false;
    window.requestAnimationFrame = callback => {
        if (released) return realFrame(callback);
        held.push(callback);
        return 0;
    };
    window.setTimeout = (callback, delay = 0, ...args) => {
        if (released) return realTimeout(callback, delay, ...args);
        const elapsed = window.performance.now() - start;
        const due = Math.ceil((elapsed + Number(delay || 0)) / 1000) * 1000;
        return realTimeout(callback, Math.max(0, due - elapsed), ...args);
    };
    realTimeout(() => {
        released = true;
        for (const callback of held.splice(0)) realFrame(callback);
    }, hold);
};

const openPage = (page, tab) => page.evaluate(id => window.NeconyanShell.openTab('left', id), tab);

/** Titles of the drawers a person can see on the Presets page. */
const presetDrawers = page => page.evaluate(() => Array.from(document.querySelectorAll('#sb-shell-panel-left-presets .sb-openai-settings-drawer'))
    .filter(drawer => drawer instanceof HTMLElement && drawer.getClientRects().length > 0 && getComputedStyle(drawer).visibility !== 'hidden')
    .map(drawer => drawer.querySelector('.inline-drawer-header b')?.textContent.trim()));

async function choose(page, selector, value) {
    await page.evaluate(({ selector, value }) => {
        const select = document.querySelector(selector);
        if (!Array.from(select.options).some(option => option.value === value)) throw new Error(`${selector} has no option ${value}`);
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }, { selector, value });
}

async function switchPreset(page) {
    const { current, other } = await page.evaluate(() => {
        const select = document.querySelector('#settings_preset_openai');
        return { current: select.value, other: Array.from(select.options).find(option => option.value !== select.value)?.value };
    });
    expect(other).toBeTruthy();
    await choose(page, '#settings_preset_openai', other);
    await expect(page.locator('#settings_preset_openai')).toHaveValue(other);
    return current;
}

async function expectNoSamplingDrawer(page) {
    await openPage(page, 'presets');
    await expect(page.locator('#sb-openai-output')).toBeVisible();
    // Outlast the delayed refresh passes that used to bring the drawer back.
    await page.waitForTimeout(1200);
    const drawers = await presetDrawers(page);
    expect(drawers).toContain('How replies are sent');
    expect(drawers).not.toContain('Sampling');
    await expect(page.locator('#sb-shell-panel-left-presets #temp_openai')).toHaveCount(0);
}

async function expectSamplersOnSamplingPage(page) {
    await openPage(page, 'sampling');
    await expect(page.locator('#sb-shell-panel-left-sampling #sb-sampling-openai')).toBeVisible();
    await expect(page.locator('#sb-shell-panel-left-sampling [data-sb-sampling-control="#temp_openai"]')).toBeVisible();
    await expect(page.locator('#sb-shell-panel-left-sampling #temp_openai')).toBeVisible();
}

for (const [device, options] of [
    ['desktop', { viewport: { width: 1280, height: 900 } }],
    ['phone', { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true }],
]) {
    for (const start of ['foreground', 'background']) {
        test.describe(`${device}, ${start} start`, () => {
            test.use(options);

            test('Presets never shows a Sampling drawer', async ({ page }) => {
                if (start === 'background') await page.addInitScript(BACKGROUND_TAB_START, { hold: 4000 });
                await isolateSettingsSaves(page, settings => {
                    settings.main_api = 'openai';
                    settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped' };
                    settings.oai_settings.chat_completion_source = 'openai';
                });
                await page.addLocatorHandler(page.locator('#qig-setup-wizard'), wizard => wizard.evaluate(element => element.remove()));
                await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
                await page.waitForFunction(() => window.NeconyanShell && !document.getElementById('preloader')
                    && document.body.classList.contains('neconyan-rail-ready'), null, { timeout: 60000 });
                await dismissOnboardingIfPresent(page);
                await expect.poll(() => page.locator('#sb-sampling-openai .sb-sampling-control-card').count()).toBeGreaterThan(5);

                await test.step('after startup', () => expectNoSamplingDrawer(page));

                await test.step('after a preset switch', async () => {
                    await switchPreset(page);
                    await expectNoSamplingDrawer(page);
                });

                await test.step('after a provider switch', async () => {
                    await choose(page, '#chat_completion_source', 'claude');
                    await expectNoSamplingDrawer(page);
                    await choose(page, '#chat_completion_source', 'openai');
                    await expectNoSamplingDrawer(page);
                });

                await test.step('after an API switch', async () => {
                    await choose(page, '#main_api', 'textgenerationwebui');
                    await page.waitForTimeout(1200);
                    await choose(page, '#main_api', 'openai');
                    await expectNoSamplingDrawer(page);
                });

                await test.step('after visiting Sampling', async () => {
                    await expectSamplersOnSamplingPage(page);
                    await openPage(page, 'presets');
                    await switchPreset(page);
                    await expectNoSamplingDrawer(page);
                    await expectSamplersOnSamplingPage(page);
                });
            });
        });
    }
}
