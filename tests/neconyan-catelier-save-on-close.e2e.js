/* global document, localStorage, window */
/* eslint-disable playwright/no-standalone-expect -- Shared assertions run through the Chromium and WebKit fixtures. */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

const webkitTest = test.extend({ browserName: 'webkit' });
const CONFLICT = 'This draft changed elsewhere. Export your local draft as a private backup before opening the saved version.';
const SAVES = 'e2e.catelier-saves';

async function deviceCopy(page) {
    return page.evaluate(async () => {
        const raw = localStorage.getItem('neconyan.creator.recovery:default-user');
        if (!raw) return null;
        const { unpackCreatorDraft } = await import('/scripts/creator/draft-pack.js');
        const draft = unpackCreatorDraft(JSON.parse(raw).draft);
        return { id: draft?.id, name: draft?.card?.data?.name, description: draft?.card?.data?.description };
    });
}

async function openCatelier(page) {
    await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
    await page.locator('#sb_character_tab_creator').click();
    return page.locator('#sb_character_creator_panel');
}

async function reopenCatelier(page) {
    await expect(page.locator('body')).toHaveClass(/neconyan-rail-ready/, { timeout: 60000 });
    await page.locator('#sb_character_tab_creator').waitFor({ state: 'attached' });
    const creator = page.locator('#sb_character_creator_panel');
    return await creator.isVisible() ? creator : openCatelier(page);
}

async function setup(app, phone) {
    const account = await app.account({ phone });
    // Every account save a page sends, and whether it asked to outlive the page, kept past a reload or close.
    await account.context.addInitScript(key => {
        const send = window.fetch;
        window.fetch = function (input, init) {
            if (String(typeof input === 'string' ? input : input?.url).includes('/api/creator/save')) {
                localStorage.setItem(key, JSON.stringify([...JSON.parse(localStorage.getItem(key) ?? '[]'), Boolean(init?.keepalive)]));
            }
            return send.apply(this, arguments);
        };
    }, SAVES);
    const dialogs = [];
    account.context.on('page', page => page.on('dialog', dialog => { dialogs.push(dialog.type()); void dialog.dismiss(); }));
    // While a route is set, Playwright holds every request of the page until it is let through,
    // and a closing page is gone before that happens; a real browser sends its keepalive save.
    const open = async () => {
        const opened = await account.open({ workspace: false });
        await opened.unrouteAll({ behavior: 'ignoreErrors' });
        return opened;
    };
    const tap = locator => (phone ? locator.tap() : locator.click());
    const saves = page => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), SAVES);
    const saved = async id => (await account.post('/api/creator/get', { id })).draft?.card?.data;
    return { dialogs, open, tap, saves, saved };
}

async function createDraft(page, tap, saves) {
    const creator = await openCatelier(page);
    await tap(creator.getByRole('button', { name: 'Create a character', exact: true }));
    await expect.poll(async () => (await deviceCopy(page))?.id).toBeTruthy();
    await expect.poll(() => saves(page)).toHaveLength(1);
    return { creator, id: (await deviceCopy(page)).id };
}

for (const [runner, engine] of [[test, 'chromium'], [webkitTest, 'webkit']]) {
    for (const phone of [false, true]) {
        const device = `${engine}, ${phone ? 'phone' : 'desktop'}`;

        runner(`Catelier keeps the last keys when the page is hidden, reloaded or closed (${device})`, async ({ app }) => {
            test.setTimeout(engine === 'webkit' ? 360000 : 180000);
            const { dialogs, open, tap, saves, saved } = await setup(app, phone);
            let page = await open();
            let { creator, id } = await createDraft(page, tap, saves);

            // Typing normally still waits for a pause and saves once.
            let name = creator.getByLabel('Display name', { exact: true });
            await tap(name);
            await name.pressSequentially('Mira', { delay: 40 });
            await expect.poll(async () => (await saved(id))?.name).toBe('Mira');
            // eslint-disable-next-line playwright/no-wait-for-timeout -- Waits out the autosave delay to show no further save follows.
            await page.waitForTimeout(1000);
            // A slow browser can pause long enough mid-word to save twice; that is ordinary autosave.
            const typed = await saves(page);
            expect(typed.slice(0, 2)).toEqual([false, false]);
            expect(typed).not.toContain(true);

            // Switching apps on a phone only hides the page: the keys typed just before are written at once.
            await name.pressSequentially(' Away');
            const hidden = await page.evaluate(async key => {
                Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
                document.dispatchEvent(new Event('visibilitychange'));
                const raw = JSON.parse(localStorage.getItem('neconyan.creator.recovery:default-user'));
                await new Promise(resolve => setTimeout(resolve, 0));
                const sent = JSON.parse(localStorage.getItem(key));
                delete document.visibilityState;
                document.dispatchEvent(new Event('visibilitychange'));
                // The page event that often follows finds nothing left to write.
                window.dispatchEvent(new Event('pagehide'));
                return { device: raw.draft.card.data.name, sent };
            }, SAVES);
            expect(hidden).toEqual({ device: 'Mira Away', sent: [...typed, true] });
            await expect.poll(async () => (await saved(id))?.name).toBe('Mira Away');
            // eslint-disable-next-line playwright/no-wait-for-timeout -- Waits out the autosave delay to show the flushed save was not sent twice.
            await page.waitForTimeout(1000);
            expect(await saves(page)).toEqual([...typed, true]);

            // A reload straight after the last key keeps it on the device and in the account.
            await name.pressSequentially(' Last');
            await page.reload();
            creator = await reopenCatelier(page);
            await expect.poll(async () => (await deviceCopy(page))?.name).toBe('Mira Away Last');
            await expect.poll(async () => (await saved(id))?.name).toBe('Mira Away Last');

            // The page never heard back about that save; recovering its copy and typing on is not a conflict.
            await tap(creator.getByRole('button', { name: 'Recover Mira Away Last', exact: true }));
            name = creator.getByLabel('Display name', { exact: true });
            await expect(name).toHaveValue('Mira Away Last');
            await tap(name);
            await name.press('End');
            await name.pressSequentially(' Again');
            await expect.poll(async () => (await saved(id))?.name).toBe('Mira Away Last Again');
            await expect(creator.getByText(CONFLICT)).toHaveCount(0);

            // Closing the tab straight after the last key keeps it too, without a 'Leave site?' prompt.
            await name.pressSequentially(' Gone');
            await page.close({ runBeforeUnload: true });
            await expect.poll(() => page.isClosed()).toBe(true);
            page = await open();
            await expect.poll(async () => (await deviceCopy(page))?.name).toBe('Mira Away Last Again Gone');
            await expect.poll(async () => (await saved(id))?.name).toBe('Mira Away Last Again Gone');
            expect(dialogs).toEqual([]);
        });

        runner(`a Catelier draft too big to outlive its page keeps the last keys on the device and never half-saves (${device})`, async ({ app }) => {
            test.setTimeout(engine === 'webkit' ? 360000 : 180000);
            const { dialogs, open, tap, saves, saved } = await setup(app, phone);
            let page = await open();
            let { creator, id } = await createDraft(page, tap, saves);
            // About 87 000 characters: under the field's 100 000 limit, well over the keepalive cap.
            const description = Array.from({ length: 1400 }, (_, line) => `Line ${line} of a description far bigger than the keepalive cap.`).join('\n');
            // One input event, as a paste gives; Playwright's fill types a long multi-line text far too slowly.
            await creator.getByLabel('Description', { exact: true }).evaluate((field, text) => {
                field.value = text;
                field.dispatchEvent(new Event('input', { bubbles: true }));
            }, description);
            await expect.poll(async () => (await saved(id))?.description?.length).toBe(description.length);
            const name = creator.getByLabel('Display name', { exact: true });
            await tap(name);
            await name.pressSequentially('Mira', { delay: 40 });
            await expect.poll(async () => (await saved(id))?.name).toBe('Mira');
            // A slow browser can pause long enough mid-word to save twice; that is ordinary autosave.
            const typed = await saves(page);
            expect(typed).not.toContain(true);

            await name.pressSequentially(' Last');
            await page.close({ runBeforeUnload: true });
            await expect.poll(() => page.isClosed()).toBe(true);
            page = await open();
            // The save went out at once but without keepalive, so it may or may not have landed before the page went.
            expect(await saves(page)).toEqual([...typed, false]);
            expect(await deviceCopy(page)).toEqual({ id, name: 'Mira Last', description });
            const account = await saved(id);
            expect(['Mira', 'Mira Last']).toContain(account.name);
            expect(account.description).toBe(description);

            // The device copy is offered as before, and saving it on top of either account copy is not a conflict.
            creator = await reopenCatelier(page);
            await tap(creator.getByRole('button', { name: 'Recover Mira Last', exact: true }));
            const recovered = creator.getByLabel('Display name', { exact: true });
            await expect(recovered).toHaveValue('Mira Last');
            await tap(recovered);
            await recovered.press('End');
            await recovered.pressSequentially(' Again');
            await expect.poll(async () => (await saved(id))?.name).toBe('Mira Last Again');
            expect((await saved(id)).description).toBe(description);
            await expect(creator.getByText(CONFLICT)).toHaveCount(0);
            expect(dialogs).toEqual([]);
        });
    }
}
