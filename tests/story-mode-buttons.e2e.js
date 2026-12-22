/* global document, getComputedStyle, window */
import { expect, test } from '@playwright/test';
import { acknowledgeSettingsSave, openQuietChatForSmoke, settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { finishStoryEntry } from './story-mode-e2e-helpers.js';

test.setTimeout(300000);

const SIZES = {
    phone: { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true },
    desktop: { viewport: { width: 1280, height: 900 } },
};
const THEMES = ['Neconyan Calico', 'Neconyan Calico Dark'];
const ACCENTS = ['default', 'Mint Glass', 'Plum Wine'];
const SHELL_STYLES = ['calico', 'windows-98', 'kittyless'];
const START_BUTTONS = '#sbstory-start-panel .sbstory-start-btn';
const GUIDE_BUTTONS = '#sbstory-guide-bubble .sbstory-start-btn';
const STUDIO_BUTTONS = '#sbstory-bar .sbstory-btn, #sbstory-studio-header .sbstory-chip';

async function openChat(page) {
    await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));
    await openQuietChatForSmoke(page);
    await page.addStyleTag({ content: '#toast-container, #nn-update-toast { display: none !important; }' });
    await page.evaluate(async () => {
        const getContext = window.SillyTavern.getContext;
        window.SillyTavern.getContext = () => ({ ...getContext(), saveMetadata: async () => true });
        await window.NeconyanShell.activateMode('roleplay');
    });
}

async function setTheme(page, theme) {
    await page.locator('#themes').evaluate((node, name) => {
        node.value = name;
        node.dispatchEvent(new Event('change', { bubbles: true }));
    }, theme);
    await settleCssTransitions(page);
}

async function setAccent(page, accent) {
    if (accent === 'default') {
        await page.evaluate(() => document.querySelector('.sb-accent-preset[data-accent="calico"], .sb-accent-preset[data-accent="default"]')?.click());
    } else {
        await page.locator(`.sb-accent-profile-apply[aria-label="Apply ${accent} accent profile"]`).evaluate(node => node.click());
        await expect(page.locator('html')).toHaveAttribute('data-neconyan-accent', 'custom');
    }
    await settleCssTransitions(page);
}

async function setShellStyle(page, style) {
    await page.evaluate(name => window.NeconyanShell.applyTheme(name), style);
    await expect(page.locator('html')).toHaveAttribute('data-sb-theme', style);
    await settleCssTransitions(page);
}

/** Measures every visible, enabled button matching the selector in one pass, so a theme change cannot rebuild nodes in between. */
function measure(page, selector) {
    return page.evaluate(async (query) => {
        const { contrastRatio } = await import('/scripts/theme-contrast.js');
        const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const channels = colour => {
            canvas.clearRect(0, 0, 1, 1);
            canvas.fillStyle = colour;
            canvas.fillRect(0, 0, 1, 1);
            return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const background = node => {
            const ancestors = [];
            while (node) { ancestors.unshift(node); node = node.parentElement; }
            canvas.clearRect(0, 0, 1, 1);
            canvas.fillStyle = getComputedStyle(document.body).getPropertyValue('--neco-surface');
            canvas.fillRect(0, 0, 1, 1);
            ancestors.forEach(ancestor => {
                canvas.fillStyle = getComputedStyle(ancestor).backgroundColor;
                canvas.fillRect(0, 0, 1, 1);
            });
            return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        return [...document.querySelectorAll(query)]
            .filter(node => node.getClientRects().length && !node.disabled && getComputedStyle(node).visibility !== 'hidden')
            .map(node => {
                const style = getComputedStyle(node);
                const label = [...node.children].find(child => child.tagName === 'SPAN' && child.getClientRects().length);
                const iconOnly = !label;
                const ink = channels(getComputedStyle(label || node).color);
                const fill = background(node);
                const adjacent = background(node.parentElement);
                const hasBorder = style.borderStyle !== 'none' && parseFloat(style.borderTopWidth) > 0;
                const box = node.getBoundingClientRect();
                return {
                    id: node.id || node.className,
                    iconOnly,
                    label: contrastRatio(ink, fill),
                    boundary: Math.max(hasBorder ? contrastRatio(channels(style.borderTopColor), adjacent) : 1, contrastRatio(fill, adjacent)),
                    drawn: hasBorder || style.backgroundColor !== 'rgba(0, 0, 0, 0)',
                    width: box.width,
                    height: box.height,
                };
            });
    }, selector);
}

function check(results, context, phone) {
    expect(results.length, context).toBeGreaterThan(0);
    for (const button of results) {
        const where = `${context} ${button.id}`;
        expect(button.label, where).toBeGreaterThanOrEqual(button.iconOnly ? 3 : 4.5);
        expect(button.drawn, where).toBe(true);
        if (phone) {
            expect(button.height, where).toBeGreaterThanOrEqual(44);
            expect(button.width, where).toBeGreaterThanOrEqual(44);
        }
    }
}

for (const [size, options] of Object.entries(SIZES)) {
    test.describe(`Story Mode buttons on ${size}`, () => {
        test.use(options);

        test('every start panel and Studio button keeps its label readable and its edge visible across themes, accents and Shell Styles', async ({ page }) => {
            const phone = size === 'phone';
            await openChat(page);
            const rail = page.locator('#neconyan-workspace-rail');
            const openRail = async () => {
                if (phone && await rail.getAttribute('aria-hidden') !== 'false') {
                    await page.locator('#sb-hamburger').tap();
                    await expect(rail).toHaveAttribute('aria-hidden', 'false');
                }
            };
            const report = [];
            const sweep = async (surface, selector) => {
                for (const style of SHELL_STYLES) {
                    await setShellStyle(page, style);
                    for (const theme of THEMES) {
                        await setTheme(page, theme);
                        for (const accent of ACCENTS) {
                            await setAccent(page, accent);
                            const results = await measure(page, selector);
                            const context = `${surface} / ${style} / ${theme} / ${accent}`;
                            report.push({ context, results });
                            check(results, context, phone);
                        }
                    }
                }
            };
            try {
                await openRail();
                await rail.locator('[data-neconyan-chat-mode="story"]').click();
                await expect(page.locator('#sbstory-start-panel')).toBeVisible();
                await sweep('start panel', START_BUTTONS);

                // The second step has Back, Next and Close all switched on.
                await page.locator('#sbstory-guide-open').click();
                await page.locator('.sbstory-guide-nav .sbstory-start-btn').last().click();
                await expect(page.locator(GUIDE_BUTTONS)).toHaveCount(3);
                await expect(page.locator(`${GUIDE_BUTTONS}:enabled`)).toHaveCount(3);
                await sweep('tour', GUIDE_BUTTONS);

                await page.locator('#sbstory-start-convert').click();
                await finishStoryEntry(page);
                await expect(page.locator('#sbstory-continue')).toHaveClass(/menu_button_primary/);
                await sweep('studio', STUDIO_BUTTONS);
            } finally {
                await setShellStyle(page, 'calico');
                await setTheme(page, 'Neconyan Calico');
                await setAccent(page, 'default');
                console.log('STORY_BUTTON_CONTRAST ' + JSON.stringify(report.map(({ context, results }) => ({
                    context,
                    lowest: Math.min(...results.map(result => result.label)).toFixed(2),
                    primary: results.find(result => /start-new|continue/.test(result.id))?.label.toFixed(2),
                }))));
            }
        });
    });
}
