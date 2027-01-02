/* global globalThis */
// Runs the page's own Time Machine code against a test account on disk, in the order its start-up uses.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { getPresetSettingsByAPI } from '../src/endpoints/presets.js';
import { tidyTimeMachineFiles } from '../src/operations/time-machine-tidy.js';

const SOURCE = '/Neconyan-Time-Machine/src/';
const PROGRESS = 'const PRESETS_PER_COMMIT = 20;';
const PAIRED = [['openai', 'openai_setting_names', 'openai_settings'], ['textgenerationwebui', 'textgenerationwebui_preset_names', 'textgenerationwebui_presets'],
    ['kobold', 'koboldai_setting_names', 'koboldai_settings'], ['novel', 'novelai_setting_names', 'novelai_settings']];
let pages = 0;

// Every page load gets its own copy of the modules, as a browser does.
registerHooks({
    resolve(specifier, context, next) {
        const resolved = next(specifier, context);
        const page = context.parentURL?.match(/\?(page=.*)$/)?.[1];
        return page && resolved.url.includes(SOURCE) && !resolved.url.includes('?') ? { ...resolved, url: `${resolved.url}?${page}` } : resolved;
    },
    load(url, context, next) {
        const loaded = next(url, context);
        if (!url.includes('no-progress') || !url.includes(`${SOURCE}api.js`)) return loaded;
        const source = String(loaded.source);
        if (!source.includes(PROGRESS)) throw new Error('The sweep no longer saves its progress the way this test switches off.');
        return { ...loaded, source: source.replace(PROGRESS, 'const PRESETS_PER_COMMIT = Infinity;') };
    },
});

function readPresets(directories) {
    const read = apiId => {
        const { folder } = getPresetSettingsByAPI(apiId, directories);
        return folder && fs.existsSync(folder) ? fs.readdirSync(folder).filter(name => name.endsWith('.json')).sort()
            .map(name => ({ name: name.slice(0, -5), text: fs.readFileSync(path.join(folder, name), 'utf8') })) : [];
    };
    const answer = {};
    for (const [apiId, names, bodies] of PAIRED) {
        const presets = read(apiId);
        answer[names] = presets.map(preset => preset.name);
        answer[bodies] = presets.map(preset => preset.text);
    }
    for (const apiId of ['instruct', 'context', 'sysprompt', 'reasoning']) answer[apiId] = read(apiId).map(preset => JSON.parse(preset.text));
    return answer;
}

/**
 * Loads the page once: it repairs its list, sweeps the presets and asks the server to tidy.
 * @param {{base: object, settingsPath: string, now: () => number}} account Account on disk and the server's clock
 * @param {{closeAfter?: number, saveProgress?: boolean}} [options] Close the page after this many uploads; false sweeps as
 *   versions did that saved the list only at the end
 * @returns {Promise<object|null>} The server's answer to the tidy request, or null when the page was closed first
 */
export async function loadPage({ base, settingsPath, now }, { closeAfter = Infinity, saveProgress = true } = {}) {
    const load = name => import(`../public/scripts/extensions/third-party${SOURCE}${name}?page=${pages}${saveProgress ? '' : '-no-progress'}`);
    pages++;
    const readSettings = () => JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    const extensionSettings = readSettings().extension_settings;
    const eventSource = new EventEmitter();
    let uploads = 0;
    let close;
    const closed = new Promise(resolve => { close = () => resolve(null); });
    const routes = {
        '/api/settings/get': body => body.sections ? readPresets(base.directories) : { extension_settings: readSettings().extension_settings },
        '/api/files/upload': body => {
            fs.writeFileSync(path.join(base.directories.files, body.name), Buffer.from(body.data, 'base64'));
            return { path: `/user/files/${body.name}` };
        },
        '/api/files/delete': body => { fs.unlinkSync(path.join(base.directories.root, body.path)); return {}; },
        '/api/operations/time-machine/tidy': body => tidyTimeMachineFiles(base, body, { now }),
    };
    const original = { fetch: globalThis.fetch, host: globalThis.SillyTavern };
    globalThis.SillyTavern = { getContext: () => ({
        extensionSettings, eventSource, eventTypes: { SETTINGS_UPDATED: 'settings' }, getRequestHeaders: () => ({}),
        saveSettingsDebounced: () => setImmediate(() => {
            fs.writeFileSync(settingsPath, JSON.stringify({ ...readSettings(), extension_settings: extensionSettings }));
            eventSource.emit('settings');
        }),
    }) };
    globalThis.fetch = async (url, { body }) => {
        if (!routes[url]) throw new Error(`Unexpected request: ${url}`);
        if (url === '/api/files/upload' && uploads++ >= closeAfter) {
            close();
            return new Promise(() => {});
        }
        const answer = await routes[url](JSON.parse(body));
        return { ok: true, status: 200, json: async () => answer };
    };
    try {
        const store = await load('store.js');
        const { capturePresets } = await load('api.js');
        const start = async () => {
            await store.reconcile();
            const swept = await capturePresets();
            if (swept.failed) throw new Error(`${swept.failed} presets were not saved.`);
            return store.tidyLeftoverFiles();
        };
        const answer = await Promise.race([start(), closed]);
        // A browser lets go of a closed page's lock.
        if (uploads > closeAfter) await globalThis.navigator?.locks?.request('neconyan-time-machine', { steal: true }, () => {});
        return answer;
    } finally {
        globalThis.fetch = original.fetch;
        globalThis.SillyTavern = original.host;
    }
}
