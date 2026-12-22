/* global document, window */
import { expect } from '@playwright/test';

/**
 * Opens Story Mode the way a person does. A chat that is not a story yet shows the
 * start panel first, so this presses 'Turn this chat into a story' there and waits
 * for the manuscript.
 */
export async function openStoryManuscript(page, { timeout } = {}) {
    await expect.poll(() => page.evaluate(() => window.NeconyanShell.activateMode('story')), { timeout }).toBe(true);
    await expect.poll(() => page.evaluate(() => {
        if (document.body.classList.contains('sbstory')) return true;
        const convert = document.querySelector('#sbstory-start-panel #sbstory-start-convert');
        if (convert && !convert.disabled) convert.click();
        return false;
    }), { timeout }).toBe(true);
    await expect(page.locator('#sbstory-start-panel')).toHaveCount(0);
}

/**
 * Finishes opening Story Mode after a mode button was pressed: a chat that is not a
 * story yet shows the start panel over the chat, a story shows its manuscript.
 * The extension loads on first use, so this waits longer than the default.
 */
export async function finishStoryEntry(page, { timeout = 15000 } = {}) {
    const convert = page.locator('#sbstory-start-panel #sbstory-start-convert');
    await expect(page.locator('#sbstory-start-panel #sbstory-start-convert:visible, #sbstory-bar:visible').first()).toBeVisible({ timeout });
    if (await convert.isVisible()) {
        await expect(page.locator('#chat')).toBeHidden();
        await convert.click();
    }
    await expect(page.locator('body')).toHaveClass(/(^|\s)sbstory(\s|$)/, { timeout });
    await expect(page.locator('#sbstory-start-panel')).toHaveCount(0);
}

/**
 * Opens Connection: from the header on desktop, from the More menu on phones.
 * The menu item is found by its icon, because its caption follows the app language.
 */
export async function openConnection(page, phone) {
    if (!phone) return page.locator('.sbstory-route-trigger:visible').first().click();
    await page.locator('#sbstory-more-button').tap();
    await page.locator('#sbstory-studio-menu button:has(.fa-plug)').tap();
}
