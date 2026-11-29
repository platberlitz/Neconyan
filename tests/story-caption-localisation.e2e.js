/* global window, localStorage */
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { acknowledgeSettingsSave, openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';

test.use({ serviceWorkers: 'block' });
test.setTimeout(120000);

for (const [locale, prose, unit, tooltip] of [
    ['zh-cn', '我喜欢猫', '词', '手稿中的词数（不含隐藏块）'],
    ['zh-tw', '我喜歡貓', '詞', '手稿中的詞數（不含隱藏區塊）'],
    ['ja-jp', '猫が好き', '語', '原稿内の単語数（非表示ブロックは除外）'],
    ['th-th', 'ฉันชอบแมว', 'คำ', 'คำในต้นฉบับ (ไม่นับบล็อกที่ซ่อนอยู่)'],
]) {
    test(`Story counts and exports an unspaced manuscript in ${locale}`, async ({ page }) => {
        await page.addInitScript(language => localStorage.setItem('language', language), locale);
        await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));
        await openQuietChatForSmoke(page);
        await expect(page.locator('html')).toHaveAttribute('lang', locale);
        await page.evaluate(async text => {
            const ctx = window.SillyTavern.getContext;
            window.SillyTavern.getContext = () => ({ ...ctx(), saveMetadata: async () => true });
            await window.NeconyanShell.activateMode('roleplay');
            const context = window.SillyTavern.getContext();
            context.chat.splice(0, context.chat.length,
                { name: 'Writer', is_user: true, is_system: false, send_date: Date.now(), mes: text, extra: {} },
                { name: 'Hidden', is_system: true, send_date: Date.now(), mes: 'Never export this.', extra: {} });
            await context.printMessages();
        }, prose);
        await expect.poll(() => page.evaluate(() => window.NeconyanShell.activateMode('story'))).toBe(true);
        const badge = page.locator('#sbstory-words');
        const button = page.locator('#sbstory-export');
        await expect(badge).toBeVisible();
        await expect(badge).toHaveText(`3 ${unit}`);
        await expect(badge).toHaveAttribute('title', tooltip);
        const manuscript = await page.evaluate(async () => (await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/api.js')).manuscript());
        expect(manuscript).toMatchObject({ words: 3, text: prose });
        await expect(button).toBeEnabled();
        const downloading = page.waitForEvent('download');
        await button.click();
        const download = await downloading;
        expect(download.suggestedFilename()).toBe(manuscript.fileName);
        expect(await readFile(await download.path(), 'utf8')).toBe(prose);
        await page.evaluate(async () => {
            window.SillyTavern.getContext().chat[0].mes = '…';
            (await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/ui.js')).refreshBar();
        });
        await expect(badge).toHaveText(`0 ${unit}`);
        await expect(button).toBeDisabled();
    });
}
