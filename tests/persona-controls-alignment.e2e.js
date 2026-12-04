/* global document, window, localStorage */
import { expect, test } from '@playwright/test';
import { isolateSettingsSaves, openPersonaEditor, openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';

// Hypr Glow sets the section tabs in a wide monospace font, which is where the Description label used to be clipped.
const SHELL_THEME = 'hypr-glow';

for (const phone of [true, false]) {
    test.describe(`Persona action alignment on ${phone ? 'phone' : 'desktop'}`, () => {
        test.use(phone ? { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true } : { viewport: { width: 1050, height: 900 } });

        test.beforeEach(async ({ context }) => {
            await context.addInitScript(theme => localStorage.setItem('sb-theme', theme), SHELL_THEME);
        });

        test('sizes the action buttons equally and keeps every section tab label whole', async ({ page }, testInfo) => {
            test.setTimeout(90000);
            await isolateSettingsSaves(page, settings => {
                settings.firstRun = false;
                settings.accountStorage ??= {};
                settings.accountStorage['NeconyanTutorialStatus.v1'] = 'skipped';
                settings.accountStorage['neconyanToolTourInvite.persona'] = 'seen';
                // The saved shell style decides the theme; the stored value alone is replaced by it at startup.
                settings.power_user.neconyan_shell_style = SHELL_THEME;
            });
            await openQuietChatForSmoke(page, { selectCharacter: false });
            await page.evaluate(async () => {
                const { setPersonaDescription } = await import('/scripts/personas.js');
                setPersonaDescription();
                window.NeconyanShell.openTab('characters', 'persona');
            });
            await openPersonaEditor(page);
            await expect(page.locator('html')).toHaveAttribute('data-sb-theme', SHELL_THEME);

            await page.evaluate(() => {
                document.querySelectorAll('#nn-update-toast, #toast-container').forEach(element => element.remove());
            });
            await page.locator('#persona_selected_masthead').scrollIntoViewIfNeeded();

            const geometry = await page.evaluate(() => {
                const box = element => {
                    const rect = element.getBoundingClientRect();
                    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
                };
                const actions = document.querySelector('#PersonaManagement .persona-controls-actions');
                const buttons = Array.from(actions.querySelectorAll(':scope > .menu_button'))
                    .filter(element => element.getClientRects().length)
                    .map(element => ({ id: element.id, text: element.textContent.trim(), ...box(element), clipped: element.scrollWidth > element.clientWidth + 1 }));
                const tabs = Array.from(document.querySelectorAll('#PersonaManagement .persona-editor-tabs .sb-shell-tab'))
                    .filter(element => element.getClientRects().length)
                    .map(element => {
                        const label = element.querySelector('.sb-shell-tab-copy strong');
                        const range = document.createRange();
                        range.selectNodeContents(label);
                        return {
                            text: label.textContent.trim(),
                            tab: box(element),
                            // The text can sit in several boxes when the tab has icon and label side by side.
                            labelRight: Math.max(...Array.from(range.getClientRects(), rect => rect.right)),
                            labelLeft: Math.min(...Array.from(range.getClientRects(), rect => rect.left)),
                        };
                    });
                return { actions: box(actions), buttons, tabs };
            });

            expect(geometry.buttons.map(button => button.text)).toEqual(['Rename', 'Author\'s Note', 'Image', 'Export']);
            for (const { width } of geometry.buttons) expect(width).toBeCloseTo(geometry.buttons[0].width, 0);
            for (const { height } of geometry.buttons) expect(height).toBeCloseTo(geometry.buttons[0].height, 0);
            for (const button of geometry.buttons) expect(button.clipped).toBe(false);

            // Two equal columns: the left pair starts together, the right pair starts together, and each row spans the actions block.
            expect(geometry.buttons[0].left).toBeCloseTo(geometry.actions.left, 0);
            expect(geometry.buttons[1].right).toBeCloseTo(geometry.actions.right, 0);
            expect(geometry.buttons[2].left).toBeCloseTo(geometry.actions.left, 0);
            expect(geometry.buttons[3].right).toBeCloseTo(geometry.actions.right, 0);
            expect(geometry.buttons[2].top).toBeCloseTo(geometry.buttons[0].bottom + 6, 0);
            expect(geometry.buttons[3].top).toBeCloseTo(geometry.buttons[0].bottom + 6, 0);
            expect(geometry.buttons[1].left).toBeCloseTo(geometry.buttons[0].right + 6, 0);

            expect(geometry.tabs.map(tab => tab.text)).toEqual(['Description', 'Locks', 'More']);
            for (const tab of geometry.tabs) {
                expect(tab.labelLeft).toBeGreaterThanOrEqual(tab.tab.left);
                expect(tab.labelRight).toBeLessThanOrEqual(tab.tab.right);
            }

            await page.screenshot({ path: testInfo.outputPath(`persona-controls-${phone ? 'phone' : 'desktop'}.png`) });
        });
    });
}
