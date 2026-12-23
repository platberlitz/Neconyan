/* global document, getComputedStyle, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';

export const FIRST = 'The lamp had been out for three nights when Mara climbed the stairs.';
export const SECOND = 'Nobody had asked her to.';

/** An account whose app never connects to a model. */
export const withoutModel = (saved) => {
    saved.power_user.auto_connect = false;
    saved.oai_settings.chat_completion_source = 'openai';
};

export const consentQuestion = (page) => page.locator('dialog.popup[open]:has(.sbstory-consent)');
export const passages = (page) => page.evaluate(() => window.SillyTavern.getContext().chat.map(message => message.mes));
export const notice = (page, key) => page.locator(`[data-sbstory-notice="${key}"]`);

async function hideToasts(page) {
    await page.addStyleTag({ content: '#toast-container, #nn-update-toast { display: none !important; }' });
}

export async function openPage(account) {
    const page = await account.open({ workspace: false });
    await hideToasts(page);
    return page;
}

export async function reload(page) {
    await page.reload();
    await page.waitForFunction(() => window.durableFixtureAppReady === true);
    await hideToasts(page);
}

export async function openStart(page) {
    await page.waitForFunction(() => window.durableFixtureAppReady === true);
    await expect.poll(() => page.evaluate(() => window.NeconyanShell?.activateMode('story') ?? false), { timeout: 30000 }).toBe(true);
    await expect(page.locator('#sbstory-start-panel')).toBeVisible();
}

export async function expectStoryOpen(page) {
    await expect(page.locator('body')).toHaveClass(/(^|\s)sbstory(\s|$)/);
    await expect(page.locator('#sbstory-start-panel')).toHaveCount(0);
}

export async function startBlank(page, title = '') {
    await page.locator('#sbstory-start-blank').click();
    const popup = page.locator('dialog.popup[open]');
    await expect(popup).toBeVisible();
    if (title) await popup.locator('.popup-input').fill(title);
    await popup.locator('.popup-button-ok').click();
    await expectStoryOpen(page);
}

export async function openStory(page, title) {
    await page.locator('[data-sbstory-blank]', { has: page.getByText(title, { exact: true }) }).click();
    await expectStoryOpen(page);
    await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().standaloneStory?.title)).toBe(title);
}

/** Leaves the open blank story for the list of stories. */
export async function backToStories(page) {
    await page.evaluate(() => window.SillyTavern.getContext().closeCurrentChat());
    await openStart(page);
}

export async function add(page, text) {
    await page.locator('#send_textarea').fill(text);
    await page.locator('#sbstory-add').click();
    await expect(page.locator('#send_textarea')).toHaveValue('');
    await expect(page.locator('#sbstory-save')).toHaveText('Saved');
}

export async function idle(page) {
    await expect.poll(() => page.evaluate(() => document.body.dataset.generating ?? '')).toBe('');
}

/** Everything the account holds that a character, group or Assistant chat would add to. */
export function ownedFiles(app, handle = 'default-user') {
    const root = path.join(app.dataRoot, handle);
    const list = (folder) => fs.existsSync(path.join(root, folder))
        ? fs.readdirSync(path.join(root, folder), { recursive: true }).map(String).sort() : [];
    return { characters: list('characters'), groups: list('groups'), chats: list('chats'), groupChats: list('group chats') };
}

export function storyFolders(app, handle = 'default-user') {
    const root = path.join(app.dataRoot, handle, 'story-studio', 'manuscripts');
    return fs.existsSync(root) ? fs.readdirSync(root).map(id => path.join(root, id)) : [];
}

/** The passages on disk, read without the server. */
export function savedPassages(folder) {
    return fs.readFileSync(path.join(folder, 'manuscript.jsonl'), 'utf8').split('\n').filter(Boolean).slice(1).map(line => JSON.parse(line).mes);
}

/** Walks forward with Tab until the control has focus, and checks the ring a keyboard user follows. */
export async function tabTo(page, control) {
    const focused = () => control.evaluate(node => node === document.activeElement);
    for (let press = 0; press < 40 && !await focused(); press++) await page.keyboard.press('Tab');
    await expect(control).toBeFocused();
    const ring = await control.evaluate((node) => {
        const style = getComputedStyle(node);
        return { visible: node.matches(':focus-visible'), style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
    });
    expect(ring.visible).toBe(true);
    expect(ring.style).not.toBe('none');
    expect(ring.width).toBeGreaterThanOrEqual(1);
}
