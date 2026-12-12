/* global document, window, localStorage, getComputedStyle */
import { expect, test } from '@playwright/test';
import { acknowledgeSettingsSave } from './chat-scroll-regression-helpers.js';

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });
test.describe.configure({ mode: 'serial' });
test.setTimeout(120000);

test('ar-sa popups and toasts apply dir="auto" bidi ordering without leaking into widget modals', async ({ browser }) => {
    const context = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
    });
    await context.addInitScript(() => {
        localStorage.setItem('language', 'ar-sa');
    });
    const page = await context.newPage();
    await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));

    try {
        await page.goto('/');
        await page.waitForFunction(() => window.NeconyanShell && document.body.classList.contains('neconyan-rail-ready'));
        await expect(page.locator('html')).toHaveAttribute('lang', 'ar-sa');

        // 1. No-dialog toasts first (before any Popup is opened)
        await page.evaluate(() => {
            window.toastr.remove();
            window.toastr.success('تم حذف رسالتك المباشرة مع Nova.');
        });
        const directToast = page.locator('#toast-container .toast').first();
        const directToastMsg = directToast.locator('.toast-message');
        await expect(directToastMsg).toHaveAttribute('dir', 'auto');
        expect(await directToastMsg.evaluate(el => getComputedStyle(el).direction)).toBe('rtl');
        expect(await directToast.evaluate(el => getComputedStyle(el).direction)).toBe('ltr');

        // Live MutationObserver translation of an English Conversation toast
        await page.evaluate(() => {
            window.toastr.remove();
            window.toastr.info('Conversation Mode activated for Nova.');
        });
        const localizedToastMsg = page.locator('#toast-container .toast-message').first();
        await expect(localizedToastMsg).toHaveText('تم تفعيل وضع المحادثة لـ Nova.');
        await expect(localizedToastMsg).toHaveAttribute('dir', 'auto');
        expect(await localizedToastMsg.evaluate(el => getComputedStyle(el).direction)).toBe('rtl');

        // 2. Multi-toast & mixed title/message isolation
        await page.evaluate(() => {
            window.toastr.remove();
            window.toastr.success('تم حذف الرسالة المباشرة الجماعية \'Group chat\'.');
            window.toastr.info('English top toast.');
            window.toastr.warning('تعذر حذف هذه الرسالة المباشرة.', 'Nova');
        });
        const englishToastMsg = page.locator('#toast-container .toast-message', { hasText: 'English top toast.' });
        const groupArabicToastMsg = page.locator('#toast-container .toast-message', { hasText: 'Group chat' });
        const mixedToast = page.locator('#toast-container .toast').filter({ hasText: 'Nova' });
        const mixedToastTitle = mixedToast.locator('.toast-title');
        const mixedToastMsg = mixedToast.locator('.toast-message');

        await expect(englishToastMsg).toHaveAttribute('dir', 'auto');
        expect(await englishToastMsg.evaluate(el => getComputedStyle(el).direction)).toBe('ltr');
        await expect(groupArabicToastMsg).toHaveAttribute('dir', 'auto');
        expect(await groupArabicToastMsg.evaluate(el => getComputedStyle(el).direction)).toBe('rtl');
        await expect(mixedToastTitle).toHaveAttribute('dir', 'auto');
        expect(await mixedToastTitle.evaluate(el => getComputedStyle(el).direction)).toBe('ltr');
        await expect(mixedToastMsg).toHaveAttribute('dir', 'auto');
        expect(await mixedToastMsg.evaluate(el => getComputedStyle(el).direction)).toBe('rtl');

        await page.evaluate(() => window.toastr.remove());

        // 3. Plain-string confirm popup (callGenericPopup)
        await page.evaluate(async () => {
            const { callGenericPopup, POPUP_TYPE } = await import('/scripts/popup.js');
            window.__bidiPopupPromise = callGenericPopup('حذف رسالتك المباشرة مع Nova؟ لا يمكن التراجع عن هذا الإجراء.', POPUP_TYPE.CONFIRM);
        });
        const confirmDialog = page.locator('dialog[open].popup').filter({ hasText: 'حذف رسالتك المباشرة مع Nova؟' });
        const confirmContent = confirmDialog.locator('.popup-content');
        await expect(confirmDialog).toBeVisible();
        await expect(confirmContent).toHaveAttribute('dir', 'auto');
        expect(await confirmContent.evaluate(el => getComputedStyle(el).direction)).toBe('rtl');
        await confirmDialog.locator('.popup-button-cancel').click();
        await expect(confirmDialog).toHaveCount(0);

        // 4. Header + text confirm popup (Popup.show.confirm)
        await page.evaluate(async () => {
            const { Popup } = await import('/scripts/popup.js');
            window.__bidiPopupPromise = Popup.show.confirm('Nova', 'حذف رسالتك المباشرة مع Nova؟ لا يمكن التراجع عن هذا الإجراء.');
        });
        const headerConfirmDialog = page.locator('dialog[open].popup').filter({ hasText: 'حذف رسالتك المباشرة مع Nova؟' });
        const headerConfirmContent = headerConfirmDialog.locator('.popup-content');
        await expect(headerConfirmDialog).toBeVisible();
        const popupHeading = headerConfirmContent.locator('h3');
        await expect(popupHeading).toHaveAttribute('dir', 'auto');
        expect(await popupHeading.evaluate(el => getComputedStyle(el).direction)).toBe('ltr');
        await expect(headerConfirmContent).toHaveAttribute('dir', 'auto');
        expect(await headerConfirmContent.evaluate(el => getComputedStyle(el).direction)).toBe('rtl');
        await headerConfirmDialog.locator('.popup-button-cancel').click();
        await expect(headerConfirmDialog).toHaveCount(0);

        // 5. Widget & mixed-template popup non-leakage
        await page.evaluate(async () => {
            const { Popup, POPUP_TYPE } = await import('/scripts/popup.js');
            const popup = new Popup('<section><h2>ما الجديد</h2><p>English highlight.</p></section>', POPUP_TYPE.TEXT);
            window.__bidiPopupPromise = popup.show();
        });
        const widgetDialog = page.locator('dialog[open].popup').filter({ hasText: 'English highlight.' });
        const widgetContent = widgetDialog.locator('.popup-content');
        await expect(widgetDialog).toBeVisible();
        expect(await widgetContent.evaluate(el => el.hasAttribute('dir'))).toBe(false);
        expect(await widgetContent.evaluate(el => getComputedStyle(el).direction)).toBe('ltr');
        const widgetHeading = widgetContent.locator('h2');
        const widgetParagraph = widgetContent.locator('p');
        await expect(widgetHeading).toHaveAttribute('dir', 'auto');
        expect(await widgetHeading.evaluate(el => getComputedStyle(el).direction)).toBe('rtl');
        await expect(widgetParagraph).toHaveAttribute('dir', 'auto');
        expect(await widgetParagraph.evaluate(el => getComputedStyle(el).direction)).toBe('ltr');
        await widgetDialog.locator('.popup-button-ok').click();
        await expect(widgetDialog).toHaveCount(0);

        await page.evaluate(async () => {
            const { Popup, POPUP_TYPE } = await import('/scripts/popup.js');
            const popup = new Popup(
                '<div>واجهة برمجة التطبيقات</div><span class="tokenItemizingSubclass">ملاحظة</span><h3 class="flex-container"><span>عنوان</span><button type="button">x</button></h3>',
                POPUP_TYPE.TEXT,
            );
            window.__bidiPopupPromise = popup.show();
        });
        const mixedDialog = page.locator('dialog[open].popup').filter({ hasText: 'واجهة برمجة التطبيقات' });
        const mixedContent = mixedDialog.locator('.popup-content');
        await expect(mixedDialog).toBeVisible();
        expect(await mixedContent.evaluate(el => el.hasAttribute('dir'))).toBe(false);
        expect(await mixedContent.evaluate(el => getComputedStyle(el).direction)).toBe('ltr');
        expect(await mixedContent.locator('h3.flex-container').evaluate(el => el.hasAttribute('dir'))).toBe(false);
        await mixedDialog.locator('.popup-button-ok').click();
        await expect(mixedDialog).toHaveCount(0);
    } finally {
        await context.close();
    }
});

test('en popups and toasts keep LTR direction unchanged', async ({ browser }) => {
    const context = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));

    try {
        await page.goto('/');
        await page.waitForFunction(() => window.NeconyanShell && document.body.classList.contains('neconyan-rail-ready'));
        await expect(page.locator('html')).toHaveAttribute('lang', 'en');

        await page.evaluate(async () => {
            window.toastr.remove();
            window.toastr.success('Deleted your DM with Nova.', 'Conversation');
            const { Popup } = await import('/scripts/popup.js');
            window.__bidiPopupPromise = Popup.show.confirm('Delete DM', 'Delete your DM with Nova?');
        });

        const dialog = page.locator('dialog[open].popup').filter({ hasText: 'Delete your DM with Nova?' });
        await expect(dialog).toBeVisible();
        const popupContent = dialog.locator('.popup-content');
        const popupHeading = popupContent.locator('h3');
        const toastTitle = page.locator('#toast-container .toast-title').first();
        const toastMsg = page.locator('#toast-container .toast-message').first();

        expect(await popupContent.evaluate(el => getComputedStyle(el).direction)).toBe('ltr');
        expect(await popupHeading.evaluate(el => getComputedStyle(el).direction)).toBe('ltr');
        expect(await toastTitle.evaluate(el => getComputedStyle(el).direction)).toBe('ltr');
        expect(await toastMsg.evaluate(el => getComputedStyle(el).direction)).toBe('ltr');

        await dialog.locator('.popup-button-cancel').click();
        await expect(dialog).toHaveCount(0);
    } finally {
        await context.close();
    }
});
