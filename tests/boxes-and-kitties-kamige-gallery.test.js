/* global globalThis */
// The build cards of Kamige Maker, and what a campaign build and a sealed file ask on theirs.
import { afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import { installMiniDom, settle } from './boxes-and-kitties-mini-dom.js';

const ID = 'abcdefghijklmnopqrst';
const OTHER = 'bcdefghijklmnopqrstu';
const COPY = 'cdefghijklmnopqrstuv';

let dom;
let gallery;

beforeAll(async () => {
    dom = installMiniDom();
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    gallery = await import('../public/scripts/boxes-and-kitties/views/scenario-gallery.js');
});

afterEach(() => dom.document.body.replaceChildren());

const ENTRY = {
    id: ID, title: 'Salt and Rye', pitch: 'A bakery with a locked cellar.', genre: null, length: null, progress: { done: 13, total: 13, label: 'Ready to play' },
    sealed: false, origin: 'mine', updatedAt: '2026-12-21T09:00:00.000Z', plays: 0, playable: true, readOnly: false,
};
const DRAWN = { ...ENTRY, sealed: true, origin: 'surprise' };

async function mount({ kamige = true, builds = [ENTRY], tab = 'mine', onPlay = async () => {} } = {}) {
    const calls = [];
    const opened = [];
    let listed = builds;
    const api = {
        scenarios: async () => ({ bundled: [], mine: [] }),
        async call(method, path, body) {
            calls.push([method, path, body]);
            if (method === 'GET' && path.startsWith('/builds')) return { builds: listed, limits: { builds: 40 } };
            if (path.endsWith('/copy')) return { build: { id: COPY, title: 'Salt and Rye (copy)' } };
            if (path.endsWith('/keep')) listed = listed.map(entry => ({ ...entry, loose: undefined }));
            if (method === 'POST' && path === '/builds') return { build: { id: COPY, title: '' } };
            return {};
        },
        castSelection: async () => ({ items: [] }),
        scenarioExportUrl: id => id,
    };
    const view = gallery.createScenarioGallery({
        scenarios: await api.scenarios(), api, kamige, onPlay,
        onPick() {}, onEdit() {}, onBuild: async target => { opened.push(target); },
        srp: { slot: globalThis.document.createElement('div'), settings: () => null, context: () => ({}) },
    });
    const root = view.element;
    dom.mount(root);
    await settle();
    root.querySelector(`[data-bk-scn-tab='${tab}']`).click();
    await settle();
    // The Surprise Me form is fetched when its tab opens.
    if (tab === 'surprise') for (let i = 0; i < 20 && !root.querySelector('.bk-srp-draw'); i++) await settle();
    const card = id => root.querySelectorAll('.bk-scn-card').filter(node => node.dataset.buildId === id).at(-1);
    return {
        view, root, opened, card,
        posts: () => calls.filter(([method]) => method !== 'GET'),
        actions: id => card(id).querySelectorAll('.bk-scn-action').map(node => node.textContent),
        status: () => root.querySelector('.bk-scn-status').textContent,
        async press(node) {
            node.click();
            await settle();
        },
    };
}

describe('exporting a sealed build', () => {
    test.each([[true, 2], [false, 1]])('says first that the file can be read (kamige: %s)', async (kamige, lines) => {
        const { root, card, press, actions } = await mount({ kamige, builds: [{ ...ENTRY, sealed: true }] });
        const before = actions(ID);
        expect(root.querySelector(`[data-bk-build-export='${ID}']`)).toBeNull();
        await press(root.querySelector(`[data-bk-build-export-ask='${ID}']`));
        const asked = card(ID).querySelector('.bk-scn-album');
        expect(asked.querySelector('strong').textContent).toBe('Export the sealed story?');
        const said = asked.querySelectorAll('p').map(node => node.textContent);
        expect(said).toHaveLength(lines);
        expect(said[0]).toBe('The file is not sealed. Anybody who opens it in a text editor can read the whole story, with its secrets and endings.');
        expect(said[1] ?? '').toBe(kamige ? 'It also holds the names of any characters you invited, so whoever imports it knows whom to invite.' : '');
        expect(asked.querySelector(`[data-bk-build-export='${ID}']`).getAttribute('href')).toBe(`/api/boxes-and-kitties/builds/${ID}/export`);
        await press(asked.querySelectorAll('button').find(node => node.textContent === 'Cancel'));
        expect(actions(ID)).toEqual(before);
    });

    test('asks nothing when the build is open', async () => {
        const { root } = await mount();
        expect(root.querySelector(`[data-bk-build-export-ask='${ID}']`)).toBeNull();
        expect(root.querySelector(`[data-bk-build-export='${ID}']`)).not.toBeNull();
    });
});

describe('making a kamige from a campaign build', () => {
    test('asks for the copy and says where it is', async () => {
        const { root, press, posts, status, opened } = await mount({ kamige: false });
        await press(root.querySelector(`[data-bk-build-kamige='${ID}']`));
        expect(posts()).toEqual([['POST', `/builds/${ID}/copy`, { as: 'kamige' }]]);
        expect(status()).toBe('Salt and Rye (copy) is in Kamige Maker, under Mine. This campaign build is unchanged.');
        expect(opened).toEqual([]);
    });

    test('is not offered on a kamige', async () => {
        const { root } = await mount();
        expect(root.querySelector('[data-bk-build-kamige]')).toBeNull();
    });
});

describe('Surprise Me for kamige', () => {
    test('draws a short one that is written as you play, and has the Maker write it', async () => {
        const { root, press, posts, opened } = await mount({ tab: 'surprise', builds: [] });
        // The small test page gives untouched fields no value; a browser takes the first choice and an empty text.
        root.querySelector('#bk-srk-wish').value = '';
        for (const id of ['focus', 'length', 'script']) {
            const field = root.querySelector(`#bk-srk-${id}`);
            field.value = field.querySelector('option').getAttribute('value');
        }
        await press(root.querySelector('.bk-srp-draw'));
        expect(posts()).toEqual([['POST', '/builds', { kind: 'kamige', origin: 'surprise', sealed: true, brief: { text: '', kamige: { focus: undefined, script: 'live' } }, setup: { length: 'short' } }]]);
        expect(opened).toEqual([{ id: COPY, finish: true }]);
    });

    test('says before it starts that writing takes a while and the page may be left', async () => {
        const { root } = await mount({ tab: 'surprise', builds: [] });
        expect(root.querySelectorAll('p').map(node => node.textContent)).toContain('Writing can take several minutes. You can leave this page and come back.');
    });

    test('keeps the one just drawn apart from the kept ones, until it is kept', async () => {
        const { root, press, posts, status } = await mount({ tab: 'surprise', builds: [{ ...DRAWN, loose: true }, { ...DRAWN, id: OTHER, title: 'Kept Before' }] });
        const groups = () => root.querySelectorAll('.bk-field-label').map(node => node.textContent).filter(text => /surprises?$/.test(text));
        expect(groups()).toEqual(['Your surprise', 'Kept surprises']);
        await press(root.querySelector(`[data-bk-build-keep='${ID}']`));
        expect(posts()).toEqual([['POST', `/builds/${ID}/keep`, {}]]);
        expect(groups()).toEqual(['Kept surprises']);
        expect(status()).toBe('Kept. Find it under Kept surprises and in Mine.');
    });

    test('asks before it opens a copy to build on', async () => {
        const { root, press, posts, opened } = await mount({ tab: 'surprise', builds: [DRAWN] });
        await press(root.querySelector(`[data-bk-build-open='${ID}']`));
        expect(posts()).toEqual([]);
        await press(root.querySelector(`[data-bk-build-unseal='${ID}']`));
        expect(posts()).toEqual([['POST', `/builds/${ID}/copy`, { open: true }]]);
        expect(opened).toEqual([{ id: COPY }]);
    });

    test('offers the open copy on every sealed kamige, but not on an open one or a surprise not kept yet', async () => {
        const offered = async build => (await mount({ builds: [build] })).root.querySelector(`[data-bk-build-open='${ID}']`) !== null;
        expect(await offered({ ...DRAWN, origin: 'mine' })).toBe(true);
        expect(await offered({ ...DRAWN, origin: 'mine', sealed: false })).toBe(false);
        expect(await offered({ ...DRAWN, loose: true })).toBe(false);
    });

    test('says that the secrets of a campaign show too, unless the kamige was drawn as a surprise', async () => {
        const asked = async origin => {
            const { root, press } = await mount({ builds: [{ ...DRAWN, origin }] });
            await press(root.querySelector(`[data-bk-build-open='${ID}']`));
            return root.querySelector('.bk-scn-album').textContent;
        };
        for (const origin of ['mine', 'import']) expect(await asked(origin)).toContain('If it came from a campaign, that campaign\'s secrets show too.');
        const surprise = await asked('surprise');
        expect(surprise).toContain('The copy shows every scene, answer, route and ending.');
        expect(surprise).not.toContain('campaign');
    });
});

describe('playing a kamige that is not finished', () => {
    test('opens its Maker, which asks before it writes the rest', async () => {
        const problems = [{ part: 'finale', text: 'The finale: nothing is written here yet.' }];
        const refused = Object.assign(new Error('no'), { body: { problems, unfinished: true } });
        const { root, press, opened, posts } = await mount({ onPlay: async () => { throw refused; } });
        await press(root.querySelector(`[data-bk-build-play='${ID}']`));
        expect(opened).toEqual([{ id: ID, refused }]);
        expect(posts()).toEqual([]);
    });
});

describe('active build selection and empty refresh', () => {
    test('a delayed refresh keeps an intentionally empty selection empty', async () => {
        const { root, view } = await mount();
        await view.refresh('', true);
        expect(view.current()).toBeNull();
        expect(root.querySelectorAll('.bk-scn-pick[aria-checked="true"]')).toHaveLength(0);
    });

    test('showing the active build moves the gallery to Mine without selecting a bundled story', async () => {
        const { root, view } = await mount();
        view.showActiveBuild(ID);
        expect(root.querySelector('[data-bk-scn-tab="mine"]').getAttribute('aria-selected')).toBe('true');
        expect(root.querySelectorAll(`.bk-scn-card[data-build-id="${ID}"]`).length).toBeGreaterThan(0);
        expect(root.querySelectorAll('.bk-scn-pick[aria-checked="true"]')).toHaveLength(0);
    });
});
