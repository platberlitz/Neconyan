/* global document, localStorage */
import { expect } from '@playwright/test';
import { test, MODEL } from './neconyan-conversation-durable-fixture.js';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';

const screenshot = name => fileURLToPath(new URL(`../screenshots/${name}.png`, import.meta.url));

for (const phone of [false, true]) {
    test(`Creator resumes after other pages and retries failed requests on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(180000);
        const account = await app.account({ phone, activeConnection: true });
        const page = await account.open({ workspace: false });
        await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
        await page.locator('#sb_character_tab_creator').click();
        const creator = page.locator('#sb_character_creator_panel');
        await creator.getByRole('button', { name: 'Create a character', exact: true }).click();
        await creator.getByRole('button', { name: 'Dossier', exact: true }).click();
        const dossier = creator.getByLabel('Character dossier', { exact: true });
        await dossier.fill('A shipwright who repairs old boats.');
        for (const route of ['model', 'settings']) {
            if (phone) await page.getByRole('button', { name: /Open (navigation|menu)/ }).click();
            await page.locator(`#neconyan-workspace-rail [data-neconyan-route="${route}"]`).click();
            const panel = page.locator(route === 'model' ? '#left-nav-panel' : '#user-settings-block');
            await expect(panel).toBeVisible();
            await panel.locator('.sb-shell-close').click();
            await expect(dossier).toBeVisible();
            await expect(dossier).toHaveValue('A shipwright who repairs old boats.');
        }
        await page.screenshot({ path: screenshot(`creator-navigation-${phone ? 'phone' : 'desktop'}`) });
        app.provider.mode.hold = MODEL;
        const convert = creator.getByRole('button', { name: 'Convert dossier to card', exact: true });
        await convert.click();
        await expect.poll(() => app.provider.calls.length).toBeGreaterThan(0);
        await creator.getByRole('button', { name: 'Writing instructions', exact: true }).click();
        await creator.getByRole('button', { name: 'Dossier', exact: true }).click();
        await creator.getByRole('button', { name: 'Cancel active request', exact: true }).click();
        await expect(creator).not.toHaveAttribute('aria-busy', 'true');
        await page.request.post(`${app.provider.url.replace(/\/v1$/, '')}/fixture/release`, { data: {} });
        app.provider.mode.reply = null;
        app.provider.mode.fail = true;
        await convert.click();
        await expect(creator.locator('.creator-conversion-status')).toContainText('Catelier could not get a reply', { timeout: 30000 });
        await expect(creator).not.toHaveAttribute('aria-busy', 'true');
        app.provider.mode.fail = false;
        await creator.getByRole('button', { name: 'Writing instructions', exact: true }).click();
        await creator.getByLabel('Connection profile', { exact: true }).selectOption('durable');
        await creator.getByRole('button', { name: 'Dossier', exact: true }).click();
        const generate = '**/api/backends/chat-completions/generate';
        await page.route(generate, route => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: '<none>' }) }));
        await convert.click();
        await expect(creator.locator('.creator-conversion-status')).toContainText('HTTP 401');
        await expect(creator.locator('.creator-conversion-status')).toContainText('Check the API key');
        await expect(creator.locator('.creator-conversion-status')).not.toContainText('<none>');
        await expect(creator).not.toHaveAttribute('aria-busy', 'true');
        await page.unroute(generate);
        await page.screenshot({ path: screenshot(`creator-error-${phone ? 'phone' : 'desktop'}`) });
        const banner = creator.locator('.creator-status');
        await expect(banner).toContainText('HTTP 401');
        await banner.getByRole('button', { name: 'Dismiss', exact: true }).click();
        await expect(banner).toBeHidden();
        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: JSON.stringify({ fields: { description: 'A shipwright who repairs old boats.' }, questions: [], coverage: [] }) } }] };
        await convert.click();
        await expect(creator.getByRole('button', { name: 'Accept all fields', exact: true })).toBeVisible({ timeout: 30000 });
        await page.screenshot({ path: screenshot(`creator-retry-${phone ? 'phone' : 'desktop'}`) });
    });

    test(`Creator downloads a damaged local recovery copy exactly as stored and can still discard it on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(120000);
        const account = await app.account({ phone });
        const key = 'neconyan.creator.recovery:default-user';
        const damaged = '{"draft": {"schema": 1, "id": "broken_draft", "card": {"data": {"name": "Mira\u00a0Vale 🐾", "description": "cut off';
        const page = await account.open({ workspace: false });
        await page.evaluate(([key, damaged]) => localStorage.setItem(key, damaged), [key, damaged]);
        await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
        await page.locator('#sb_character_tab_creator').click();
        const creator = page.locator('#sb_character_creator_panel');
        await expect(creator.locator('.creator-status')).toContainText('damaged and cannot be opened');
        await page.screenshot({ path: screenshot(`creator-damaged-recovery-${phone ? 'phone' : 'desktop'}`) });
        const downloaded = page.waitForEvent('download');
        await creator.getByRole('button', { name: 'Download it first', exact: true }).click();
        const download = await downloaded;
        expect(download.suggestedFilename()).toMatch(/^catelier-damaged-recovery-broken-draft-\d{4}-\d{2}-\d{2}\.json$/);
        expect((await fs.readFile(await download.path())).equals(Buffer.from(damaged, 'utf8'))).toBe(true);
        // Downloading keeps the copy; only Discard removes it.
        expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(damaged);
        await creator.getByRole('button', { name: 'Discard damaged local recovery', exact: true }).click();
        await expect(creator.getByRole('button', { name: 'Download it first', exact: true })).toHaveCount(0);
        await expect(creator.getByRole('button', { name: 'Create a character', exact: true })).toBeVisible();
        // The damaged-copy notice goes with the copy.
        await expect(creator.locator('.creator-status')).toBeHidden();
        expect(await page.evaluate(key => localStorage.getItem(key), key)).toBeNull();
    });

    test(`Creator downloads a damaged previous local recovery copy exactly as stored and can still clear it on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(120000);
        const account = await app.account({ phone });
        const key = 'neconyan.creator.recovery:default-user';
        const damaged = '{"draft": {"schema": 1, "id": "old_draft", "card": {"data": {"name": "Mira\u00a0Vale 🐾", "description": "cut off';
        const page = await account.open({ workspace: false });
        // A draft saved to the account, a local-only draft as the current copy and a damaged previous copy.
        const current = await page.evaluate(async ([key, damaged]) => {
            const { CreatorSession } = await import('/scripts/creator/session.js');
            const { createCreatorDraft } = await import('/scripts/creator/model.js');
            const session = new CreatorSession();
            await session.create();
            await session.save();
            const draft = createCreatorDraft({ id: 'local_only_draft' });
            draft.card.data.name = 'Local Mira';
            const current = JSON.stringify({ draft, revision: null, pending: null });
            localStorage.setItem(key, current);
            localStorage.setItem(`${key}:previous`, damaged);
            return current;
        }, [key, damaged]);
        const stored = () => page.evaluate(key => [localStorage.getItem(key), localStorage.getItem(`${key}:previous`)], key);
        await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
        await page.locator('#sb_character_tab_creator').click();
        const creator = page.locator('#sb_character_creator_panel');
        const clear = creator.getByRole('button', { name: 'Clear previous local recovery', exact: true });
        const download = creator.getByRole('button', { name: 'Download it first', exact: true });
        await expect(download).toBeVisible();
        await expect(creator.getByRole('button', { name: 'Recover previous local version', exact: true })).toHaveCount(0);
        // The damaged previous copy is explained in the same notice a damaged current copy uses.
        const status = creator.locator('.creator-status');
        const notice = 'The previous local recovery copy on this device is damaged and cannot be opened. Download it first to keep a copy as a file, then clear it to remove it. Drafts saved to your account are not affected.';
        await expect(status).toHaveCount(1);
        await expect(status.locator('span')).toHaveText(notice);
        await expect(status).toHaveAttribute('data-error', 'true');
        const actions = await creator.locator('.creator-welcome-actions > *').evaluateAll(nodes => nodes.map(node => node.textContent.trim()));
        expect(actions.indexOf('Download it first')).toBe(actions.indexOf('Clear previous local recovery') + 1);
        // As tall as Clear beside it, and a full touch target on phones.
        const [downloadBox, clearBox] = [await download.boundingBox(), await clear.boundingBox()];
        expect(downloadBox.height).toBeCloseTo(clearBox.height, 0);
        expect(downloadBox.height).toBeGreaterThanOrEqual(phone ? 44 : 0);
        await page.screenshot({ path: screenshot(`creator-damaged-previous-recovery-${phone ? 'phone' : 'desktop'}`) });
        const downloaded = page.waitForEvent('download');
        await download.click();
        const file = await downloaded;
        expect(file.suggestedFilename()).toMatch(/^catelier-damaged-previous-recovery-old-draft-\d{4}-\d{2}-\d{2}\.json$/);
        expect((await fs.readFile(await file.path())).equals(Buffer.from(damaged, 'utf8'))).toBe(true);
        // Downloading keeps both copies and the notice; only Clear removes the previous one.
        expect(await stored()).toEqual([current, damaged]);
        await expect(status.locator('span')).toHaveText(notice);
        // Opening another draft while the previous copy is kept asks for it to be cleared first.
        await creator.locator('.creator-draft-open').first().click();
        await expect(status).toContainText('clear the previous local version');
        await clear.click();
        await creator.getByRole('button', { name: 'Confirm clear previous local recovery', exact: true }).click();
        await expect(download).toHaveCount(0);
        await expect(clear).toHaveCount(0);
        await expect(creator.getByRole('button', { name: 'Recover Local Mira', exact: true })).toBeVisible();
        // The notice that asked for the previous copy to be cleared goes with it.
        await expect(status).toBeHidden();
        expect(await stored()).toEqual([current, null]);
    });

    test(`Creator explains two damaged local recovery copies in one notice, names the copy each download saves and updates both as each goes on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(120000);
        const account = await app.account({ phone });
        const key = 'neconyan.creator.recovery:default-user';
        const damaged = '{"draft": {"schema": 1, "id": "old_draft", "card": {"data": {"name": "Mira\u00a0Vale 🐾", "description": "cut off';
        const page = await account.open({ workspace: false });
        await page.evaluate(([key, damaged]) => {
            localStorage.setItem(key, damaged.replace('old_draft', 'broken_draft'));
            localStorage.setItem(`${key}:previous`, damaged);
        }, [key, damaged]);
        const stored = () => page.evaluate(key => [localStorage.getItem(key), localStorage.getItem(`${key}:previous`)], key);
        await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
        await page.locator('#sb_character_tab_creator').click();
        const creator = page.locator('#sb_character_creator_panel');
        const status = creator.locator('.creator-status');
        // One notice covers both copies, so neither explanation replaces the other.
        await expect(status).toHaveCount(1);
        await expect(status.locator('span')).toHaveText('The current and previous local recovery copies on this device are damaged and cannot be opened. Download each first to keep a copy as a file, then discard or clear it to remove it. Drafts saved to your account are not affected.');
        await expect(status).toHaveAttribute('data-error', 'true');
        await expect(creator.getByRole('button', { name: 'Discard damaged local recovery', exact: true })).toBeVisible();
        await expect(creator.getByRole('button', { name: 'Clear previous local recovery', exact: true })).toBeVisible();
        // Two download buttons each say which copy they save, beside the button that removes that copy.
        const downloadCurrent = creator.getByRole('button', { name: 'Download current copy', exact: true });
        const downloadPrevious = creator.getByRole('button', { name: 'Download previous copy', exact: true });
        await expect(downloadCurrent).toBeVisible();
        await expect(downloadPrevious).toBeVisible();
        await expect(creator.getByRole('button', { name: 'Download it first', exact: true })).toHaveCount(0);
        const actions = creator.locator('.creator-welcome-actions');
        const labels = await actions.locator(':scope > *').evaluateAll(nodes => nodes.map(node => node.textContent.trim()));
        expect(labels.indexOf('Download current copy')).toBe(labels.indexOf('Discard damaged local recovery') + 1);
        expect(labels.indexOf('Download previous copy')).toBe(labels.indexOf('Clear previous local recovery') + 1);
        // Each label stays on one line, unclipped and inside the card, at full touch height on phones.
        const fit = await actions.evaluate(root => {
            const area = root.getBoundingClientRect();
            return [...root.children].filter(node => node.textContent.trim().startsWith('Download')).map(node => {
                const box = node.getBoundingClientRect();
                const range = document.createRange();
                range.selectNodeContents(node);
                return { lines: new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size, clipped: node.scrollWidth > node.clientWidth, inside: box.left >= area.left - 0.5 && box.right <= area.right + 0.5, height: box.height };
            });
        });
        expect(fit).toHaveLength(2);
        for (const button of fit) {
            expect(button).toMatchObject({ lines: 1, clipped: false, inside: true });
            expect(button.height).toBeGreaterThanOrEqual(phone ? 44 : 0);
        }
        await downloadPrevious.scrollIntoViewIfNeeded();
        await page.screenshot({ path: screenshot(`creator-damaged-both-recovery-${phone ? 'phone' : 'desktop'}`) });
        const currentDownload = page.waitForEvent('download');
        await downloadCurrent.click();
        const currentFile = await currentDownload;
        expect(currentFile.suggestedFilename()).toMatch(/^catelier-damaged-recovery-broken-draft-\d{4}-\d{2}-\d{2}\.json$/);
        expect((await fs.readFile(await currentFile.path())).equals(Buffer.from(damaged.replace('old_draft', 'broken_draft'), 'utf8'))).toBe(true);
        const previousDownload = page.waitForEvent('download');
        await downloadPrevious.click();
        const previousFile = await previousDownload;
        expect(previousFile.suggestedFilename()).toMatch(/^catelier-damaged-previous-recovery-old-draft-\d{4}-\d{2}-\d{2}\.json$/);
        expect((await fs.readFile(await previousFile.path())).equals(Buffer.from(damaged, 'utf8'))).toBe(true);
        await creator.getByRole('button', { name: 'Discard damaged local recovery', exact: true }).click();
        await expect(creator.getByRole('button', { name: 'Discard damaged local recovery', exact: true })).toHaveCount(0);
        // With the current copy gone, the notice describes only the previous copy and its button goes back to the short label.
        await expect(status.locator('span')).toHaveText(/^The previous local recovery copy on this device is damaged/);
        await expect(downloadCurrent).toHaveCount(0);
        await expect(downloadPrevious).toHaveCount(0);
        await expect(creator.getByRole('button', { name: 'Download it first', exact: true })).toHaveCount(1);
        expect(await stored()).toEqual([null, damaged]);
        await creator.getByRole('button', { name: 'Clear previous local recovery', exact: true }).click();
        await creator.getByRole('button', { name: 'Confirm clear previous local recovery', exact: true }).click();
        await expect(creator.getByRole('button', { name: 'Download it first', exact: true })).toHaveCount(0);
        await expect(status).toBeHidden();
        expect(await stored()).toEqual([null, null]);
    });
}
