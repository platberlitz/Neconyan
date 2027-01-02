/* global document, window */
import { expect, test } from '@playwright/test';
import { installSyntheticLongChat, isolateSettingsSaves, openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';

test.use({ serviceWorkers: 'block' });

for (const phone of [true, false]) {
    test.describe(`Bottom Bar Buttons shortcut on ${phone ? 'phone' : 'desktop'}`, () => {
        test.use(phone ? IPHONE_SAFARI_CONTEXT : { viewport: { width: 1280, height: 900 } });
        const press = phone ? locator => locator.tap() : locator => locator.click();

        test.beforeEach(async ({ page, context }) => {
            if (phone) await installIPhoneSafari(context, { standalone: true });
            await isolateSettingsSaves(page, settings => {
                settings.firstRun = false;
                settings.accountStorage ??= {};
                settings.accountStorage['NeconyanTutorialStatus.v1'] = 'skipped';
                settings.accountStorage['neconyanToolTourInvite.persona'] = 'seen';
            });
            await openQuietChatForSmoke(page);
            await expect(page.locator('#neconyan-home-skeleton')).toBeHidden();
            if (phone) await applyIOSOnlyCss(page);
            await installSyntheticLongChat(page, { messageCount: 4 });
            await page.evaluate(() => document.querySelectorAll('#nn-update-toast, #toast-container').forEach(element => element.remove()));
        });

        test('opens the list for this device at its heading and changes the bar', async ({ page }) => {
            const gear = page.locator('#sb-bottom-chat-bar').getByRole('button', { name: 'Choose bar buttons' });
            const draft = page.locator('#send_textarea');
            await draft.fill('An unsent line');

            if (phone) {
                await expect(gear).toBeHidden();
                await press(page.locator('#sb-persona-bubble'));
                await press(page.getByRole('dialog', { name: 'Switch persona' }).getByRole('region', { name: 'Bottom Bar Buttons' }).getByRole('button', { name: 'Choose' }));
            } else {
                await press(page.locator('#sb-persona-bubble'));
                await expect(page.getByRole('dialog', { name: 'Switch persona' })).toBeVisible();
                await expect(page.locator('.sb-persona-picker-bar-buttons')).toHaveCount(0);
                await page.keyboard.press('Escape');
                expect(await gear.evaluate(element => element.nextElementSibling.title)).toBe('Hide bottom chat bar');
                await press(gear);
            }

            const list = page.locator(`#sb-${phone ? 'mobile' : 'desktop'}-bottom-bar-buttons-list`);
            const group = page.locator('.sb-bottom-bar-buttons-group').filter({ has: list });
            await expect(group).toHaveClass(/highlighted-drawer/);
            await expect(page.locator('.highlighted-drawer')).toHaveCount(1);
            await expect(list).toBeVisible();
            await expect(page.locator(`#sb-${phone ? 'desktop' : 'mobile'}-bottom-bar-buttons-list`)).toBeHidden();
            await expect.poll(() => group.evaluate(element => {
                const scroller = element.closest('.sb-shell-panel-scroller, .scrollableInner, .scrollableInnerFull').getBoundingClientRect();
                const top = element.getBoundingClientRect().top - scroller.top;
                return top >= 0 && top <= scroller.height / 4;
            })).toBe(true);

            await expect(list.locator('[data-sb-bottom-bar-button-row="barSettings"]')).toHaveCount(phone ? 0 : 1);
            const unit = phone ? 'rename' : 'search';
            const control = phone
                ? page.locator('#sb-bottom-chat-bar button[title="Rename chat"]')
                : page.locator('#sb-bottom-chat-bar .sb-bottom-chat-search-field');
            await expect(control).not.toHaveClass(/displayNone/);
            await press(list.locator(`[data-sb-bottom-bar-button-toggle="${unit}"]`));
            await expect(control).toHaveClass(/displayNone/);
            await expect(draft).toHaveValue('An unsent line');
            expect(await page.evaluate(() => window.localStorage.getItem('sb-bottom-chat-bar-buttons') !== null)).toBe(true);
        });
    });
}
