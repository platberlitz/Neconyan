/* global globalThis, document */
import fs from 'node:fs';
import { beforeAll, describe, expect, jest, test } from '@jest/globals';
import { installMiniDom, settle, waitFor } from './boxes-and-kitties-mini-dom.js';

const mode = '../public/scripts/boxes-and-kitties/';
const cssDir = new URL('../public/css/', import.meta.url);
const sheets = fs.readdirSync(cssDir)
    .filter(name => /^neconyan-boxes-and-kitties(?:-[a-z]+)?\.css$/.test(name))
    .map(name => fs.readFileSync(new URL(name, cssDir), 'utf8'))
    .join('\n');

let page;
let renderAudioControls;
let openAudioPanel;
let createDownloadAll;
let renderArtPacks;
let mountOptionalPrompt;

beforeAll(async () => {
    page = installMiniDom();
    ({ renderAudioControls, openAudioPanel } = await import(`${mode}components/audio-panel.js`));
    ({ createDownloadAll } = await import(`${mode}components/download-all.js`));
    ({ renderArtPacks } = await import(`${mode}views/art-packs.js`));
    ({ mountOptionalPrompt } = await import(`${mode}components/optional-prompt.js`));
});

function fakeAudio(overrides = {}) {
    let settings = { musicEnabled: true, sfxEnabled: true, muted: false, fewerSounds: false, master: 80, music: 45, sfx: 70, voice: 100, optionalAssetsPromptDismissed: '' };
    const listeners = new Set();
    const snapshot = () => ({
        settings: { ...settings },
        unlocked: true,
        mood: 'battle',
        moodTitle: 'Battle',
        playing: true,
        trackCount: 3,
        track: {
            id: 'music-essentials-battle-axes-v1',
            title: 'Death and Axes',
            chapter: 'audio-music-essentials',
            credit: { author: 'Kevin MacLeod', licence: 'CC-BY-4.0', licenceTitle: 'CC BY 4.0', sourceUrl: 'https://incompetech.com/' },
        },
    });
    const audio = {
        update: jest.fn(patch => {
            settings = { ...settings, ...patch };
            for (const fn of listeners) fn(snapshot());
        }),
        settings: () => ({ ...settings }),
        bindMute: jest.fn(button => {
            button.setAttribute('aria-pressed', settings.muted ? 'true' : 'false');
        }),
        subscribe: fn => {
            listeners.add(fn);
            fn(snapshot());
            return () => listeners.delete(fn);
        },
        test: jest.fn(async () => true),
        ...overrides,
    };
    return audio;
}

const CATALOGUE = Object.freeze({
    catalogueVersion: 'art-1.1.0+audio-1.0.0',
    totals: { packs: 4, bytes: 30 * 1024 * 1024, installedPacks: 1, installedBytes: 4 * 1024 * 1024, remainingPacks: 3, remainingBytes: 26 * 1024 * 1024, unavailablePacks: 0 },
    groups: [],
    packs: [
        { id: 'audio-sfx-extended', type: 'audio', title: 'Sound effects: extended', bytes: 587634, assetCount: 57, available: true, installed: true, installedBytes: 587634 },
        { id: 'audio-music-fantasy', type: 'audio', title: 'Music: fantasy', bytes: 12 * 1024 * 1024, assetCount: 12, available: true, installed: false },
        { id: 'audio-music-horror', type: 'audio', title: 'Music: horror', bytes: 0, assetCount: 12, available: false, installed: false },
    ],
    disk: { freeBytes: 12 * 1024 ** 3, neededBytes: 39 * 1024 * 1024, enough: true },
    job: null,
});

const CREDITS = Object.freeze({
    version: '1.0.0',
    licences: [
        { id: 'CC0-1.0', title: 'CC0 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/', attribution: false, count: 2 },
        { id: 'CC-BY-4.0', title: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/', attribution: true, count: 1 },
    ],
    tracks: [
        { id: 'music-core-hall-v1', kind: 'music', title: 'The Old Tower Inn', chapter: 'core', chapterTitle: 'Bundled sounds', author: 'RandomMind', licence: 'CC0-1.0', licenceTitle: 'CC0 1.0', source: 'OpenGameArt', sourceUrl: 'https://opengameart.org/' },
        { id: 'sfx-core-ui-tap-v1', kind: 'sfx', title: 'Soft tap', chapter: 'core', chapterTitle: 'Bundled sounds', author: 'Kenney', licence: 'CC0-1.0', licenceTitle: 'CC0 1.0', source: 'Kenney', sourceUrl: 'https://kenney.nl/' },
        { id: 'music-essentials-battle-axes-v1', kind: 'music', title: 'Death and Axes', chapter: 'audio-music-essentials', chapterTitle: 'Music: essentials', author: 'Kevin MacLeod', licence: 'CC-BY-4.0', licenceTitle: 'CC BY 4.0', attributionRequired: true, source: 'incompetech', sourceUrl: 'https://incompetech.com/' },
    ],
});

const ART = Object.freeze({
    version: '1.1.0',
    packs: [
        { id: 'gm', title: 'Game Master expressions', bytes: 2 * 1024 * 1024, assetCount: 20, installed: false },
        { id: 'genre-wuxia', title: 'Wuxia', bytes: 3 * 1024 * 1024, assetCount: 30, installed: false },
    ],
});

function fakeApi(routes = {}) {
    const calls = [];
    const api = {
        calls,
        call: jest.fn(async (method, path, body) => {
            calls.push(`${method} ${path}`);
            const handler = routes[`${method} ${path}`];
            if (typeof handler === 'function') return handler(body);
            if (handler !== undefined) return structuredClone(handler);
            if (method === 'GET' && path === '/assets/optional') return structuredClone(CATALOGUE);
            if (method === 'GET' && path === '/audio/credits') return structuredClone(CREDITS);
            return {};
        }),
        artPacks: jest.fn(async () => structuredClone(ART)),
        downloadArtPack: jest.fn(async () => ({ ok: true })),
        deleteArtPack: jest.fn(async () => ({ ok: true })),
    };
    return api;
}

function drawnClasses(root) {
    const found = new Set();
    const walk = node => {
        for (const name of String(node.getAttribute?.('class') || '').split(/\s+/)) {
            if (name.startsWith('bk-') && !name.startsWith('bk-button-')) found.add(name);
        }
        for (const child of node.childNodes || []) walk(child);
    };
    walk(root);
    return found;
}

/* Behaviour hooks that tests and scripts find; the Packs page drew them before sound arrived. */
const BEHAVIOUR_HOOKS = new Set(['bk-heading', 'bk-art-summary', 'bk-art-recommend-host', 'bk-art-download', 'bk-art-remove']);

function unstyled(root) {
    return [...drawnClasses(root)]
        .filter(name => !BEHAVIOUR_HOOKS.has(name))
        .filter(name => !new RegExp(`\\.${name}(?![a-z0-9-])`).test(sheets));
}

function textOf(root, selector) {
    return root.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() || '';
}

describe('Boxes & Kitties sound controls', () => {
    test('draw sliders, switches, Now playing credit and Packs link, all styled', async () => {
        const host = document.createElement('div');
        page.mount(host);
        const audio = fakeAudio();
        const openPacks = jest.fn();
        const controls = renderAudioControls({ audio, host, openPacks });
        const element = controls.element;

        expect(element.querySelectorAll('.bk-sound-range')).toHaveLength(3);
        expect(element.querySelectorAll('.bk-sound-check')).toHaveLength(3);
        expect(element.querySelector('[data-bk-sound-level="music"]').value).toBe('45');
        expect(element.querySelector('[data-bk-sound-toggle="musicEnabled"]').checked).toBe(true);
        expect(element.dataset.bkSoundState).toBe('on');
        expect(textOf(element, '.bk-sound-track')).toBe('Death and Axes');
        expect(textOf(element, '.bk-sound-mood')).toBe('Mood: Battle');
        expect(textOf(element, '.bk-sound-credit')).toBe('By Kevin MacLeod · CC BY 4.0 · Source');
        expect(element.querySelector('.bk-sound-credit').dataset.bkSoundCredit).toBe('CC-BY-4.0');
        expect(audio.bindMute).toHaveBeenCalledWith(element.querySelector('.bk-sound-mute'));

        const range = element.querySelector('[data-bk-sound-level="sfx"]');
        range.value = '35';
        range.dispatchEvent(new Event('input'));
        expect(audio.update).toHaveBeenLastCalledWith({ sfx: 35 }, { save: false });
        range.dispatchEvent(new Event('change'));
        expect(audio.update).toHaveBeenLastCalledWith({ sfx: 35 });

        const fewer = element.querySelector('[data-bk-sound-toggle="fewerSounds"]');
        fewer.checked = true;
        fewer.dispatchEvent(new Event('change'));
        expect(audio.update).toHaveBeenLastCalledWith({ fewerSounds: true });

        element.querySelector('.bk-sound-test').click();
        await settle();
        expect(audio.test).toHaveBeenCalledWith('success');

        element.querySelector('.bk-sound-packs').click();
        expect(openPacks).toHaveBeenCalled();
        expect(unstyled(element)).toEqual([]);
        controls.destroy();
    });

    test('explains a locked or muted test sound', async () => {
        const host = document.createElement('div');
        page.mount(host);
        const audio = fakeAudio({ test: jest.fn(async () => false) });
        const { element } = renderAudioControls({ audio, host });
        element.querySelector('.bk-sound-test').click();
        await settle();
        expect(textOf(element, '.bk-sound-hint')).toBe('Sound is muted or not ready yet. Tap anywhere on the page, then try again.');
        expect(element.querySelector('.bk-sound-packs')).toBeNull();
    });

    test('opens one Sound sheet that closes back to its trigger', () => {
        const host = document.createElement('div');
        const trigger = document.createElement('button');
        host.append(trigger);
        page.mount(host);
        const openPacks = jest.fn();
        const sheet = openAudioPanel({ audio: fakeAudio(), trigger, host, openPacks });
        expect(sheet.dialog.getAttribute('aria-labelledby')).toBe('bk-sound-title');
        expect(textOf(sheet.dialog, '#bk-sound-title')).toBe('Sound');
        expect(sheet.dialog.querySelector('.bk-sound-controls.bk-sound-compact')).not.toBeNull();
        expect(openAudioPanel({ audio: fakeAudio(), trigger, host })).toBeNull();
        expect(unstyled(sheet.dialog)).toEqual([]);

        sheet.dialog.querySelector('.bk-sound-packs').click();
        expect(openPacks).toHaveBeenCalled();
        expect(host.querySelector('dialog.bk-sound-sheet')).toBeNull();
        expect(document.activeElement).toBe(trigger);
    });
});

describe('Boxes & Kitties Download all', () => {
    test('confirms with the size and free space, then starts the job', async () => {
        const running = { id: 'job-1', state: 'running', packsTotal: 2, packsDone: 0, bytesTotal: 26 * 1024 * 1024, bytesDone: 1024 * 1024, current: { id: 'audio-music-fantasy', title: 'Music: fantasy', bytes: 12 * 1024 * 1024, bytesDone: 1024 * 1024, phase: 'downloading' }, items: [{ id: 'audio-music-fantasy', title: 'Music: fantasy', state: 'active' }, { id: 'genre-wuxia', title: 'Wuxia', state: 'waiting' }] };
        const api = fakeApi({ 'POST /assets/download-all': { job: running }, 'GET /assets/download-all': { job: running } });
        const panel = createDownloadAll({ api });
        page.mount(panel.element);
        await waitFor(() => panel.catalogue());

        expect(textOf(panel.element, '.bk-dl-summary')).toBe('3 packs not installed · 26.0 MB to download');
        panel.element.querySelector('.bk-dl-start').click();
        expect(textOf(panel.element, '.bk-dl-note')).toBe('This downloads 3 packs (26.0 MB) from GitHub and stores them in the shared Neconyan cache on this server. Packs you already have are skipped.');
        expect(textOf(panel.element, '.bk-dl-disk')).toBe('Free space: 12.0 GB. Needed: about 39.0 MB.');
        expect(unstyled(panel.element)).toEqual([]);

        panel.element.querySelector('.bk-dl-go').click();
        await waitFor(() => panel.element.dataset.bkDownloadAll === 'running');
        expect(api.calls).toContain('POST /assets/download-all');
        expect(textOf(panel.element, '.bk-dl-count')).toBe('0 of 2 packs · 1.0 of 26.0 MB');
        expect(textOf(panel.element, '.bk-dl-current')).toBe('Downloading Music: fantasy · 1.0 of 12.0 MB');
        expect(panel.element.querySelector('.bk-dl-progress').getAttribute('aria-label')).toBe('Download progress');
        expect(textOf(panel.element, '[data-bk-dl-item="audio-music-fantasy"] .bk-dl-item-state')).toBe('Downloading 8%');
        expect(unstyled(panel.element)).toEqual([]);
        panel.destroy();
    });

    test('blocks the start when the server is short of space', async () => {
        const api = fakeApi({ 'GET /assets/optional': { ...CATALOGUE, disk: { freeBytes: 10 * 1024 * 1024, neededBytes: 39 * 1024 * 1024, enough: false } } });
        const panel = createDownloadAll({ api });
        page.mount(panel.element);
        await waitFor(() => panel.catalogue());
        panel.confirm();
        expect(textOf(panel.element, '.bk-dl-disk')).toBe('Not enough free space. Free space: 10.0 MB. Needed: about 39.0 MB.');
        expect(panel.element.querySelector('.bk-dl-disk').dataset.bkDlDisk).toBe('low');
        expect(panel.element.querySelector('.bk-dl-go').disabled).toBe(true);
        panel.destroy();
    });

    test('pauses, resumes, cancels and retries failed packs', async () => {
        const base = { id: 'job-2', packsTotal: 3, bytesTotal: 3 * 1024 * 1024, current: null };
        const paused = { ...base, state: 'paused', packsDone: 1, bytesDone: 1024 * 1024, items: [{ id: 'a', title: 'Music: fantasy', state: 'installed' }, { id: 'b', title: 'Music: horror', state: 'waiting' }, { id: 'c', title: 'Wuxia', state: 'waiting' }] };
        const failed = { ...base, state: 'failed', packsDone: 3, bytesDone: 3 * 1024 * 1024, items: [{ id: 'a', title: 'Music: fantasy', state: 'installed' }, { id: 'b', title: 'Music: horror', state: 'failed', error: { reason: 'checksum' } }, { id: 'c', title: 'Wuxia', state: 'failed', error: { reason: 'network' } }] };
        const api = fakeApi({
            'GET /assets/optional': { ...CATALOGUE, job: { ...paused } },
            'POST /assets/download-all/resume': { job: { ...paused, state: 'running' } },
            'POST /assets/download-all/pause': { job: paused },
            'POST /assets/download-all/retry-failed': { job: { ...failed, state: 'running', items: failed.items.map(item => (item.state === 'failed' ? { ...item, state: 'waiting', error: undefined } : item)) } },
            'POST /assets/download-all/cancel': { job: { ...paused, state: 'cancelled' } },
        });
        const panel = createDownloadAll({ api });
        page.mount(panel.element);
        await waitFor(() => panel.element.dataset.bkDownloadAll === 'paused');
        expect(textOf(panel.element, '.bk-dl-current')).toBe('Paused. Resume to carry on where it stopped.');
        expect(textOf(panel.element, '.bk-dl-live')).toBe('Download paused.');

        panel.element.querySelector('.bk-dl-resume').click();
        await waitFor(() => panel.element.querySelector('.bk-dl-pause'));
        expect(api.calls).toContain('POST /assets/download-all/resume');
        panel.element.querySelector('.bk-dl-pause').click();
        await waitFor(() => panel.element.querySelector('.bk-dl-resume'));
        expect(api.calls).toContain('POST /assets/download-all/pause');

        panel.element.querySelector('.bk-dl-cancel').click();
        await waitFor(() => api.calls.includes('POST /assets/download-all/cancel'));
        await settle();
        panel.destroy();

        const finished = createDownloadAll({ api: fakeApi({ 'GET /assets/optional': { ...CATALOGUE, job: failed }, 'POST /assets/download-all/retry-failed': { job: { ...failed, state: 'running' } } }) });
        page.mount(finished.element);
        await waitFor(() => finished.element.dataset.bkDownloadAll === 'failed');
        expect(textOf(finished.element, '.bk-dl-result')).toBe('1 of 3 packs installed. 2 failed.');
        expect(textOf(finished.element, '[data-bk-dl-item="b"] .bk-dl-item-state')).toBe('The file did not match its checksum');
        expect(textOf(finished.element, '[data-bk-dl-item="c"] .bk-dl-item-state')).toBe('Could not reach GitHub');
        expect(textOf(finished.element, '.bk-dl-retry')).toBe('Retry failed (2)');
        expect(unstyled(finished.element)).toEqual([]);
        finished.element.querySelector('.bk-dl-retry').click();
        await waitFor(() => finished.element.dataset.bkDownloadAll === 'running');
        finished.destroy();
    });
});

describe('Boxes & Kitties Packs page', () => {
    test('lists art and audio packs with Download all and every credit', async () => {
        const api = fakeApi();
        const view = renderArtPacks({ initial: structuredClone(ART), api, highlightChapter: 'credits', actions: { back() {}, loadStyles: jest.fn() } });
        page.mount(view);
        await waitFor(() => view.querySelector('.bk-credit'));

        expect(textOf(view, '#bk-art-packs-title')).toBe('Packs');
        expect(view.querySelector('.bk-dl')).not.toBeNull();
        expect(view.querySelector('[data-bk-art-chapter="genre-wuxia"]')).not.toBeNull();
        expect(view.querySelector('[data-bk-audio-group="music"] [data-bk-audio-chapter="audio-music-fantasy"]')).not.toBeNull();
        expect(view.querySelector('[data-bk-audio-group="sfx"] [data-bk-audio-chapter="audio-sfx-extended"] .bk-audio-remove')).not.toBeNull();
        const unpublished = view.querySelector('[data-bk-audio-chapter="audio-music-horror"]');
        expect(unpublished.dataset.bkAvailable).toBe('false');
        expect(unpublished.querySelector('.bk-audio-download').disabled).toBe(true);
        expect(textOf(unpublished, '.bk-art-card-meta')).toBe('12 tracks · Not published yet');

        expect(textOf(view, '#bk-credits-title')).toBe('Credits and licences');
        expect([...view.querySelectorAll('.bk-credits-licence')].map(item => item.dataset.bkLicence)).toEqual(['CC0-1.0', 'CC-BY-4.0']);
        expect(view.querySelectorAll('.bk-credit')).toHaveLength(3);
        const ccBy = view.querySelector('[data-bk-credit="music-essentials-battle-axes-v1"]');
        expect(ccBy.dataset.bkLicence).toBe('CC-BY-4.0');
        expect(textOf(ccBy, '.bk-credit-meta')).toBe('By Kevin MacLeod · CC BY 4.0');
        expect(ccBy.querySelector('.bk-credit-source').getAttribute('href')).toBe('https://incompetech.com/');
        expect(view.querySelector('.bk-credits-group').open).toBe(true);
        expect(unstyled(view)).toEqual([]);

        view.querySelector('[data-bk-audio-download="audio-music-fantasy"]').click();
        await waitFor(() => api.calls.includes('POST /audio/packs/audio-music-fantasy/download'));
        await waitFor(() => /Music: fantasy is installed\./.test(textOf(view, '.bk-art-status')));
    });
});

describe('Boxes & Kitties Hall prompt', () => {
    function hallState(api) {
        const root = document.createElement('div');
        const hall = document.createElement('section');
        hall.className = 'bk-hall';
        const head = document.createElement('header');
        head.className = 'bk-hall-head';
        const newGame = document.createElement('button');
        newGame.className = 'bk-new-game';
        head.append(newGame);
        hall.append(head);
        root.append(hall);
        page.mount(root);
        return { root, api };
    }

    test('offers the optional packs once and remembers Not now', async () => {
        const state = hallState(fakeApi());
        const audio = fakeAudio();
        const packs = jest.fn();
        const prompt = await mountOptionalPrompt({ state, audio, loadStyles: async () => {}, nav: { packs } });
        expect(prompt.dataset.bkOptionalPrompt).toBe('art-1.1.0+audio-1.0.0');
        expect(prompt.previousSibling.className).toBe('bk-hall-head');
        expect(textOf(prompt, '.bk-optional-text')).toBe('Optional pictures, sprites and music are available (26.0 MB).');
        expect(unstyled(prompt)).toEqual([]);

        prompt.querySelector('.bk-optional-go').click();
        expect(packs).toHaveBeenCalledWith('');
        prompt.querySelector('.bk-optional-later').click();
        expect(audio.update).toHaveBeenCalledWith({ optionalAssetsPromptDismissed: 'art-1.1.0+audio-1.0.0' });
        expect(state.root.querySelector('.bk-optional-prompt')).toBeNull();

        expect(await mountOptionalPrompt({ state, audio, loadStyles: async () => {}, nav: { packs } })).toBeNull();
    });

    test('stays away when everything is installed or a download is running', async () => {
        const done = hallState(fakeApi({ 'GET /assets/optional': { ...CATALOGUE, totals: { ...CATALOGUE.totals, remainingPacks: 0 } } }));
        expect(await mountOptionalPrompt({ state: done, audio: fakeAudio(), nav: { packs() {} } })).toBeNull();
        const busy = hallState(fakeApi({ 'GET /assets/optional': { ...CATALOGUE, job: { state: 'running' } } }));
        expect(await mountOptionalPrompt({ state: busy, audio: fakeAudio(), nav: { packs() {} } })).toBeNull();
        expect(globalThis.document.querySelector('.bk-optional-prompt')).toBeNull();
    });
});
