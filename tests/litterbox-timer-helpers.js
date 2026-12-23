import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { keyToEnv, setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
export const litterbox = await import('../src/litterbox/store.js');
export const { LITTERBOX_KIND_HOOKS } = await import('../src/litterbox/kinds.js');
export const { recoverLitterboxLocked } = await import('../src/litterbox/recovery.js');
export const { sweepLitterbox } = await import('../src/litterbox/sweeper.js');
const { router } = await import('../src/endpoints/litterbox.js');
const { initialiseRoleplayAccount, withRoleplayAccount } = await import('../src/roleplay-store.js');
const { USER_DIRECTORY_TEMPLATE } = await import('../src/constants.js');

export const DAY = 24 * 60 * 60 * 1000;
export const HOUR = 60 * 60 * 1000;
/** A fixed day, so no test depends on when it runs. */
export const START = Date.UTC(2026, 0, 10, 12);

/** One account in a temporary folder, with items put in at any date. */
export async function litterboxAccount(t, { enabled = true, owner = 'litterbox-timer' } = {}) {
    const flag = keyToEnv('litterbox.enabled');
    if (enabled) process.env[flag] = 'true';
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-litterbox-timer-'));
    t.after(() => {
        delete process.env[flag];
        fs.rmSync(temp, { recursive: true, force: true });
    });
    const root = path.join(temp, owner);
    const directories = { ...Object.fromEntries(Object.entries(USER_DIRECTORY_TEMPLATE).map(([key, value]) => [key, path.join(root, value)])), root };
    for (const folder of Object.values(directories)) fs.mkdirSync(folder, { recursive: true });
    initialiseRoleplayAccount({ owner, directories });
    const base = { owner, directories };
    const run = operation => withRoleplayAccount(base, null, operation);

    /** Moves a file made for the test into the Litterbox. `deletedAt` is the date on the item. */
    const add = (name, deletedAt, { kind = 'lorebook', folder = 'worlds', extension = '.json', role = 'record', stories, timeMachine } = {}) => run(lease => {
        const relative = `${folder}/${name}${extension}`;
        const file = path.join(root, relative);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ entries: {}, name }));
        const item = litterbox.createItem(directories, { kind, label: name, origin: { name } });
        litterbox.copyIntoItemSync(item, relative, role);
        litterbox.markStaged(item, { ...(stories ? { mewmory: { stories } } : {}), ...(timeMachine ? { timeMachine } : {}) });
        fs.unlinkSync(file);
        return litterbox.commitItemLocked(lease, item, deletedAt).id;
    });
    const ids = () => litterbox.readAllItems(directories).items.map(item => item.id).sort();
    const state = () => litterbox.readLitterboxState(directories);
    const setTimer = retentionDays => run(lease => litterbox.writeLitterboxSettingsLocked(lease, { retentionDays }));
    /** One hourly round at a chosen time. */
    const sweep = async (now, options = {}) => (await sweepLitterbox({
        owners: async () => [owner], directoriesFor: () => directories, now: () => now,
        recover: (lease, folders) => recoverLitterboxLocked(lease, folders, LITTERBOX_KIND_HOOKS, {}),
        kinds: LITTERBOX_KIND_HOOKS, context: {}, ...options,
    }))[owner];

    const serve = async () => {
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = { directories, profile: { handle: owner } };
            next();
        });
        app.use('/api/litterbox', router);
        const server = await new Promise(resolve => {
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });
        t.after(() => new Promise(resolve => {
            server.close(resolve);
            server.closeAllConnections();
        }));
        return async (url, body = {}) => {
            const response = await fetch(`http://127.0.0.1:${server.address().port}/api/litterbox${url}`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
            });
            if (response.headers.get('content-type')?.includes('zip')) {
                return { status: response.status, name: response.headers.get('content-disposition'), bytes: Buffer.from(await response.arrayBuffer()) };
            }
            return { status: response.status, json: await response.json() };
        };
    };
    return { root, directories, owner, base, run, add, ids, state, setTimer, sweep, serve };
}
