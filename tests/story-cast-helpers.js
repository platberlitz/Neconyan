/* global window */
import fs from 'node:fs';
import path from 'node:path';

import { expect } from '@playwright/test';

import { expectStoryOpen, storyFolders } from './story-standalone-helpers.js';

export const CAST_DIALOG = '#sbstory-cast-dialog';
export const castPage = (page) => page.locator('.sbstory-cast-page');
export const castField = (page, id) => page.locator(`#sbstory-cast-field-${id}`);
export const castRow = (page, name) => page.locator('.sbstory-cast-row[data-sbstory-person]', {
    has: page.locator('.sbstory-codex-row-title').getByText(name, { exact: true }),
});

export async function openCodexPart(page, part) {
    const tab = page.locator('#sbstory-tab-codex');
    if (!await tab.isVisible()) await page.locator('#sbstory-inspector-toggle').click();
    await tab.click();
    await page.locator(`.sbstory-codex-part-${part}`).click();
    await expect(page.locator(`.sbstory-codex-part-${part}`)).toHaveAttribute('aria-pressed', 'true');
}

export async function openCast(page) {
    await openCodexPart(page, 'cast');
    await expect(page.locator('.sbstory-cast-line')).toBeVisible();
}

export async function quickAdd(page, line) {
    await page.locator('.sbstory-cast-line').fill(line);
    await page.locator('.sbstory-cast-add').click();
    await expect(page.locator('.sbstory-cast-line')).toHaveValue('');
}

export async function setPresenceOnPage(page, presence) {
    await page.locator(`.sbstory-cast-presence-radio[value="${presence}"]`).check();
}

export async function saveCastPage(page) {
    await page.locator('.sbstory-cast-save').click();
    await expect(castPage(page)).toHaveCount(0);
}

/** Adds one person through the detailed page. */
export async function addInDetail(page, values, presence = 'mentioned') {
    await page.locator('.sbstory-cast-new').click();
    await expect(castPage(page)).toBeVisible();
    for (const [id, text] of Object.entries(values)) await castField(page, id).fill(text);
    if (presence !== 'mentioned') await setPresenceOnPage(page, presence);
    await saveCastPage(page);
    await expect(castRow(page, values.name)).toBeVisible();
}

export async function openCardStory(page) {
    await page.evaluate(async () => {
        const context = window.SillyTavern.getContext();
        await context.selectCharacterById(context.characters.findIndex((character) => character.name === 'Durable Nova'));
        await window.NeconyanModeLifecycle.story.setEnabled(true);
    });
    await expectStoryOpen(page);
}

export const castInPage = (page) => page.evaluate(() => (
    window.SillyTavern.getContext().chatMetadata.story_mode?.cast?.people ?? []
));

const header = (file) => JSON.parse(fs.readFileSync(file, 'utf8').split('\n')[0]);

export const blankStoryHeaders = (app) => storyFolders(app).map((folder) => header(path.join(folder, 'manuscript.jsonl')));

export function cardStoryHeaders(app) {
    const root = path.join(app.dataRoot, 'default-user', 'chats');
    return fs.readdirSync(root, { recursive: true })
        .filter((name) => String(name).endsWith('.jsonl'))
        .map((name) => header(path.join(root, String(name))));
}

export function savedCast(app, kind = 'blank') {
    const headers = kind === 'blank' ? blankStoryHeaders(app) : cardStoryHeaders(app);
    return headers.map((saved) => saved.chat_metadata?.story_mode?.cast?.people ?? []).find((people) => people.length) ?? [];
}

/** Every entry in one saved lorebook, or in all of them. */
export function savedEntries(app, book = '') {
    const root = path.join(app.dataRoot, 'default-user', 'worlds');
    if (!fs.existsSync(root)) return [];
    return fs.readdirSync(root)
        .filter((name) => name.endsWith('.json') && (!book || name === `${book}.json`))
        .flatMap((name) => Object.values(JSON.parse(fs.readFileSync(path.join(root, name), 'utf8')).entries ?? {}));
}

export const traceTitles = (page) => page.locator('.sbstory-codex-trace-title').allTextContents();
