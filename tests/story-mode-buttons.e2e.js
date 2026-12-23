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
// Windows 98 and Windows Aero dress the composer themselves, so they are the styles where its text can go faint.
const TEXT_STYLES = ['calico', 'windows-98', 'windows-aero'];
const START_TEXT = '.sbstory-start-title, .sbstory-start-lead, .sbstory-start-note, .sbstory-start-subtitle, .sbstory-guide-count, .sbstory-guide-title, .sbstory-guide-text';
const STUDIO_TEXT = '#chat .mes .mes_text p, #sbstory-studio-header .sbstory-title, #sbstory-words, #sbstory-save, .sbstory-notice-text, #send_textarea';
const STUDIO_BUTTONS = '#sbstory-bar .sbstory-btn, #sbstory-studio-header .sbstory-chip';
// What a blank story adds: its list rows, their tools, the notices above the dock and Forget in the settings.
const LIST_BUTTONS = '#sbstory-start-blank, .sbstory-start-row button, .sbstory-start-tools button';
const NOTICE_BUTTONS = '.sbstory-notice-action, #sbstory-add';
const FORGET_BUTTONS = '.sbstory-consent-forget';
// The Cast: its switch and list in the Codex, and one person's page, which is a sheet of its own on phones.
const CAST_BUTTONS = '.sbstory-codex-parts button, .sbstory-cast button';
const CAST_PAGE_BUTTONS = '.sbstory-cast-page button';
const CAST_TEXT = '.sbstory-cast .sbstory-codex-heading, .sbstory-cast .sbstory-codex-note, .sbstory-cast .sbstory-codex-field-label, .sbstory-cast-role, .sbstory-cast-label, .sbstory-codex-row-title';
const CAST_PAGE_TEXT = '.sbstory-cast-title, .sbstory-cast-page label, .sbstory-cast-page legend, .sbstory-cast-page .sbstory-codex-note';
// The Ideas tab, with a list, the foundations and every form that can stand open in it.
const IDEAS_BUTTONS = '.sbstory-ideas button';
const IDEAS_TEXT = '.sbstory-ideas .sbstory-codex-heading, .sbstory-ideas .sbstory-codex-note, .sbstory-ideas .sbstory-codex-field-label, .sbstory-ideas .sbstory-codex-row-title, .sbstory-ideas .sbstory-cast-label, .sbstory-ideas-text, .sbstory-ideas-sends-text';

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

/** Checks the same buttons in every Shell Style, theme and accent, and keeps what was measured for the log. */
async function sweepButtons(page, report, surface, selector, phone) {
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
}

function logContrast(name, report) {
    console.log(`${name} ` + JSON.stringify(report.map(({ context, results }) => ({
        context,
        lowest: Math.min(...results.map(result => result.label)).toFixed(2),
        primary: results.find(result => /start-new|start-blank|continue|cast-add|cast-save|jot-save/.test(result.id))?.label.toFixed(2),
    }))));
}

/** Contrast of each visible text as it is drawn: every fill and every faded parent is counted, and a text box also reports its hint. */
function measureText(page, selector) {
    return page.evaluate(async (query) => {
        const { contrastRatio } = await import('/scripts/theme-contrast.js');
        const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const rgba = colour => {
            canvas.clearRect(0, 0, 1, 1);
            canvas.fillStyle = colour;
            canvas.fillRect(0, 0, 1, 1);
            const [red, green, blue, alpha] = canvas.getImageData(0, 0, 1, 1).data;
            return [red, green, blue, alpha / 255];
        };
        const over = (top, under) => {
            const alpha = top[3] + under[3] * (1 - top[3]);
            return alpha ? [0, 1, 2].map(i => (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / alpha).concat(alpha) : [0, 0, 0, 0];
        };
        const drawn = (node, ink) => {
            let layer = ink;
            for (let item = node; item; item = item.parentElement) {
                const style = getComputedStyle(item);
                layer = over(layer, rgba(style.backgroundColor));
                layer[3] *= Number(style.opacity);
            }
            return over(layer, rgba(getComputedStyle(document.body).getPropertyValue('--neco-surface'))).slice(0, 3);
        };
        const contrast = (node, style, fade = 1) => {
            const ink = rgba(style.color);
            ink[3] *= fade;
            return contrastRatio(drawn(node, ink), drawn(node, [0, 0, 0, 0]));
        };
        return [...document.querySelectorAll(query)]
            .filter(node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden')
            .flatMap(node => {
                const id = node.id || node.className || 'prose';
                const text = { id, label: contrast(node, getComputedStyle(node)) };
                if (node.id !== 'send_textarea') return [text];
                const hint = getComputedStyle(node, '::placeholder');
                return [text, { id: `${id} hint`, label: contrast(node, hint, Number(hint.opacity)) }];
            });
    }, selector);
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
            const sweep = (surface, selector) => sweepButtons(page, report, surface, selector, phone);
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
                logContrast('STORY_BUTTON_CONTRAST', report);
            }
        });

        test('the blank story list, the notices, Add and Forget keep readable labels and visible edges, and work by keyboard', async ({ page }) => {
            const phone = size === 'phone';
            const day = new Date().toISOString();
            await page.route('**/api/story-studio/manuscripts/list', route => route.fulfill({
                json: { ok: true, stories: [{ id: 'ms_0123456789abcdef', title: 'The Lamplighter', words: 212, passages: 3, created: day, updated: day }] },
            }));
            await openChat(page);
            const report = [];
            try {
                expect(await page.evaluate(() => window.NeconyanShell.activateMode('story'))).toBe(true);
                const more = page.locator('.sbstory-start-more');
                await expect(more).toHaveAttribute('aria-expanded', 'false');
                await more.focus();
                await page.keyboard.press('Enter');
                await expect(more).toHaveAttribute('aria-expanded', 'true');
                await expect(page.locator('.sbstory-start-tools button')).toHaveText(['Rename', 'Duplicate', 'Export', 'Delete']);
                await page.keyboard.press('Tab');
                await expect(page.locator('.sbstory-start-tools button').first()).toBeFocused();
                await sweepButtons(page, report, 'your stories', LIST_BUTTONS, phone);

                await page.evaluate(() => {
                    const story = window.SillyTavern.getContext().chatMetadata.story_mode ??= {};
                    story.connectionConsent = [{ role: 'any', saved: null, use: { profile: '', provider: 'openai', model: 'sample-model' }, at: Date.now() }];
                });
                await page.locator('#sbstory-start-convert').click();
                await finishStoryEntry(page);
                await page.evaluate(async () => {
                    const { showNotice } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/notices.js');
                    showNotice('save', { text: 'Not saved.', tone: 'warning', actions: [{ label: 'Try again', primary: true, onClick() {} }, { label: 'Download a copy', onClick() {} }] });
                    showNotice('typing', { text: 'Restored what you were typing.', tone: 'info', actions: [{ label: 'Discard', onClick() {} }] });
                });
                await page.locator('#send_textarea').fill('A line of my own.');
                await expect(page.locator('#sbstory-add')).toBeVisible();
                await sweepButtons(page, report, 'notices and Add', NOTICE_BUTTONS, phone);

                await page.locator('#send_textarea').fill('');
                await page.locator('#sbstory-more-button').click();
                await page.locator('#sbstory-studio-menu button', { hasText: 'Settings' }).click();
                await expect(page.locator(FORGET_BUTTONS)).toBeVisible();
                await sweepButtons(page, report, 'settings', FORGET_BUTTONS, phone);
            } finally {
                await setShellStyle(page, 'calico');
                await setTheme(page, 'Neconyan Calico');
                await setAccent(page, 'default');
                logContrast('BLANK_STORY_BUTTON_CONTRAST', report);
            }
        });

        test('the Cast keeps readable labels and text, visible edges and full-size buttons, in the list and on a page', async ({ page }) => {
            const phone = size === 'phone';
            await openChat(page);
            const report = [];
            const sweep = async (surface, buttons, text) => {
                await sweepButtons(page, report, surface, buttons, phone);
                for (const style of SHELL_STYLES) {
                    await setShellStyle(page, style);
                    for (const theme of THEMES) {
                        await setTheme(page, theme);
                        const results = await measureText(page, text);
                        expect(results.length, surface).toBeGreaterThan(2);
                        for (const result of results) expect.soft(result.label, `${surface} / ${style} / ${theme} ${result.id}`).toBeGreaterThanOrEqual(4.5);
                    }
                }
            };
            try {
                expect(await page.evaluate(() => window.NeconyanShell.activateMode('story'))).toBe(true);
                await page.locator('#sbstory-start-convert').click();
                await finishStoryEntry(page);
                await page.evaluate(() => {
                    const story = window.SillyTavern.getContext().chatMetadata.story_mode ??= {};
                    story.cast = { version: 1, people: [{ id: 'p_0123456789abcdef', name: 'Mara', aliases: [], role: 'The ferrywoman who never asks why', presence: 'off', loreUid: null, source: 'me' }] };
                });
                if (!await page.locator('#sbstory-tab-codex').isVisible()) await page.locator('#sbstory-inspector-toggle').click();
                await page.locator('#sbstory-tab-codex').click();
                await page.locator('.sbstory-codex-part-cast').click();
                await expect(page.locator('.sbstory-cast-row[data-sbstory-person]')).toHaveCount(1);
                await sweep('the Cast', CAST_BUTTONS, CAST_TEXT);

                await page.locator('.sbstory-cast-edit').click();
                await expect(page.locator('.sbstory-cast-page')).toBeVisible();
                await sweep('a person', CAST_PAGE_BUTTONS, CAST_PAGE_TEXT);
            } finally {
                await setShellStyle(page, 'calico');
                await setTheme(page, 'Neconyan Calico');
                await setAccent(page, 'default');
                logContrast('CAST_BUTTON_CONTRAST', report);
            }
        });

        test('Ideas keep readable labels and text, visible edges and full-size buttons', async ({ page }) => {
            const phone = size === 'phone';
            const idea = (values) => ({
                kind: 'note', topic: '', text: 'He has been living behind the glass.', parentId: '', status: 'open', pinned: false, source: 'me',
                premise: '', anchor: 0, usedAs: [], createdAt: 1, updatedAt: 1, ...values,
            });
            const ideas = { version: 1, items: [
                idea({ id: 'i_1', title: 'The keeper is in the lamp', pinned: true, source: 'model', kind: 'alternative', likeDiscarded: true }),
                idea({ id: 'i_2', title: 'A lamplighter afraid of the dark', topic: 'premise' }),
            ] };
            await page.route('**/api/story-studio/state/get', async (route) => {
                const response = await route.fetch();
                const body = await response.json();
                if (body.state) Object.assign(body.state, { ideas });
                await route.fulfill({ response, json: body });
            });
            await openChat(page);
            const report = [];
            const sweep = async (surface) => {
                await sweepButtons(page, report, surface, IDEAS_BUTTONS, phone);
                for (const style of SHELL_STYLES) {
                    await setShellStyle(page, style);
                    for (const theme of THEMES) {
                        await setTheme(page, theme);
                        const results = await measureText(page, IDEAS_TEXT);
                        expect(results.length, surface).toBeGreaterThan(2);
                        for (const result of results) expect.soft(result.label, `${surface} / ${style} / ${theme} ${result.id}`).toBeGreaterThanOrEqual(4.5);
                    }
                }
            };
            const press = (name) => page.locator(`[data-sbstory-idea-control^="${name}"]`).first().click();
            try {
                expect(await page.evaluate(() => window.NeconyanShell.activateMode('story'))).toBe(true);
                await page.locator('#sbstory-start-convert').click();
                await finishStoryEntry(page);
                if (!await page.locator('#sbstory-tab-ideas').isVisible()) await page.locator('#sbstory-inspector-toggle').click();
                await page.locator('#sbstory-tab-ideas').click();
                await expect(page.locator('[data-sbstory-idea="i_1"]')).toHaveCount(1);
                await press('more-list-i_1');
                await press('use-list-i_1');
                await press('way-rules-list-i_1');
                await sweep('Ideas');
                if (!await page.locator('[data-sbstory-idea-control="topic-premise"]').isVisible()) await press('foundations');
                await press('topic-premise');
                await sweep('Story foundations');
            } finally {
                await setShellStyle(page, 'calico');
                await setTheme(page, 'Neconyan Calico');
                await setAccent(page, 'default');
                logContrast('IDEAS_BUTTON_CONTRAST', report);
            }
        });

        test('small text and the writing hint stay readable where a Shell Style dresses the page itself', async ({ page }) => {
            await openChat(page);
            const sweep = async (surface, selector, expected) => {
                for (const style of TEXT_STYLES) {
                    await setShellStyle(page, style);
                    for (const theme of THEMES) {
                        await setTheme(page, theme);
                        for (const accent of ACCENTS) {
                            await setAccent(page, accent);
                            const results = await measureText(page, selector);
                            const context = `${surface} / ${style} / ${theme} / ${accent}`;
                            for (const id of expected) expect(results.map(result => result.id), context).toContain(id);
                            for (const result of results) expect.soft(result.label, `${context} ${result.id}`).toBeGreaterThanOrEqual(4.5);
                        }
                    }
                }
            };
            try {
                expect(await page.evaluate(() => window.NeconyanShell.activateMode('story'))).toBe(true);
                await page.locator('#sbstory-guide-open').click();
                await sweep('start page', START_TEXT, ['sbstory-start-lead', 'sbstory-start-note', 'sbstory-guide-count']);

                await page.locator('#sbstory-start-convert').click();
                await finishStoryEntry(page);
                await sweep('writing', STUDIO_TEXT, ['sbstory-words', 'send_textarea', 'send_textarea hint']);

                await page.locator('#sbstory-more-button').click();
                await page.locator('[data-sbstory-menu-chat-tools]').click();
                await expect(page.locator('body')).toHaveClass(/(^|\s)sbstory-chat-tools(\s|$)/);
                await sweep('chat tools shown', '#send_textarea', ['send_textarea', 'send_textarea hint']);
            } finally {
                await setShellStyle(page, 'calico');
                await setTheme(page, 'Neconyan Calico');
                await setAccent(page, 'default');
            }
        });
    });
}
