/* global document, getComputedStyle, localStorage, window, requestAnimationFrame */
import { expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { acknowledgeSettingsSave, settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { notesApi, openNotes } from './notebooks-browser-fixture.js';
import { IPHONE_SAFARI_CONTEXT, applyIOSOnlyCss, installIPhoneSafari } from './ios-safari-emulation.js';

// Steps shared by the notebook deletion checks. They assert here so that each test reads as one story.
export const accents = { default: 'rgba(229, 137, 75,1)', mint: 'rgba(110,231,183,1)', plum: 'rgba(126,34,206,1)' };
export const question = (name, count) => count === 0
    ? `Delete the empty notebook '${name}'?`
    : `Delete the notebook '${name}' and its ${count} ${count === 1 ? 'note' : 'notes'}?`;

export async function withPage(browser, phone, testInfo, run) {
    const viewport = phone ? { width: 393, height: 852 } : { width: 1280, height: 900 };
    const context = await browser.newContext({
        ...(phone ? IPHONE_SAFARI_CONTEXT : { viewport }),
        baseURL: testInfo.project.use.baseURL,
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
    });
    try {
        if (phone) await installIPhoneSafari(context, { standalone: true });
        const page = await context.newPage();
        // Parallel workers share one preview; a settings save that loses to another page would raise
        // the 'Settings changed on another device' dialog over the notebook tools.
        await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));
        // A late Quick Image Gen question is answered Cancel whenever it covers a control. Its wording is matched in
        // full: a shorter match also fits the deletion question and would press Keep notebook on it.
        await page.addLocatorHandler(page.locator('dialog.popup.wide_dialogue_popup:has-text("Quick Image Gen found legacy")'), async dialog => {
            await dialog.locator('.popup-button-cancel').click();
        });
        await run(page, viewport);
    } finally {
        await context.close();
    }
}

/** Opens the phone disclosure that holds the notebook chips and tools, and waits until it is open. */
export async function openNotebookOptions(page) {
    const control = page.locator('#neconyan-notes button[aria-controls="notes-mobile-notebook-options"]');
    await expect(control).toBeVisible();
    if (await control.getAttribute('aria-expanded') !== 'true') await control.click();
    await expect(page.locator('#notes-mobile-notebook-options')).toBeVisible();
}

/**
 * Quick Image Gen finishes booting after the workspace is usable and may then ask, once, whether to import legacy
 * browser settings (a fresh data root whose settings saves are mocked never outgrows it). Opening that question
 * closes any popup that is up, so wait for that boot and answer Cancel before the test touches anything.
 */
export async function settleQuickImageGen(page) {
    await expect.poll(() => page.evaluate(() => typeof window.SillyTavern?.getContext?.().extensionSettings?.['quick-image-gen']?._syncCacheId === 'string'), { timeout: 60000 }).toBe(true);
    const question = page.locator('dialog.popup.wide_dialogue_popup:has-text("Quick Image Gen found legacy")');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    if (await question.count() > 0) {
        await question.locator('.popup-button-cancel').click();
        await expect(question).toBeHidden();
    }
}

/** A notebook with its notes, opened in the workspace. */
export async function notebookWith(page, viewport, phone, notes) {
    await openNotes(page, viewport);
    if (phone) await applyIOSOnlyCss(page);
    await settleQuickImageGen(page);
    const name = `Harbour ${randomUUID().slice(0, 8)}`;
    const book = await notesApi(page, '/create', { name, operationId: `browser:${randomUUID()}` });
    expect(book.status).toBe('success');
    const notebookId = book.notebook.id;
    const titles = [];
    for (const [index, text] of notes.entries()) {
        const title = `Note ${index + 1} ${randomUUID().slice(0, 6)}`;
        const created = await notesApi(page, '/notes/create', { title, text, notebookId, operationId: `browser:${randomUUID()}` });
        expect(created.status).toBe('success');
        titles.push(title);
    }
    await page.evaluate(async id => (await import('/scripts/notebooks/notes-app.js')).notesApp().loadNotebooks(id), notebookId);
    const root = page.locator('#neconyan-notes');
    if (phone) await openNotebookOptions(page);
    await expect(root.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true');
    // The notebook chips and tools live in a disclosure on phones, opened once the list has settled.
    if (phone) await openNotebookOptions(page);
    return { name, notebookId, root, titles, tool: label => root.getByRole('button', { name: label, exact: true }) };
}

export async function press(control, phone) {
    if (phone) await control.tap(); else await control.click();
}

export async function openQuestion(page, phone, tool) {
    await press(tool('Delete notebook'), phone);
    const popup = page.locator('dialog.popup[open]');
    await expect(popup).toBeVisible();
    return { popup, confirm: popup.locator('.popup-button-ok'), keep: popup.locator('.popup-button-cancel') };
}

export function draftsFor(page, notebookId) {
    return page.evaluate(id => {
        const keys = [];
        for (let index = 0; index < localStorage.length; index += 1) {
            const key = localStorage.key(index);
            if (key?.includes(`:${id}:`)) keys.push(key);
        }
        return keys;
    }, notebookId);
}

/** A button's painted fill, its label contrast as the WCAG ratio, its height and the page accent. */
export function paint(page, selector) {
    return page.evaluate(target => {
        const normalise = color => {
            const canvas = document.createElement('canvas');
            canvas.width = 1; canvas.height = 1;
            const context = canvas.getContext('2d', { willReadFrequently: true });
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => {
                const channel = value / 255;
                return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
            });
        };
        const luminance = channels => 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
        const button = document.querySelector(target);
        const style = getComputedStyle(button);
        const label = luminance(normalise(style.color));
        const fill = luminance(normalise(style.backgroundColor));
        return {
            fill: style.backgroundColor,
            ratio: (Math.max(label, fill) + 0.05) / (Math.min(label, fill) + 0.05),
            height: button.getBoundingClientRect().height,
            accent: getComputedStyle(document.body).getPropertyValue('--SmartThemeQuoteColor').trim(),
        };
    }, selector);
}

export async function setAccent(page, rgba) {
    await page.evaluate(rgba => document.getElementById('sb-accent-primary-picker').dispatchEvent(new CustomEvent('change', { detail: { rgba } })), rgba);
    await settleCssTransitions(page);
}

/** Calico theme names by surface tone, as `data-sb-surface-tone` on the root element reports them. */
export const tones = { dark: { theme: 'Neconyan Calico Dark', tone: 'dark' }, light: { theme: 'Neconyan Calico', tone: 'light' } };

/** Switches the Calico surface tone and waits until the root element reports it. */
export async function setTone(page, calico) {
    // The theme select lives in the closed settings drawer, so the choice is forced; the page saves are acknowledged elsewhere.
    await page.locator('#themes').selectOption(calico.theme, { force: true });
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.sbSurfaceTone)).toBe(calico.tone);
    await settleCssTransitions(page);
}

/** The confirm button's label contrast at rest, hovered and focused. */
export async function warningStates(page) {
    const selector = 'dialog.popup[open] .popup-button-ok';
    const rest = await paint(page, selector);
    await page.hover(selector);
    await settleCssTransitions(page);
    const hovered = await paint(page, selector);
    await page.mouse.move(1, 1);
    await page.focus(selector);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await settleCssTransitions(page);
    const focused = await paint(page, selector);
    return { rest, hovered, focused };
}
