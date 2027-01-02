/* global document */
import { expect, test } from '@playwright/test';
import { installSyntheticLongChat, isolateSettingsSaves, openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';

test.use({ serviceWorkers: 'block' });

for (const phone of [true, false]) {
    test.describe(`Guided Generations settings shortcuts on ${phone ? 'phone' : 'desktop'}`, () => {
        test.use(phone ? IPHONE_SAFARI_CONTEXT : { viewport: { width: 1280, height: 900 } });
        const press = phone ? locator => locator.tap() : locator => locator.click();

        test.beforeEach(async ({ page, context }) => {
            if (phone) await installIPhoneSafari(context, { standalone: true });
            await isolateSettingsSaves(page, settings => {
                settings.firstRun = false;
                settings.accountStorage ??= {};
                settings.accountStorage['NeconyanTutorialStatus.v1'] = 'skipped';
            });
            await openQuietChatForSmoke(page);
            await expect(page.locator('#neconyan-home-skeleton')).toBeHidden();
            if (phone) await applyIOSOnlyCss(page);
            await installSyntheticLongChat(page, { messageCount: 4 });
            await page.evaluate(() => document.querySelectorAll('#nn-update-toast, #toast-container').forEach(element => element.remove()));
            await expect(page.locator('#gg_response_button')).toBeVisible();
        });

        const expectSettingsOpen = async page => {
            const drawer = page.locator('#extension_settings_guided-generations .inline-drawer').first();
            await expect(drawer).toHaveClass(/highlighted-drawer/);
            await expect(page.locator('.highlighted-drawer')).toHaveCount(1);
            await expect(drawer.locator('.inline-drawer-content').first()).toBeVisible();
            await expect.poll(() => drawer.evaluate(element => {
                const scroller = element.closest('.sb-shell-panel-scroller, .scrollableInner, .scrollableInnerFull').getBoundingClientRect();
                const top = element.getBoundingClientRect().top - scroller.top;
                return top >= 0 && top <= scroller.height / 4;
            })).toBe(true);
        };

        test('the wand menu opens the settings and keeps the draft', async ({ page }) => {
            await page.locator('#send_textarea').fill('An unsent line');
            await press(page.locator('#extensionsMenuButton'));
            await press(page.locator('#extensionsMenu > div').filter({ hasText: 'Guided Generations settings' }));
            await expectSettingsOpen(page);
            await expect(page.locator('#extensionsMenu')).toBeHidden();
            await expect(page.locator('#send_textarea')).toHaveValue('An unsent line');
        });

        if (phone) {
            test('the Guided row has no gear and keeps its height', async ({ page }) => {
                const row = page.locator('#gg-action-button-container');
                for (const width of [393, 360]) {
                    await page.setViewportSize({ width, height: 852 });
                    await expect(page.locator('#gg_settings_button')).toBeHidden();
                    const heights = await row.evaluate(element => {
                        const before = element.offsetHeight;
                        document.getElementById('gg_settings_button').remove();
                        return [before, element.offsetHeight];
                    });
                    expect(heights[0]).toBe(heights[1]);
                    await page.reload();
                    await expect(page.locator('#gg_response_button')).toBeAttached({ timeout: 60000 });
                }
            });
        } else {
            test('the gear is last in the row and steps aside when the row is full', async ({ page }) => {
                const gear = page.locator('#gg_settings_button');
                await expect(gear).toBeVisible();
                expect(await gear.evaluate(element => element.nextElementSibling)).toBeNull();
                const row = page.locator('#gg-action-button-container');
                await row.evaluate(element => {
                    const first = document.querySelector('.gg-regular-buttons-container').firstElementChild.getBoundingClientRect();
                    const last = document.getElementById('gg_response_button').getBoundingClientRect();
                    element.style.width = `${Math.ceil(last.right - first.left) + 12}px`;
                });
                await expect(gear).toBeHidden();
                expect(await page.locator('.gg-regular-buttons-container > :not([hidden])').evaluateAll(buttons => new Set(buttons.map(button => button.offsetTop)).size)).toBe(1);
                await row.evaluate(element => { element.style.width = ''; });
                await expect(gear).toBeVisible();

                await page.locator('#send_textarea').fill('An unsent line');
                await press(gear);
                await expectSettingsOpen(page);
                await expect(page.locator('#send_textarea')).toHaveValue('An unsent line');
            });

            test('the sidebar entry under Fine-tuning opens the settings', async ({ page }) => {
                const entry = page.locator('#neconyan-workspace-rail [data-neconyan-route="guided-generations"]');
                await expect(entry).not.toHaveAttribute('hidden');
                await entry.evaluate(element => { const group = element.closest('details'); if (group) group.open = true; });
                await press(entry);
                await expectSettingsOpen(page);
            });
        }
    });
}
