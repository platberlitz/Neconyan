/* global document, window, getComputedStyle */
import { expect, test } from '@playwright/test';
import { APP_URL, dismissOnboardingIfPresent, isolateSettingsSaves } from './chat-scroll-regression-helpers.js';

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(120000);

const MOVED = ['Import', 'Export', 'Rename', 'Delete', 'Delete several'];
const DRAWERS = [
    ['sb-openai-budget', 'Reply length and memory'],
    ['sb-openai-output', 'How replies are sent'],
    ['sb-openai-advanced', 'Thinking and tools'],
    ['sb-openai-rarely-changed', 'Rarely changed'],
    ['sb-openai-prompt-templates', 'Built-in wording'],
    ['sb-openai-preset-linking', 'Switching Presets'],
];

async function openPresets(page) {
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
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'presets'));
    await expect(page.locator('#sb-openai-output')).toBeVisible();
}

const visibleActions = bar => bar.locator('.sb-preset-actions:not(.sb-preset-more-actions) > :is(button, .menu_button)').evaluateAll(buttons => buttons
    .filter(button => button.getClientRects().length > 0)
    .map(button => {
        const box = button.getBoundingClientRect();
        return { text: button.textContent.trim(), top: Math.round(box.top), width: box.width, height: box.height };
    }));

async function expectNoSidewaysScroll(page) {
    expect(await page.evaluate(() => {
        const scroller = document.querySelector('#openai_api-presets').closest('.sb-shell-panel-scroller');
        return [document.documentElement, scroller].map(element => element.scrollWidth - element.clientWidth);
    })).toEqual([0, 0]);
}

for (const [device, options] of [
    ['phone', { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true }],
    ['desktop', { viewport: { width: 1280, height: 900 } }],
]) {
    test.describe(`on ${device}`, () => {
        test.use(options);

        test('the main preset buttons share one row and the rest wait under More', async ({ page }) => {
            await openPresets(page);
            const bar = page.locator('#openai_api-presets');
            const actions = await visibleActions(bar);
            expect(actions.map(action => action.text)).toEqual(['Save', 'Save as', 'More']);
            expect(new Set(actions.map(action => action.top)).size).toBe(1);
            for (const action of actions) expect(action.height).toBeGreaterThanOrEqual(44);
            const widths = actions.map(action => action.width);
            const equalWidths = Math.max(...widths) - Math.min(...widths) <= 1;
            expect(device === 'desktop' || equalWidths).toBe(true);
            await expectNoSidewaysScroll(page);

            const more = bar.locator('.sb-preset-more-toggle');
            const group = bar.locator('.sb-preset-more-actions');
            const moved = group.locator('> .menu_button');
            expect((await moved.allTextContents()).map(text => text.trim())).toEqual(MOVED);
            await expect(group).toBeHidden();
            await expect(more).toHaveAttribute('aria-expanded', 'false');

            await more.click();
            await expect(more).toHaveAttribute('aria-expanded', 'true');
            await expect(more.locator('i')).toHaveClass(/fa-chevron-up/);
            for (let index = 0; index < MOVED.length; index++) await expect(moved.nth(index)).toBeInViewport({ ratio: 1 });
            await expectNoSidewaysScroll(page);

            await more.press('Enter');
            await expect(group).toBeHidden();
            await expect(more.locator('i')).toHaveClass(/fa-chevron-down/);
        });

        test('Parameters explains itself and lists the drawers by use', async ({ page }) => {
            await openPresets(page);
            const label = page.locator('#openai-tab-group-label');
            await expect(label).toHaveText('Inside this preset');
            const tablist = page.getByRole('tablist', { name: 'Inside this preset' });
            await expect(tablist).toBeVisible();
            expect((await label.boundingBox()).y).toBeLessThan((await tablist.boundingBox()).y);
            await expect(tablist.getByRole('tab', { name: 'Parameters', exact: true })).toHaveAccessibleDescription('How replies are made');
            await expect(tablist.getByRole('tab', { name: 'Prompts', exact: true })).toHaveAccessibleDescription('What the model is told');
            await expect(tablist.getByText('How replies are made')).toBeVisible();

            expect(await page.locator('#openai-tab-content-parameters > *').evaluateAll(children => children
                .filter(child => child.getClientRects().length > 0 && getComputedStyle(child).visibility !== 'hidden')
                .map(child => [child.id, child.querySelector('b')?.textContent.trim()]))).toEqual(DRAWERS);
            await expect(page.locator('#sb-openai-sampling')).toHaveCount(0);
        });

        test('the Text Completion bar has its own More', async ({ page }) => {
            await openPresets(page);
            const choose = value => page.evaluate(value => {
                const select = document.querySelector('#main_api');
                select.value = value;
                select.dispatchEvent(new Event('change', { bubbles: true }));
            }, value);
            try {
                await choose('textgenerationwebui');
                const bar = page.locator('#textgenerationwebui_api-presets');
                await expect(bar.locator('.sb-preset-more-toggle')).toBeVisible();
                expect((await visibleActions(bar)).map(action => action.text)).toEqual(['Save', 'Save as', 'More']);
                await bar.locator('.sb-preset-more-toggle').click();
                await expect(bar.locator('[data-preset-manager-import]')).toBeVisible();
                await expect(bar.locator('[data-preset-manager-delete]')).toBeVisible();
            } finally {
                await choose('openai');
            }
        });
    });
}
