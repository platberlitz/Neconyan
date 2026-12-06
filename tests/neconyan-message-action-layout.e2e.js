/* global document, window, getComputedStyle */
import { expect, test } from '@playwright/test';
import { isolateSettingsSaves, openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';
import { createMockRoleplayStore } from './roleplay-browser-fixture.js';
import { IPHONE_SAFARI_CONTEXT, installIPhoneSafari, applyIOSOnlyCss } from './ios-safari-emulation.js';

test.setTimeout(120000);

async function openAgentChat(page, longText = false) {
    const storage = createMockRoleplayStore(() => page.evaluate(async () =>
        (await import('/scripts/roleplay-save-chain.js')).roleplayAccountStamp().account));
    await page.route('**/api/chats/get', route => storage.read(route));
    await openQuietChatForSmoke(page, { selectCharacter: false });
    await page.route('**/api/chats/save', route => storage.save(route));
    await page.evaluate(async longText => {
        const context = window.SillyTavern.getContext();
        const id = context.characters.length;
        context.characters.push({ name: 'UI Cat', avatar: 'none', chat: 'agent-ui-check', first_mes: '', mes_example: '', shallow: false, data: {} });
        await context.selectCharacterById(id, { switchMenu: false });
        const text = longText ? `${' '.repeat(120)}Indented text\n${'LongToken'.repeat(80)}\n${'A paragraph with literal <font> markup and readable words.\n'.repeat(45)}` : '';
        const beforeText = `${text}Original reply`;
        const afterText = `${text}Changed reply`;
        context.chat.splice(0, context.chat.length, {
            name: 'UI Cat', is_user: false, is_system: false, mes: afterText, send_date: new Date().toISOString(),
            extra: { inChatAgentTransformHistory: [{ agentName: 'UI Agent', beforeText, afterText }] },
        });
        await context.printMessages();
        (await import('/scripts/welcome-screen.js')).hideWelcomeHome();
    }, longText);
}

async function openMessageAction(scope, selector) {
    const action = scope.locator(selector);
    await expect(async () => {
        if (!await action.isVisible()) await scope.locator('.extraMesButtonsHint').click();
        await expect(action).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 20000 });
    return action;
}

async function checkPhoneAgentDiffScrolling(page, diff, context) {
    await applyIOSOnlyCss(page);
    await expect(diff).toHaveCSS('overflow-x', 'hidden');
    await expect(diff).toHaveCSS('overscroll-behavior-x', 'none');
    await expect(diff).toHaveCSS('touch-action', 'pan-y');
    expect(await diff.evaluate(el => getComputedStyle(el).userSelect)).not.toBe('none');
    const sizes = await diff.evaluate(el => {
        el.scrollTop = 0;
        return { width: el.clientWidth, scrollWidth: el.scrollWidth };
    });
    expect(sizes.scrollWidth).toBeLessThanOrEqual(sizes.width);
    const bounds = await diff.boundingBox();
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + Math.min(bounds.height / 2, 150);
    const touch = await context.newCDPSession(page);
    const swipe = async (dx, dy) => {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        for (let step = 1; step <= 8; step++) {
            await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * step / 8, y: y + dy * step / 8 }] });
        }
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await swipe(-80, 0);
    expect(await diff.evaluate(el => el.scrollLeft)).toBe(0);
    await swipe(80, 0);
    expect(await diff.evaluate(el => el.scrollLeft)).toBe(0);
    await swipe(0, -100);
    await expect.poll(() => diff.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    await touch.detach();
}

async function checkDesktopAgentDiffScrolling(page, diff) {
    await expect(diff).toHaveCSS('overflow-x', 'auto');
}

for (const phone of [false, true]) {
    test.describe(`${phone ? 'iPhone stand-in' : 'Desktop'} message actions`, () => {
        const checkScrolling = phone ? checkPhoneAgentDiffScrolling : checkDesktopAgentDiffScrolling;
        test.use(phone ? IPHONE_SAFARI_CONTEXT : { viewport: { width: 1280, height: 900 } });
        test.beforeEach(async ({ context, page }, testInfo) => {
            if (phone) await installIPhoneSafari(context, { standalone: true });
            // These tests switch themes and Shell Style. Keep those saves off the
            // preview account that other release tests share.
            await isolateSettingsSaves(page);
            await openAgentChat(page, testInfo.title.includes('long agent changes'));
            if (phone) await applyIOSOnlyCss(page);
        });

        test('keeps View agent changes compact before and after editing', async ({ page }, testInfo) => {
            const message = page.locator('#chat .mes[mesid="0"]');
            const action = await openMessageAction(message, '.mes_view_agent_changes');
            const checkSize = async () => {
                await expect(action).toBeVisible();
                await expect(action).toHaveCSS('aspect-ratio', 'auto');
                const bounds = await action.boundingBox();
                expect(bounds.height).toBeGreaterThanOrEqual(phone ? 44 : 30);
                expect(bounds.height).toBeLessThanOrEqual(60);
                expect(bounds.width).toBeGreaterThan(bounds.height);
            };
            await checkSize();
            await message.locator('.mes_edit').click();
            await message.locator('.edit_textarea').fill('Edited reply');
            await message.locator('.mes_edit_done').click();
            await openMessageAction(message, '.mes_view_agent_changes');
            await checkSize();
            await page.screenshot({ path: testInfo.outputPath('agent-action-size.png') });
            await action.click();
            await expect(page.locator('dialog[open]')).toContainText('UI Agent');
        });

        test('lines View agent changes up with the other message actions', async ({ page }) => {
            test.skip(!phone, 'The desktop menu is a multi-column grid');
            const message = page.locator('#chat .mes[mesid="0"]');
            await openMessageAction(message, '.mes_view_agent_changes');
            const rows = await message.locator('.extraMesButtons > *').evaluateAll(els => els
                .filter(el => el.getBoundingClientRect().height > 0)
                .map(el => {
                    const box = el.getBoundingClientRect();
                    const label = el.querySelector('.neconyan-action-label')?.getBoundingClientRect();
                    return { view: el.classList.contains('mes_view_agent_changes'), x: box.x, height: box.height, labelX: label?.x ?? null, padding: getComputedStyle(el).padding };
                }));
            const view = rows.find(row => row.view);
            const others = rows.filter(row => !row.view && row.labelX !== null);
            expect(view).toBeTruthy();
            expect(others.length).toBeGreaterThan(0);
            for (const row of others) {
                expect(Math.abs(view.x - row.x)).toBeLessThan(1);
                expect(Math.abs(view.labelX - row.labelX)).toBeLessThan(1.5);
                expect(Math.abs(view.height - row.height)).toBeLessThan(1);
                expect(view.padding).toBe(row.padding);
            }
        });

        test('left-aligns the wrapped Quick Image Gen message label', async ({ page }, testInfo) => {
            const message = page.locator('#chat .mes[mesid="0"]');
            const action = await openMessageAction(message, '.qig-message-generate');
            // Chromium 159 reports the same alignment by its canonical name, 'flow-start'.
            await expect(action).toHaveCSS('justify-content', /^(flex-start|flow-start)$/);
            await expect(action).toHaveCSS('text-align', 'left');
            const label = action.locator('.neconyan-action-label');
            const lines = await label.evaluate(el => {
                const range = document.createRange();
                range.selectNodeContents(el);
                return [...range.getClientRects()].map(rect => ({ left: rect.left, right: rect.right }));
            });
            expect(lines.length).toBeGreaterThan(1);
            for (const line of lines) expect(Math.abs(line.left - lines[0].left)).toBeLessThan(1);
            await action.scrollIntoViewIfNeeded();
            await page.screenshot({ path: testInfo.outputPath('image-action-alignment.png') });
        });

        test('keeps inserted and deleted agent text readable in light and dark themes', async ({ page }, testInfo) => {
            await (await openMessageAction(page.locator('#chat .mes[mesid="0"]'), '.mes_view_agent_changes')).click();
            const diff = page.locator('dialog[open] .ica-transform-diff');
            await expect(diff).toBeVisible();
            for (const theme of ['Neconyan Calico', 'Nord Light', 'Solarized Light', 'Neconyan Calico Dark']) {
                await page.locator('#themes').evaluate((el, name) => window.jQuery(el).val(name).trigger('change'), theme);
                const highlights = await diff.locator('.ica-transform-diff-part--ins, .ica-transform-diff-part--del').evaluateAll(elements => {
                    const canvas = document.createElement('canvas');
                    canvas.width = canvas.height = 1;
                    const context = canvas.getContext('2d', { willReadFrequently: true });
                    const rgba = colour => {
                        context.clearRect(0, 0, 1, 1);
                        context.fillStyle = colour;
                        context.fillRect(0, 0, 1, 1);
                        return [...context.getImageData(0, 0, 1, 1).data];
                    };
                    const luminance = channels => channels.slice(0, 3).map(value => {
                        const c = value / 255;
                        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
                    }).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
                    return elements.map(el => {
                        const style = getComputedStyle(el);
                        const backdrop = rgba(getComputedStyle(el.parentElement).backgroundColor);
                        const tint = rgba(style.backgroundColor);
                        const background = tint.map((value, i) => i < 3 ? value * tint[3] / 255 + backdrop[i] * (1 - tint[3] / 255) : 255);
                        const ink = luminance(rgba(style.color));
                        const surface = luminance(background);
                        return { contrast: (Math.max(ink, surface) + 0.05) / (Math.min(ink, surface) + 0.05), colour: style.backgroundColor, decoration: style.textDecorationLine };
                    });
                });
                expect(highlights).toHaveLength(2);
                for (const highlight of highlights) expect(highlight.contrast, `${theme} change text contrast`).toBeGreaterThanOrEqual(4.5);
                expect(highlights[0].colour).not.toBe(highlights[1].colour);
                expect(highlights.some(highlight => highlight.decoration === 'line-through')).toBe(true);
                await page.screenshot({ path: testInfo.outputPath(`agent-diff-${theme}.png`) });
            }
        });

        test('keeps long agent changes vertically scrollable without sideways overflow', async ({ page, context }, testInfo) => {
            await (await openMessageAction(page.locator('#chat .mes[mesid="0"]'), '.mes_view_agent_changes')).click();
            const diff = page.locator('dialog[open] .ica-transform-diff');
            await page.locator('#themes').evaluate(el => window.jQuery(el).val('Neconyan Calico').trigger('change'));
            for (const theme of ['calico', 'windows-98']) {
                await page.evaluate(id => window.NeconyanShell.applyTheme(id), theme);
                await page.waitForFunction(id => id === 'calico' || document.querySelector(`link[data-sb-shell-style="${id}"]`)?.sheet, theme);
                await expect(diff).toBeVisible();
                const sizes = await diff.evaluate(el => ({ width: el.clientWidth, scrollWidth: el.scrollWidth, height: el.clientHeight, scrollHeight: el.scrollHeight }));
                expect(sizes.scrollHeight).toBeGreaterThan(sizes.height);
                await checkScrolling(page, diff, context);
                await page.screenshot({ path: testInfo.outputPath(`agent-diff-scroll-${theme}.png`) });
            }
        });
    });
}
