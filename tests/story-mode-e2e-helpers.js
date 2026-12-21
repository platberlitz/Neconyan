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
