/* global globalThis */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// Dialogue Colors reaches the host only through st-api.js, which imports paths that resolve
// inside a running app. Stubbing that one module lets the real extension code run here.
const stApiStub = `
export const converter = { makeHtml: value => String(value) };
export const power_user = { quote_text_color: '#888888', encode_tags: false, personas: {} };
export const escapeHtml = value => String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
export const escapeRegex = value => String(value).replace(/[/\\-\\\\^$*+?.()|[\\]{}]/g, '\\\\$&');
export const extension_settings = {};
export const getContext = () => globalThis.__dcCardContext ?? { chat: [], chatMetadata: {} };
export const eventSource = { on() {}, emit() {} };
export const event_types = {};
export const setExtensionPrompt = () => {};
export const saveSettings = () => {};
export const saveSettingsDebounced = () => {};
export const saveCharacterDebounced = () => {};
export const getCharacters = () => [];
export const extension_prompt_types = {};
export const extension_prompt_roles = {};
export const generateQuietPrompt = async () => '';
export const registerMacro = () => {};
export const getRequestHeaders = () => ({});
export const saveMetadata = () => {};
export const saveMetadataDebounced = () => {};
export const promptManager = null;
`;

function createStubElement() {
    return {
        id: '',
        innerHTML: '',
        textContent: '',
        style: { cssText: '', display: 'none', setProperty() {}, getPropertyValue: () => '' },
        dataset: {},
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        children: [],
        childNodes: [],
        appendChild() {},
        remove() {},
        setAttribute() {},
        removeAttribute() {},
        addEventListener() {},
        removeEventListener() {},
        contains: () => false,
        closest: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0 }),
    };
}

globalThis.document ??= {
    body: createStubElement(),
    activeElement: null,
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    createElement: createStubElement,
    addEventListener() {},
};
globalThis.getComputedStyle ??= () => ({ backgroundColor: 'rgb(0, 0, 0)' });
globalThis.window ??= { innerWidth: 1024, innerHeight: 768, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
globalThis.requestAnimationFrame ??= () => 0;
// A relative URL is fine in the browser and rejected by Node's fetch, so the settings
// save that follows every list change is answered here.
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
globalThis.toastr = { success() {}, info() {}, error() {}, warning() {} };

const EXTENSION = '../public/scripts/extensions/third-party/sillytavern-character-colors/src';
const stApiUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(stApiStub)}`;
const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier === './st-api.js') return { url: stApiUrl, shortCircuit: true };
        return nextResolve(specifier, context);
    },
});

const { autoAssignFromCard } = await import(`${EXTENSION}/ui.js`);
const state = await import(`${EXTENSION}/state.js`);
const { buildCharacterEntry } = await import(`${EXTENSION}/palettes.js`);
hooks.deregister();

const { setCharacterColors, settings } = state;

const SONGBIRD = { name: 'The Songbird', avatar: 'The Songbird.png' };

function openCard(character) {
    globalThis.__dcCardContext = {
        chat: [],
        chatMetadata: {},
        name1: 'You',
        name2: character?.data?.nickname ?? character?.name ?? '',
        characterId: character ? 0 : undefined,
        characters: character ? [character] : [],
    };
}

function withSettings(overrides, run) {
    const previous = {};
    for (const key of Object.keys(overrides)) previous[key] = settings[key];
    Object.assign(settings, overrides);
    try {
        return run();
    } finally {
        Object.assign(settings, previous);
    }
}

function withTable(entries, run) {
    const table = {};
    for (const [name, options] of Object.entries(entries)) {
        const { key, entry } = buildCharacterEntry(name, { color: '#22aa66', origin: 'import', ...options });
        assert.ok(entry, `the test row ${name} builds`);
        table[key] = entry;
    }
    setCharacterColors(table);
    try {
        return run();
    } finally {
        setCharacterColors({});
    }
}

function rowNames() {
    return Object.values(state.characterColors).map(entry => entry.name);
}

test('Add current card uses the {{char}} name when the card sets one', () => {
    openCard({ ...SONGBIRD, data: { nickname: 'Mira' } });
    withTable({}, () => {
        withSettings({ keepCardCharacter: true }, () => autoAssignFromCard());
        assert.deepEqual(rowNames(), ['Mira']);
        assert.equal(state.characterColors['mira'].keep, true, 'the card\'s character is Kept');
    });
});

test('Add current card falls back to the Display name when the {{char}} name is unset or blank', () => {
    for (const data of [undefined, {}, { nickname: '' }, { nickname: '   ' }, { nickname: 7 }]) {
        openCard({ ...SONGBIRD, data });
        withTable({}, () => {
            autoAssignFromCard();
            assert.deepEqual(rowNames(), ['The Songbird'], `Display name is used for data ${JSON.stringify(data)}`);
        });
    }
});

test('Add current card trims a padded {{char}} name and adds one row when it equals the Display name', () => {
    openCard({ ...SONGBIRD, data: { nickname: '  Mira  ' } });
    withTable({}, () => {
        autoAssignFromCard();
        autoAssignFromCard();
        assert.deepEqual(rowNames(), ['Mira']);
    });
    openCard({ ...SONGBIRD, name: 'Kris', data: { nickname: 'Kris' } });
    withTable({}, () => {
        autoAssignFromCard();
        assert.deepEqual(rowNames(), ['Kris']);
    });
});

test('Add current card adds the {{char}} name beside an existing Display name row and leaves that row alone', () => {
    openCard({ ...SONGBIRD, data: { nickname: 'Mira' } });
    withTable({ 'The Songbird': { keep: true } }, () => {
        const before = JSON.stringify(state.characterColors['the songbird']);
        withSettings({ keepCardCharacter: true }, () => autoAssignFromCard());
        assert.deepEqual(rowNames().sort(), ['Mira', 'The Songbird']);
        assert.equal(JSON.stringify(state.characterColors['the songbird']), before, 'the Display name row is not changed');
        assert.equal(state.characterColors['mira'].keep, true);
    });
});

test('Add current card leaves an existing {{char}} row alone, including one the user un-kept', () => {
    openCard({ ...SONGBIRD, data: { nickname: 'Mira' } });
    withTable({ Mira: { keep: false } }, () => {
        const before = JSON.stringify(state.characterColors['mira']);
        withSettings({ keepCardCharacter: true }, () => autoAssignFromCard());
        assert.deepEqual(rowNames(), ['Mira']);
        assert.equal(JSON.stringify(state.characterColors['mira']), before, 'the un-kept row stays un-kept');
    });
});

test('Add current card treats a row that lists the {{char}} name as an alias as the same character', () => {
    openCard({ ...SONGBIRD, data: { nickname: 'Mira' } });
    withTable({ 'Songbird Mira': { aliases: ['Mira'] } }, () => {
        autoAssignFromCard();
        assert.deepEqual(rowNames(), ['Songbird Mira']);
    });
});

test('Add current card skips an excluded {{char}} name', () => {
    openCard({ ...SONGBIRD, data: { nickname: 'Narrator' } });
    withTable({}, () => {
        withSettings({ skipNarratorCard: true }, () => autoAssignFromCard());
        assert.deepEqual(rowNames(), []);
    });
    openCard({ ...SONGBIRD, data: { nickname: 'Mira' } });
    withTable({}, () => {
        withSettings({ excludedSpeakerNames: ['Mira'] }, () => autoAssignFromCard());
        assert.deepEqual(rowNames(), []);
    });
});

test('Add current card does not force Keep when Keep the card\'s character is off', () => {
    openCard({ ...SONGBIRD, data: { nickname: 'Mira' } });
    withTable({}, () => {
        withSettings({ keepCardCharacter: false }, () => autoAssignFromCard());
        assert.deepEqual(rowNames(), ['Mira']);
        assert.equal(state.characterColors['mira'].keep, false);
    });
    openCard(SONGBIRD);
    withTable({}, () => {
        withSettings({ keepCardCharacter: false }, () => autoAssignFromCard());
        assert.equal(state.characterColors['the songbird'].keep, false, 'a card without a {{char}} name is not kept either');
    });
});

test('Add current card adds the {{char}} name of a card whose Display name is a title', () => {
    openCard({ ...SONGBIRD, name: 'Your Wife Wants To Divorce You', data: { nickname: 'Mira' } });
    withTable({}, () => {
        withSettings({ keepCardCharacter: true }, () => autoAssignFromCard());
        assert.deepEqual(rowNames(), ['Mira']);
        assert.equal(state.characterColors['mira'].keep, true);
    });
});

test('Add current card rejects a {{char}} name with brackets, commas or parentheses', () => {
    const errors = [];
    globalThis.toastr.error = message => errors.push(message);
    try {
        for (const nickname of ['Mi[ra]', 'Mi,ra', 'Mi(ra)']) {
            openCard({ ...SONGBIRD, data: { nickname } });
            withTable({}, () => autoAssignFromCard());
            assert.deepEqual(rowNames(), [], `${nickname} is not added`);
            assert.ok(errors.at(-1)?.includes('cannot contain brackets'), `${nickname} explains why`);
        }
        assert.equal(errors.length, 3);
    } finally {
        globalThis.toastr.error = () => {};
    }
});

test('Add current card adds nothing while a group chat is open', () => {
    openCard(undefined);
    withTable({}, () => {
        autoAssignFromCard();
        assert.deepEqual(rowNames(), []);
    });
});
