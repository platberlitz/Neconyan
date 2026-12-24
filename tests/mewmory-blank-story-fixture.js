import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { setConfigFilePath } from '../src/util.js';
import { createMewmoryProvider } from './mewmory-provider.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { defaultConfig, saveConfig } = await import('../src/mewmory/models.js');
const { initialiseRoleplayAccount } = await import('../src/roleplay-store.js');
const { router: storyRouter } = await import('../src/endpoints/story-studio.js');
const { router: memoryRouter } = await import('../src/endpoints/mewmory.js');
const { waitForProcessing } = await import('../src/mewmory/worker.js');

/** The passages the fixture provider writes memories about. */
export const PASSAGES = {
    eyes: 'Mara has silver eyes and ink-stained fingers. She speaks in clipped, formal sentences.',
    gift: 'Mara accepts the gift. "I do not need your pity." She places it carefully in her bag.',
    receipt: 'Mara reads the date on the receipt. "Then perhaps I judged you too quickly."',
};
export const passage = (mes, extra = {}) => ({ name: 'Narrator', is_user: false, is_system: false, send_date: mes, mewmory_id: crypto.randomUUID(), mes, extra: {}, ...extra });

export function emptyAccount(t, handle = 'owner') {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mewmory-blank-'));
    const root = path.join(base, handle);
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'), groups: path.join(root, 'groups'),
        worlds: path.join(root, 'worlds'), characters: path.join(root, 'characters'), files: path.join(root, 'user', 'files'), backups: path.join(root, 'backups') };
    for (const folder of Object.values(directories)) fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(root, 'settings.json'), '{}');
    initialiseRoleplayAccount({ owner: handle, directories });
    return directories;
}

/** A provider, and the two real routers a blank story talks to. */
export async function blankStoryServer(t, directories, { handle = 'owner', configure = () => {} } = {}) {
    const provider = await createMewmoryProvider();
    t.after(() => new Promise(resolve => { provider.server.closeAllConnections(); provider.server.close(resolve); }));
    const config = defaultConfig();
    config.autoUpdate = false;
    config.writerTokenizer = 'cl100k_base';
    Object.assign(config.roles.extractor, { enabled: true, endpoint: provider.url, model: 'extractor' });
    configure(config, provider);
    saveConfig(directories, config);

    const app = express();
    app.use(express.json({ limit: '9mb' }));
    app.use((request, _response, next) => { request.user = { profile: { handle }, directories }; next(); });
    app.use('/api/story-studio', storyRouter);
    app.use('/api/mewmory', memoryRouter);
    const server = await new Promise(resolve => { const value = app.listen(0, '127.0.0.1', () => resolve(value)); });
    t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    const post = async (route, body = {}) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api${route}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Neconyan-Account': handle }, body: JSON.stringify(body),
        });
        return { status: response.status, body: await response.json().catch(() => null) };
    };
    const must = async (route, body) => {
        const answer = await post(route, body);
        if (answer.status !== 200) throw new Error(`${route} answered ${answer.status}: ${JSON.stringify(answer.body)}`);
        return answer.body;
    };
    const stories = {
        locator: id => ({ chat: id, avatar: '', group: false, standalone: true }),
        create: async title => (await must('/story-studio/manuscripts/create', { title })).story,
        /** Saves the story as the page does: the whole text, on top of the revision it last saw. */
        write: async (id, passages, metadata = {}, extra = {}) => {
            const { story } = await must('/story-studio/manuscripts/get', { id });
            const header = structuredClone(story.chat[0]);
            header.manuscript.revision = crypto.randomUUID();
            Object.assign(header.chat_metadata, metadata);
            return (await must('/story-studio/manuscripts/save', { id, revision: story.revision, chat: [header, ...passages], ...extra })).story;
        },
        inspect: id => must('/mewmory/inspect', { locator: stories.locator(id) }),
        enable: async id => must('/mewmory/enabled', { locator: stories.locator(id), enabled: true, revision: (await stories.inspect(id)).revision }),
        /** Update now, waited for. With `checkpoint` the passages also count as read for good, as automatic recording marks them. */
        record: async (id, body = {}) => {
            await must('/mewmory/process', { locator: stories.locator(id), revision: (await stories.inspect(id)).revision, ...body });
            await waitForProcessing(directories, stories.locator(id));
            return stories.inspect(id);
        },
        prepare: (id, passages, body = {}) => post('/mewmory/prepare', { locator: stories.locator(id), generationType: 'normal', contextLimit: 32000,
            history: passages.flatMap(({ mes, is_system }, index) => is_system ? [] : [{ index, text: mes }]), ...body }),
    };
    return { provider, post, must, stories };
}

export const storyFolder = (directories, id) => path.join(directories.root, 'story-studio', 'manuscripts', id);
/** Every file below a folder with its bytes, for before and after comparisons. */
export function fileBytes(folder) {
    if (!fs.existsSync(folder)) return {};
    return Object.fromEntries(fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
        .map(entry => path.join(entry.parentPath, entry.name)).sort()
        .map(file => [path.relative(folder, file), crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));
}
