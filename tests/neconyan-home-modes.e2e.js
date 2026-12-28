/* global document, getComputedStyle, window */
import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { isScopedSettingsRead } from './chat-scroll-regression-helpers.js';

const SIMPLE_KEY = 'NeconyanSimpleMode.v1';
const PICKER = '#neconyan-home-host .neconyan-home-intro > .neconyan-home-actions > .neconyan-home-modes';
const LABELS = ['Roleplay', 'Conversation', 'Meower', 'Meownuscript', 'Boxes & Kitties', 'Kamige™ Maker'];

/** Loads the app with the given account flags; saves are answered here so the shared account is left alone. */
async function account(page, flags) {
    let saved = {};
    await page.route('**/api/settings/get', async route => {
        if (isScopedSettingsRead(route.request())) return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        if (typeof body.settings !== 'string') return route.fulfill({ response, json: body });
        const data = JSON.parse(body.settings);
        data.firstRun = false;
        data.accountStorage = { ...data.accountStorage, ...flags, ...saved };
        await route.fulfill({ response, json: { ...body, settings: JSON.stringify(data) } });
    });
    await page.route('**/api/settings/save', async route => {
        let bytes = route.request().postDataBuffer();
        if (route.request().headers()['content-encoding'] === 'gzip') bytes = gunzipSync(bytes);
        const payload = JSON.parse(bytes.toString());
        saved = { ...payload.accountStorage };
        await route.fulfill({ json: {
            result: 'ok',
            version: Number(payload._version || 0) + 1,
            settingsRevision: Number(payload._settingsRevision || 0) + 1,
        } });
    });
}

async function ready(page) {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
    const legacy = page.locator('dialog.popup[open]').filter({ hasText: 'Quick Image Gen found legacy browser-only settings' });
    await legacy.waitFor({ state: 'visible', timeout: 3000 }).then(() => legacy.getByRole('button', { name: 'Cancel', exact: true }).click(), () => {});
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
    await page.evaluate(() => window.NeconyanShell.showHome());
    await expect(page.locator(PICKER)).toBeVisible();
}

async function useAccent(page, rgba) {
    await page.evaluate(value => {
        for (const id of ['sb-accent-primary-picker', 'sb-accent-secondary-picker']) {
            document.getElementById(id).dispatchEvent(new CustomEvent('change', { bubbles: true, detail: { rgba: value } }));
        }
    }, rgba);
}

/** Paints each colour on a 1x1 canvas so color-mix() results compare as plain RGB. */
function measureContrast(page) {
    return page.locator(PICKER).evaluate(picker => {
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        const page = getComputedStyle(document.querySelector('#neconyan-home-host .neconyan-home-intro')).backgroundColor;
        const rgb = (colour, under = 'rgb(0, 0, 0)') => {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = under;
            context.fillRect(0, 0, 1, 1);
            context.fillStyle = colour;
            context.fillRect(0, 0, 1, 1);
            return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const luminance = values => {
            const [r, g, b] = values.map(value => {
                const channel = value / 255;
                return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const ratio = (a, b) => {
            const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
            return (light + 0.05) / (dark + 0.05);
        };
        const label = [...picker.querySelectorAll('.neconyan-home-mode')].map(button => {
            const background = rgb(getComputedStyle(button).backgroundColor, page);
            const text = getComputedStyle(button.querySelector('.neconyan-home-mode-label')).color;
            return ratio(rgb(text), background);
        });
        const badge = getComputedStyle(picker.querySelector('.neconyan-home-mode-badge'));
        return { label: Math.min(...label), badge: ratio(rgb(badge.color), rgb(badge.backgroundColor)) };
    });
}

test.setTimeout(120_000);

for (const [name, viewport, hasTouch] of [['desktop', { width: 1280, height: 900 }, false], ['phone', { width: 393, height: 852 }, true]]) {
    test.describe(`Home Modes picker on ${name}`, () => {
        test.use({ viewport, hasTouch, isMobile: hasTouch });
        test.afterEach(async ({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

        test('sits after the first Home button, fits the screen and marks Boxes & Kitties and Kamige Maker as new', async ({ page }) => {
            await account(page, { [SIMPLE_KEY]: 'off', 'NeconyanTutorialStatus.v1': 'completed' });
            await ready(page);
            const picker = page.locator(PICKER);
            await expect.poll(() => picker.evaluate(group => group.previousElementSibling?.classList.contains('neconyan-home-primary'))).toBe(true);
            await expect(picker).toHaveAttribute('role', 'group');
            await expect(picker.getByRole('heading', { name: 'Modes' })).toBeVisible();
            await expect(picker.locator('.neconyan-home-mode')).toHaveCount(6);
            await expect(picker.locator('.neconyan-home-mode-label')).toHaveText(LABELS);
            await expect(picker.locator('.neconyan-home-mode-badge')).toHaveCount(2);
            for (const name of ['Boxes & Kitties', 'Kamige™ Maker']) {
                await expect(picker.getByRole('button', { name, exact: true })).toHaveAccessibleDescription('New');
            }
            await expect(picker.locator('[aria-pressed="true"]')).toHaveCount(1);

            const measureFit = () => picker.evaluate(group => {
                const bounds = group.getBoundingClientRect();
                const boxes = [...group.querySelectorAll('.neconyan-home-mode')].map(button => {
                    const box = button.getBoundingClientRect();
                    const label = button.querySelector('.neconyan-home-mode-label');
                    return { left: box.left, right: box.right, size: Math.min(box.width, box.height), clipped: label.scrollWidth > label.clientWidth + 1 };
                });
                const host = document.querySelector('#neconyan-home-host');
                return {
                    inside: boxes.every(box => box.left >= bounds.left - 0.5 && box.right <= bounds.right + 0.5),
                    clipped: boxes.some(box => box.clipped),
                    pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
                    hostOverflow: host.scrollWidth > host.clientWidth + 1,
                    smallest: Math.min(...boxes.map(box => box.size)),
                };
            });
            await expect.poll(measureFit).toMatchObject({ inside: true, clipped: false, pageOverflow: false, hostOverflow: false });
            expect((await measureFit()).smallest).toBeGreaterThanOrEqual(44);
        });

        test('Compact Home shortens desktop buttons and keeps phone tap targets', async ({ page }) => {
            await account(page, { [SIMPLE_KEY]: 'off', 'NeconyanTutorialStatus.v1': 'completed', WelcomePage_PanelMode: 'compact' });
            await ready(page);
            const actions = page.locator('#neconyan-home-host .welcomePanel--compact .neconyan-home-intro > .neconyan-home-actions');
            const shortcuts = actions.locator(':scope > button');
            await expect(shortcuts).toHaveCount(6);
            const heights = buttons => buttons.evaluateAll(nodes => nodes.map(node => node.offsetHeight));
            const modes = actions.locator('.neconyan-home-mode');
            await expect(modes).toHaveCount(6);
            const sizes = [...await heights(shortcuts), ...await heights(modes)];
            expect(sizes.every(height => hasTouch ? height >= 44 : height >= 32 && height < 44)).toBe(true);
            const labels = actions.locator(':scope > button > span');
            await expect(labels).toHaveCount(6);
            expect(await labels.evaluateAll(nodes => nodes.every(label => label.scrollWidth <= label.clientWidth + 1))).toBe(true);
        });

        test('opens Boxes & Kitties, Conversation and Roleplay with the same switch as the sidebar', async ({ page }) => {
            await account(page, { [SIMPLE_KEY]: 'off', 'NeconyanTutorialStatus.v1': 'completed' });
            await ready(page);
            const choose = async label => {
                const button = page.locator(PICKER).getByRole('button', { name: label, exact: true });
                if (hasTouch) await button.tap();
                else await button.click();
            };
            const activeMode = () => page.evaluate(() => window.NeconyanShell.getActiveMode());

            await choose('Boxes & Kitties');
            await expect(page.locator('#bk-root .bk-hall')).toBeVisible({ timeout: 30_000 });
            await expect.poll(activeMode).toBe('boxes-and-kitties');

            await page.evaluate(() => window.NeconyanShell.showHome());
            await expect(page.locator(PICKER)).toBeVisible();
            // Home belongs to the shell's current mode, and the picker marks that one.
            await expect(page.locator(`${PICKER} [data-neconyan-chat-mode="${await activeMode()}"]`)).toHaveAttribute('aria-pressed', 'true');
            await expect(page.locator(`${PICKER} [aria-pressed="true"]`)).toHaveCount(1);
            await choose('Conversation');
            await expect.poll(activeMode).toBe('conversation');

            await page.evaluate(() => window.NeconyanShell.showHome());
            await expect(page.locator(PICKER)).toBeVisible();
            await choose('Roleplay');
            await expect.poll(activeMode).toBe('roleplay');
            await expect(page.locator('#neconyan-workspace-rail [data-neconyan-chat-mode="roleplay"]').first()).toHaveAttribute('aria-pressed', 'true');
        });

        test('keeps labels readable with the default, a pale and a dark accent in Light and Dark', async ({ page }) => {
            await account(page, { [SIMPLE_KEY]: 'off', 'NeconyanTutorialStatus.v1': 'completed' });
            const setTheme = async theme => {
                await page.locator('#themes').evaluate((element, value) => window.jQuery(element).val(value).trigger('change'), theme);
                await expect.poll(() => page.evaluate(() => document.documentElement.dataset.sbSurfaceTone)).toBe(theme.endsWith('Dark') ? 'dark' : 'light');
            };
            // Saves are answered by the route above, so each reload starts again from the default accent.
            for (const theme of ['Neconyan Calico', 'Neconyan Calico Dark']) {
                await ready(page);
                await setTheme(theme);
                for (const accent of [null, 'rgba(110,231,183,1)', 'rgba(126,34,206,1)']) {
                    if (accent) {
                        await useAccent(page, accent);
                        await expect(page.locator('html')).toHaveAttribute('data-neconyan-accent', 'custom');
                    }
                    await page.evaluate(() => new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))));
                    const contrast = await measureContrast(page);
                    expect(contrast.label, `${theme} ${accent || 'default'} label`).toBeGreaterThanOrEqual(4.5);
                    expect(contrast.badge, `${theme} ${accent || 'default'} badge`).toBeGreaterThanOrEqual(4.5);
                }
            }
        });

        test('stays out of Simple Mode', async ({ page }) => {
            await account(page, { [SIMPLE_KEY]: 'on', 'NeconyanTutorialStatus.v1': 'completed' });
            await page.goto('/', { waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
            await expect(page.locator('html')).toHaveClass(/neconyan-simple-mode/);
            await page.evaluate(() => window.NeconyanShell.showHome());
            await expect(page.locator('#neconyan-home-host .neconyan-home-intro > .neconyan-home-actions > .neconyan-home-primary')).toBeVisible();
            await expect(page.locator(PICKER)).toBeAttached();
            await expect(page.locator(PICKER)).toBeHidden();
        });
    });
}
