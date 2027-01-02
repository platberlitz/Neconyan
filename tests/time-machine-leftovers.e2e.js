import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

const extension = '/scripts/extensions/third-party/Neconyan-Time-Machine';
const moduleName = 'NeconyanCardTimeMachine';
const DAY = 24 * 60 * 60 * 1000;
const WEEK_LATER = { NODE_OPTIONS: `--import ${new URL('./server-clock-shift.js', import.meta.url).href}`, SHIFT_DAYS: '8' };

/** An account with Time Machine switched on, and what the tests need to see of it on disk. */
async function timeMachineAccount(app, phone) {
    const account = await app.account({
        phone,
        configureSettings(saved) {
            saved.extension_settings.disabledExtensions = saved.extension_settings.disabledExtensions
                .filter(name => name !== 'third-party/Neconyan-Time-Machine');
        },
    });
    const home = path.join(app.dataRoot, 'default-user');
    const settingsFile = path.join(home, 'settings.json');
    const readSettings = async () => JSON.parse(await fs.readFile(settingsFile, 'utf8'));
    /** Opens the app and waits until its start-up has asked the server to tidy. */
    const visit = async () => {
        const answer = account.context.waitForEvent('response', {
            predicate: response => response.url().endsWith('/api/operations/time-machine/tidy'), timeout: 120000,
        });
        const [page, response] = await Promise.all([account.open({ workspace: false }), answer]);
        expect(response.status()).toBe(200);
        return { page, result: await response.json() };
    };
    const openTimeMachine = async page => {
        await page.evaluate(async extension => {
            void (await import(extension + '/src/ui.js')).openTimeMachine();
        }, extension);
    };
    const snapshotEverything = async page => {
        await openTimeMachine(page);
        const capture = page.getByRole('button', { name: 'Snapshot everything now', exact: true });
        await capture.click();
        await expect(page.locator('.sbctm-status')).toContainText('Stored', { timeout: 90000 });
        await expect(capture).toBeEnabled();
    };
    return {
        folder: path.join(home, 'user', 'files'), backups: path.join(home, 'backups'), visit, openTimeMachine, snapshotEverything,
        listed: async () => (await readSettings()).extension_settings[moduleName].snapshots,
        async edit(change) {
            const settings = await readSettings();
            change(settings.extension_settings);
            await fs.writeFile(settingsFile, JSON.stringify(settings));
        },
    };
}

for (const phone of [true, false]) {
    test(`leftover snapshot files go and every listed snapshot still opens on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(300000);
        const { folder, listed, visit, openTimeMachine, snapshotEverything } = await timeMachineAccount(app, phone);

        // Real snapshots, made by the app itself.
        const first = await visit();
        await snapshotEverything(first.page);
        await first.page.close();
        const before = (await listed()).map(row => row.name);
        expect(before.some(name => name.startsWith('cardtm_character_'))).toBe(true);
        expect(before.some(name => name.startsWith('cardtm_preset_'))).toBe(true);

        // What an interrupted sweep leaves behind: whole snapshot files that no list mentions.
        await app.stop();
        const leftovers = [];
        for (let index = 0; index < 60; index++) {
            const source = before[index % before.length];
            const name = source.replace(/_\d{13}(?:_[^.]*)?\.json$/, `_${Date.now() - 20 * DAY - index * 1000}_${randomUUID()}.json`);
            expect(name).not.toBe(source);
            await fs.copyFile(path.join(folder, source), path.join(folder, name));
            leftovers.push(name);
        }
        const others = ['cardtm_notes.json', 'my-photo.png'];
        for (const name of others) await fs.writeFile(path.join(folder, name), 'mine');

        // They only just landed on disk, so they could belong to a sweep on another device.
        await app.start();
        const fresh = await visit();
        expect(fresh.result).toEqual({ deleted: 0, refused: 'snapshot-upload-recent' });
        expect(await fs.readdir(folder)).toEqual(expect.arrayContaining([...leftovers, ...before, ...others]));
        await fresh.page.close();

        await app.stop();
        await app.start({ env: WEEK_LATER });
        const { page, result } = await visit();
        expect(result).toEqual({ deleted: leftovers.length, refused: null });
        const files = await fs.readdir(folder);
        expect(files.filter(name => leftovers.includes(name))).toEqual([]);
        const after = (await listed()).map(row => row.name);
        expect(after).toEqual(expect.arrayContaining(before));
        expect(files).toEqual(expect.arrayContaining([...after, ...others]));

        const opened = await page.evaluate(async extension => {
            const store = await import(extension + '/src/store.js');
            const failed = [];
            const rows = [...store.listSnapshots()];
            for (const row of rows) {
                await store.load(row).catch(error => failed.push(`${row.name}: ${error.message}`));
            }
            return { total: rows.length, failed };
        }, extension);
        expect(opened).toEqual({ total: after.length, failed: [] });

        await openTimeMachine(page);
        await page.locator('.sbctm-target', { hasText: 'Durable Nova' }).click();
        await page.getByRole('button', { name: 'Compare', exact: true }).first().click();
        // This button is only drawn once the saved version has been read.
        await expect(page.getByRole('button', { name: 'Restore this version', exact: true })).toBeVisible();
        expect(app.navigationErrors).toEqual([]);
    });
}

test('saved versions survive a snapshot list that is lost and built again', async ({ app }) => {
    test.setTimeout(420000);
    const { folder, backups, edit, listed, visit, snapshotEverything } = await timeMachineAccount(app, true);
    const first = await visit();
    await snapshotEverything(first.page);
    await first.page.close();
    // The start-up sweep only saves presets again, so these files are the only copies of the character.
    const characters = (await listed()).map(row => row.name).filter(name => name.startsWith('cardtm_character_'));
    expect(characters.length).toBeGreaterThan(0);

    for (const [label, lose] of [
        ['damaged', settings => { settings[moduleName].snapshots = 'damaged'; }],
        ['emptied', settings => { settings[moduleName].snapshots = []; }],
        ['missing', settings => { delete settings[moduleName]; }],
    ]) {
        await test.step(label, async () => {
            await app.stop();
            await edit(lose);
            await app.start({ env: WEEK_LATER });
            await (await visit()).page.close();
            // In time every settings backup that still names the old files makes way for a newer one.
            await app.stop();
            const old = (await fs.readdir(backups)).filter(name => name.startsWith('settings_'));
            for (const name of old) await fs.rm(path.join(backups, name));
            await app.start({ env: WEEK_LATER });
            const { page, result } = await visit();
            await page.close();
            expect(result.refused).toBe(null);
            const rows = (await listed()).map(row => row.name);
            expect(rows.length).toBeGreaterThan(0);
            expect(rows.filter(name => characters.includes(name))).toEqual([]);
            expect(await fs.readdir(folder)).toEqual(expect.arrayContaining([...characters, ...rows]));
        });
    }
    expect(app.navigationErrors).toEqual([]);
});
