/* global document, getComputedStyle, globalThis */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

for (const phone of [false, true]) {
    test(`Catelier Interview assistant picker loads Scratchpad styles on ${phone ? 'phone' : 'desktop'} without opening Scratchpad first`, async ({ app }) => {
        test.setTimeout(180000);
        const account = await app.account({ phone });
        const page = await account.open({ workspace: false });

        await expect(page.locator('#neconyan-scratchpad-css')).toHaveCount(0);

        await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
        await page.locator('#sb_character_tab_creator').click();
        const creator = page.locator('#sb_character_creator_panel');
        await creator.getByRole('button', { name: 'Create a character', exact: true }).click();
        await creator.getByRole('button', { name: 'Interview', exact: true }).click();
        await creator.getByRole('button', { name: 'Add a character or assistant', exact: true }).click();

        const library = page.locator('.scratchpad-library');
        await expect(library).toBeVisible();

        const stylesheetLink = page.locator('#neconyan-scratchpad-css');
        await expect(stylesheetLink).toHaveCount(1);
        const linkInfo = await stylesheetLink.evaluate(link => ({
            media: link.media,
            hasSheet: Boolean(link.sheet),
            href: link.getAttribute('href') || '',
        }));
        expect(linkInfo.media).toBe('all');
        expect(linkInfo.hasSheet).toBe(true);
        expect(linkInfo.href).toContain('css/neconyan-scratchpad.css');

        const layout = await page.evaluate(() => {
            const root = document.querySelector('.scratchpad-library');
            const row = root?.querySelector('.scratchpad-library-row');
            const strong = row?.querySelector('.scratchpad-library-description strong');
            const small = row?.querySelector('.scratchpad-library-description small');
            const img = row?.querySelector('img');
            const actions = root?.querySelector(':scope > .scratchpad-library-actions');
            const actionButtons = Array.from(actions?.querySelectorAll('button') ?? []);
            const dialog = document.querySelector('dialog:has(.scratchpad-library)');

            const imgRect = img?.getBoundingClientRect();
            const strongRect = strong?.getBoundingClientRect();
            const smallRect = small?.getBoundingClientRect();
            const buttonRects = actionButtons.map(button => {
                const rect = button.getBoundingClientRect();
                return { top: rect.top, left: rect.left, right: rect.right };
            });

            return {
                rowDisplay: row ? getComputedStyle(row).display : null,
                strongDisplay: strong ? getComputedStyle(strong).display : null,
                smallDisplay: small ? getComputedStyle(small).display : null,
                strongBottom: strongRect?.bottom ?? null,
                smallTop: smallRect?.top ?? null,
                imgObjectFit: img ? getComputedStyle(img).objectFit : null,
                imgRadius: img ? getComputedStyle(img).borderTopLeftRadius : null,
                imgWidth: imgRect ? Math.round(imgRect.width) : null,
                imgHeight: imgRect ? Math.round(imgRect.height) : null,
                actionsDisplay: actions ? getComputedStyle(actions).display : null,
                actionButtonRects: buttonRects,
                buttonHeights: Array.from(root?.querySelectorAll('.scratchpad-library-button') ?? [], button => button.getBoundingClientRect().height),
                dialogWidth: dialog?.getBoundingClientRect().width ?? null,
            };
        });

        expect(layout.rowDisplay).toBe('grid');
        expect(layout.strongDisplay).toBe('block');
        expect(layout.smallDisplay).toBe('block');
        expect(layout.smallTop).toBeGreaterThanOrEqual(layout.strongBottom - 1);
        expect(layout.imgObjectFit).toBe('cover');
        expect(layout.imgRadius).toBe('16px');
        expect(layout.imgWidth).toBe(48);
        expect(layout.imgHeight).toBe(48);
        expect(layout.actionsDisplay).toBe('flex');
        expect(layout.actionButtonRects).toHaveLength(2);
        expect(Math.abs(layout.actionButtonRects[0].top - layout.actionButtonRects[1].top)).toBeLessThanOrEqual(2);
        expect(layout.actionButtonRects[1].left).toBeGreaterThanOrEqual(layout.actionButtonRects[0].right);
        expect(layout.buttonHeights.length).toBeGreaterThan(0);
        for (const height of layout.buttonHeights) {
            expect(height).toBeGreaterThanOrEqual(44);
        }
        expect(layout.dialogWidth).toBeLessThanOrEqual(phone ? 393 : 720);

        await page.getByRole('button', { name: 'Done', exact: true }).click();
        await page.evaluate(() => globalThis.NeconyanShell?.closeCharacters?.());
        await page.evaluate(async () => (await import('/scripts/scratchpad/index.js')).openScratchpad({ tab: 'chat' }));
        await expect(page.locator('#neconyan-scratchpad')).toBeVisible();

        const totalLinks = await page.evaluate(() => document.querySelectorAll('#neconyan-scratchpad-css, link[href*="neconyan-scratchpad.css"]').length);
        expect(totalLinks).toBe(1);
    });
}
