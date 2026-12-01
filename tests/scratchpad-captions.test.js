import { beforeEach, describe, expect, jest, test } from '@jest/globals';

let language = 'en';
const dictionary = new Map();

function englishFrame(strings) {
    return strings.reduce((text, part, index) => text + part + (index < strings.length - 1 ? `\${${index}}` : ''), '');
}

const t = (strings, ...values) => {
    const key = englishFrame(strings);
    const frame = dictionary.get(key) ?? key;
    return frame.replace(/\$\{(\d+)\}/g, (match, index) => values[index] ?? match);
};
const translate = (text, key = null) => {
    if (key && dictionary.has(key)) return dictionary.get(key);
    return dictionary.get(text) ?? text;
};

jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ t, translate, getCurrentLocale: () => language }));

const {
    changeFromTitleInputs,
    changeTitleInputs,
    describeChange,
} = await import('../public/scripts/scratchpad/change-captions.js');
const {
    captionFromEntry,
    describeChangeCaption,
    formatLorebookFieldValueForUi,
    formatLorebookValidationErrorForUi,
    lorebookFieldLabelForUi,
    savedChangeCaption,
} = await import('../public/scripts/scratchpad/change-captions-ui.js');
const { characterFieldPhrase, personaFieldPhrase } = await import('../public/scripts/scratchpad/field-phrases.js');
const { CHARACTER_FIELDS } = await import('../public/scripts/scratchpad/character-fields.js');
const { PERSONA_FIELDS } = await import('../public/scripts/scratchpad/persona-fields.js');
const {
    buildShareFollowUp,
    buildTryRehearsalRequestForUi,
    rehearsalDefaultRequest,
    scratchpadList,
    shareItemLabels,
} = await import('../public/scripts/scratchpad/share-request-ui.js');
const { applyLoreChangeToEntries, buildTryRehearsalRequest } = await import('../public/scripts/scratchpad/rehearsal-preview.js');
const {
    describeLorebookSettingChanges,
    formatLorebookFieldValue,
    LOREBOOK_FIELD_LABELS,
} = await import('../public/scripts/scratchpad/lorebook-fields.js');
const { formatEntry, normaliseChange, parseEntry } = await import('../public/scripts/scratchpad/proposals.js');
const { SHARE_ITEM_KEYS, shareFollowUp } = await import('../public/scripts/scratchpad/share-request.js');
const { loreDraftVocabulary } = await import('../public/scripts/scratchpad/lore-draft-vocabulary.js');
const { normaliseHistoryEntry } = await import('../src/scratchpad/change-history.js');

const CHANGES = [
    { type: 'preset', preset: 'Lantern', api: 'openai', module: 'main', field: 'content', value: 'Text.' },
    { type: 'persona', action: 'create', name: 'Rowan', description: 'A sailor.' },
    { type: 'persona', persona: 'Kris', field: 'description', value: 'Traveller.' },
    { type: 'persona-note', action: 'create', name: 'Voyage', persona: 'Kris', description: 'At sea.' },
    { type: 'persona-note', persona: 'Kris', field: 'name', value: 'At sea' },
    { type: 'creator', name: 'Harbour cat' },
    { type: 'image', action: 'generate', target: 'image', prompt: 'A scene.' },
    { type: 'image', action: 'edit', target: 'image', prompt: 'Blue roof.' },
    { type: 'image', action: 'generate', target: 'avatar', character: 'Nova', prompt: 'Portrait.' },
    { type: 'image', action: 'generate', target: 'persona-avatar', persona: 'Kris', prompt: 'Portrait.' },
    { type: 'image', action: 'generate', target: 'persona-note-avatar', persona: 'Kris', noteId: 'au', prompt: 'Portrait.' },
    { type: 'notebook', action: 'create-note', args: { title: 'Harbour' } },
    { type: 'notebook', action: 'append-note', args: {} },
    { type: 'notebook', action: 'edit-note-section', args: { title: 'Dock' } },
    { type: 'notebook', action: 'edit-note-selection', args: {} },
    { type: 'notebook', action: 'edit-note-properties', args: { title: 'Dock' } },
    { type: 'notebook', action: 'publish-note-lore', args: {} },
    { type: 'lorebook', action: 'add', book: 'Harbour', title: 'Beacon', keys: ['light'], content: 'Text.', constant: false },
    { type: 'lorebook', action: 'add', book: 'Harbour', title: '', keys: [], content: 'Text.', constant: false },
    { type: 'lorebook', action: 'edit', book: 'Harbour', uid: 4, content: 'Text.' },
    { type: 'lorebook', action: 'delete', book: 'Harbour', uid: 4 },
    { type: 'character', action: 'create', character: { name: 'Nova' } },
    { type: 'character', action: 'append', character: 'Nova', field: 'alternate_greetings', value: ['Hello.'] },
    { type: 'character', character: 'Nova', field: 'description', value: 'Text.' },
    { type: 'agent', agent: 'narrator', name: 'Narrator', field: 'prompt', value: 'Text.' },
    { type: 'authors-note', value: 'A note.' },
    { type: 'authors-note', value: '   ' },
    { type: 'regex', script: 'fix', name: 'Fix', field: 'findRegex', value: 'a' },
    { type: 'css-snippet', snippet: 'tint', name: 'Tint', field: 'content', value: 'a{}' },
    { type: 'dialogue-color', character: 'Nova', field: 'color', value: '#c0ffee' },
    { type: 'mewmory', record: 'rec-1', field: 'text', value: 'Text.' },
    { type: 'chat', action: 'edit', message: 3, text: 'Text.' },
    { type: 'chat', action: 'insert', after: 2, speaker: 'user', text: 'Text.' },
    { type: 'chat', action: 'insert', after: -1, speaker: 'user', text: 'Text.' },
    { type: 'chat', action: 'hide', message: 3 },
    { type: 'chat', action: 'unhide', message: 3 },
    { type: 'chat', action: 'delete', message: 3 },
];

function receipt(change, { complete = true, field = '' } = {}) {
    const inputs = complete ? changeTitleInputs(change) : {};
    const target = { kind: change.type, label: 'Where', ...inputs };
    for (const key of ['book', 'uid', 'character', 'preset', 'api', 'module', 'agent', 'script', 'snippet', 'record', 'message', 'after', 'persona', 'note']) {
        const item = change[key];
        if (typeof item === 'string' || (typeof item === 'number' && Number.isFinite(item))) target[key] = item;
    }
    return normaliseHistoryEntry({
        id: 'entry1', type: change.type, action: String(change.action ?? ''), description: describeChange(change), savedAt: '2026-12-01T10:00:00.000Z',
        target,
        field, before: '', after: '',
    });
}

beforeEach(() => {
    language = 'en';
    dictionary.clear();
});

describe('M145 change captions', () => {
    test('every English title branch keeps its existing words', () => {
        for (const change of CHANGES) expect(describeChangeCaption(change)).toBe(describeChange(change));
    });

    test('localised frames keep authored names, technical IDs and moved slots', () => {
        language = 'de-de';
        dictionary.set('Edit preset \'${0}\': ${1}', 'Voreinstellung \'${0}\' bearbeiten: ${1}');
        dictionary.set('Rewrite message #${0}', 'Nachricht Nr. ${0} umschreiben');
        dictionary.set('Create note \'${0}\'', 'Notiz \'${0}\' erstellen');
        dictionary.set('Change ${0}\'s ${1}', '${1} von ${0} geändert');
        dictionary.set('description', 'Beschreibung');
        expect(describeChangeCaption(CHANGES[0])).toBe('Voreinstellung \'Lantern\' bearbeiten: main / content');
        expect(describeChangeCaption(CHANGES[31])).toBe('Nachricht Nr. 3 umschreiben');
        expect(describeChangeCaption({ type: 'notebook', action: 'create-note', args: { title: 'Hafen' } })).toBe('Notiz \'Hafen\' erstellen');
        expect(describeChangeCaption({ type: 'character', character: 'Nova', field: 'description' })).toBe('Beschreibung von Nova geändert');
        expect(describeChangeCaption({ type: 'character', character: 'Narrator', field: 'description' })).toBe('Beschreibung von Narrator geändert');
    });

    test('names that look like slots or markup stay literal', () => {
        const change = { type: 'character', action: 'create', character: { name: 'No$& <b>{{user}}</b>' } };
        expect(describeChangeCaption(change)).toBe('Create character \'No$& <b>{{user}}</b>\'');
        expect(describeChangeCaption({ type: 'chat', action: 'insert', after: 2 })).toBe('Add a message after #2');
    });

    test('every character field label is a translated phrase while the name stays raw', () => {
        language = 'de-de';
        for (const definition of Object.values(CHARACTER_FIELDS)) dictionary.set(definition.label, `X:${definition.label}`);
        for (const field of Object.keys(CHARACTER_FIELDS)) {
            expect(characterFieldPhrase(field)).toBe(`X:${CHARACTER_FIELDS[field].label}`);
        }
        dictionary.set('Change ${0}\'s ${1}', '${1} von ${0} geändert');
        dictionary.set('Narrator', 'Erzähler');
        dictionary.set('description', 'Beschreibung');
        expect(describeChangeCaption({ type: 'character', character: 'Narrator', field: 'description' }))
            .toBe('Beschreibung von Narrator geändert');
    });

    test('every persona field label is a translated phrase and stays capitalised', () => {
        language = 'de-de';
        dictionary.set('name', 'Name-de');
        dictionary.set('description', 'Beschreibung');
        dictionary.set('title', 'Titel');
        dictionary.set('avatar', 'Bild');
        dictionary.set('scoped.scratchpad.persona_field_title', 'Titel');
        dictionary.set('scoped.scratchpad.persona_field_avatar', 'Bild');
        expect(Object.keys(PERSONA_FIELDS).map(personaFieldPhrase)).toEqual(['Name-de', 'Beschreibung', 'Titel', 'Bild']);
        expect(personaFieldPhrase('description')).toBe('Beschreibung');
        dictionary.set('Change ${0}\'s ${1}', '${1} von ${0} geändert');
        dictionary.set('Change ${0}\'s Scenario Note ${1}', '${1} von ${0}s Scenario Note geändert');
        expect(describeChangeCaption({ type: 'persona-note', persona: 'Kris', field: 'description' }))
            .toBe('Beschreibung von Kriss Scenario Note geändert');
    });

    test('English titles are byte-identical to describeChange for every character and persona field', () => {
        for (const field of Object.keys(CHARACTER_FIELDS)) {
            const change = { type: 'character', character: 'Nova', field };
            expect(describeChangeCaption(change)).toBe(describeChange(change));
        }
        for (const field of Object.keys(PERSONA_FIELDS)) {
            const change = { type: 'persona', persona: 'Kris', field };
            expect(describeChangeCaption(change)).toBe(describeChange(change));
        }
    });

    test('a saved receipt round-trips its title through server normalisation and a later language switch', () => {
        language = 'de-de';
        dictionary.set('Edit preset \'${0}\': ${1}', 'Voreinstellung \'${0}\' bearbeiten: ${1}');
        dictionary.set('Rewrite message #${0}', 'Nachricht Nr. ${0} umschreiben');
        for (const change of CHANGES) {
            const entry = receipt(change);
            expect(entry).not.toBeNull();
            expect(captionFromEntry(entry)).toBe(describeChangeCaption(change));
        }
    });

    test('an older record is rebuilt only when its stored data is unambiguous', () => {
        language = 'de-de';
        dictionary.set('Rewrite message #${0}', 'Nachricht Nr. ${0} umschreiben');
        const chat = receipt(CHANGES[31], { complete: false });
        expect(captionFromEntry(chat)).toBe('Nachricht Nr. 3 umschreiben');
        const character = normaliseHistoryEntry({ id: 'old', type: 'character', action: '', description: 'Change Nova\'s description',
            savedAt: '2026-12-01T10:00:00.000Z', target: { kind: 'character', label: 'Nova', character: 'Nova' }, field: 'description' });
        expect(captionFromEntry(character)).toBe('Change Nova\'s description');
        const persona = normaliseHistoryEntry({ id: 'old2', type: 'persona', action: '', description: 'Change Kris\'s persona description',
            savedAt: '2026-12-01T10:00:00.000Z', target: { kind: 'persona', label: 'Kris', persona: 'Kris' }, field: 'Persona description' });
        expect(captionFromEntry(persona)).toBe('Change Kris\'s persona description');
        expect(captionFromEntry({ type: 'chat', target: {} })).toBe('');
        expect(savedChangeCaption({})).toBe('Saved change');
    });

    test('an incomplete new record falls back to its description without inventing a title', () => {
        const entry = { type: 'character', action: 'create', description: 'Create character \'Nova\'', target: { caption: 1, kind: 'character', label: 'Nova' } };
        expect(captionFromEntry(entry)).toBe('Create character \'Nova\'');
        expect(changeFromTitleInputs(entry)).toBeNull();
    });
});

describe('M145 English lists', () => {
    test('three or more items read A, B and C; two stay A and B', () => {
        expect(scratchpadList(['A'])).toBe('A');
        expect(scratchpadList(['A', 'B'])).toBe('A and B');
        expect(scratchpadList(['A', 'B', 'C'])).toBe('A, B and C');
        expect(buildShareFollowUp(['preset', 'lastPrompt'])).toBe('I shared Current preset and Last prompt sent. Please continue.');
        expect(buildShareFollowUp(['preset', 'lastPrompt'], 15)).toBe('I shared Current preset, Last prompt sent and Recent messages to read (15). Please continue.');
        expect(buildShareFollowUp(['preset', 'lastPrompt', 'problems'], 40)).toBe('I shared Current preset, Problem checks, Last prompt sent and Recent messages to read (40). Please continue.');
        expect(buildShareFollowUp([], null)).toBe('');
        expect(rehearsalDefaultRequest()).toBe('Rehearse the next story reply using the shared context.');
        expect(buildTryRehearsalRequestForUi('Change Nova\'s description')).toBe(buildTryRehearsalRequest('Change Nova\'s description'));
        expect(buildTryRehearsalRequestForUi('')).toBe(buildTryRehearsalRequest(''));
    });

    test('the Share & continue sentence matches the pure English builder for every switch and combination', () => {
        for (const key of SHARE_ITEM_KEYS) {
            expect(buildShareFollowUp([key])).toBe(shareFollowUp([key]));
            expect(buildShareFollowUp([key], 15)).toBe(shareFollowUp([key], 15));
            expect(buildShareFollowUp([key], 40)).toBe(shareFollowUp([key], 40));
        }
        expect(buildShareFollowUp([...SHARE_ITEM_KEYS])).toBe(shareFollowUp([...SHARE_ITEM_KEYS]));
        expect(buildShareFollowUp([...SHARE_ITEM_KEYS], 40)).toBe(shareFollowUp([...SHARE_ITEM_KEYS], 40));
        expect(buildShareFollowUp(['preset', 'hidden'])).toBe('I shared Current preset and Hidden messages. Please continue.');
        expect(buildShareFollowUp(['preset', 'hidden', 'lastPrompt'], 40))
            .toBe('I shared Current preset, Last prompt sent, Hidden messages and Recent messages to read (40). Please continue.');
        expect(shareItemLabels(['hidden'])).toBe('Include hidden messages');
    });

    test('other languages use their conjunction and fall back when Intl has no list data', () => {
        language = 'de-de';
        dictionary.set('and', 'und');
        expect(scratchpadList(['A', 'B', 'C'])).toBe('A, B und C');
        language = 'xx-xx';
        expect(scratchpadList(['A', 'B', 'C'])).toBe('A, B und C');
    });
});

describe('M145 activation setting values', () => {
    test('fixed words are translated while authored text stays raw', () => {
        language = 'de-de';
        dictionary.set('None', 'Keine');
        dictionary.set('Yes', 'Ja');
        dictionary.set('Untitled', 'Ohne Titel');
        dictionary.set('Level ${0}', 'Stufe ${0}');
        dictionary.set('At Depth', 'Auf Tiefe');
        expect(formatLorebookFieldValueForUi('title', '')).toBe('Ohne Titel');
        expect(formatLorebookFieldValueForUi('title', 'Untitled')).toBe('Untitled');
        expect(formatLorebookFieldValueForUi('keys', [])).toBe('Keine');
        expect(formatLorebookFieldValueForUi('keys', ['Yes'])).toBe('Yes');
        expect(formatLorebookFieldValueForUi('group', 'None')).toBe('None');
        expect(formatLorebookFieldValueForUi('outletName', 'Yes')).toBe('Yes');
        expect(formatLorebookFieldValueForUi('selective', true)).toBe('Ja');
        expect(formatLorebookFieldValueForUi('delayUntilRecursion', 2)).toBe('Stufe 2');
        expect(formatLorebookFieldValueForUi('position', 4)).toBe('Auf Tiefe');
        expect(lorebookFieldLabelForUi('order')).toBe('Order');
    });

    test('settings rows use the formatter for labels and both values', () => {
        language = 'de-de';
        dictionary.set('None', 'Keine');
        dictionary.set('Order', 'Reihenfolge');
        const rows = describeLorebookSettingChanges({ key: [], group: 'None', order: 100 }, { group: 'None', order: 5 }, {
            formatter: { value: formatLorebookFieldValueForUi, label: (field, label) => dictionary.get(label) ?? label },
        });
        expect(rows).toEqual([
            { field: 'order', label: 'Reihenfolge', before: '100', after: '5' },
        ]);
        expect(LOREBOOK_FIELD_LABELS.order).toBe('Order');
    });

    test('English activation numbers stay plain digits at and above 1000', () => {
        const values = [
            ['scanDepth', 1000, '1000'],
            ['scanDepth', 1234, '1234'],
            ['delayUntilRecursion', 1000, 'Level 1000'],
            ['sticky', 10000, '10000'],
            ['cooldown', 10000, '10000'],
            ['delay', 10000, '10000'],
        ];
        for (const [field, value, expected] of values) {
            expect(formatLorebookFieldValueForUi(field, value)).toBe(expected);
            expect(formatLorebookFieldValueForUi(field, value)).toBe(formatLorebookFieldValue(field, value));
        }
        const rows = describeLorebookSettingChanges({ key: [], scanDepth: 1000 }, { scanDepth: 500 }, {
            formatter: { value: formatLorebookFieldValueForUi, label: (field, label) => label },
        });
        expect(rows).toEqual([{ field: 'scanDepth', label: 'Scan Depth', before: '1000', after: '500' }]);
    });
});

describe('M145 validation captions', () => {
    function refusal(change) {
        try {
            normaliseChange(change);
        } catch (error) {
            return error;
        }
        throw new Error('The change was accepted.');
    }

    test('English range refusals keep plain digit bounds and match the parser message', () => {
        const scan = refusal({ type: 'lorebook', action: 'edit', book: 'Harbour', uid: 0, scanDepth: 1001 });
        expect(scan.caption).toEqual({ kind: 'lorebook-nullable-range', field: 'scanDepth', min: 0, max: 1000, defaultKind: 'default' });
        expect(scan.message).toBe('Lorebook scanDepth must be a whole number from 0 to 1000, or null for the book default.');
        expect(formatLorebookValidationErrorForUi(scan.caption)).toBe(scan.message);

        const sticky = refusal({ type: 'lorebook', action: 'edit', book: 'Harbour', uid: 0, sticky: 10001 });
        expect(sticky.message).toBe('Lorebook sticky must be a whole number from 1 to 10000, or null for off.');
        expect(formatLorebookValidationErrorForUi(sticky.caption)).toBe(sticky.message);
        for (const field of ['cooldown', 'delay']) {
            const error = refusal({ type: 'lorebook', action: 'edit', book: 'Harbour', uid: 0, [field]: 10001 });
            expect(formatLorebookValidationErrorForUi(error.caption))
                .toBe(`Lorebook ${field} must be a whole number from 1 to 10000, or null for off.`);
        }

        const depth = refusal({ type: 'character', character: 'Nova', field: 'extensions.depth_prompt.depth', value: 10000 });
        expect(depth.message).toBe('Use a whole number from 0 to 9999 for character\'s note depth.');
        expect(formatLorebookValidationErrorForUi(depth.caption)).toBe(depth.message);
    });
});

describe('M145 lorebook draft vocabulary lookup', () => {
    test('uses the five scoped words and falls back to English as a whole', () => {
        language = 'de-de';
        dictionary.set('scoped.scratchpad.lore_draft_title', 'Titel:');
        dictionary.set('scoped.scratchpad.lore_draft_keys', 'Schlüssel:');
        dictionary.set('scoped.scratchpad.lore_draft_active', 'Immer aktiv:');
        dictionary.set('scoped.scratchpad.lore_draft_yes', 'ja');
        dictionary.set('scoped.scratchpad.lore_draft_no', 'nein');
        const german = loreDraftVocabulary();
        expect(german).toEqual({ title: 'Titel:', keys: 'Schlüssel:', active: 'Immer aktiv:', yes: 'ja', no: 'nein' });
        const entry = { title: 'Hafen', keys: ['licht'], constant: true, content: 'Text' };
        expect(formatEntry(entry, german)).toContain('Titel: Hafen');
        expect(parseEntry(formatEntry(entry, german), entry, 1, german)).toEqual(entry);
        dictionary.set('scoped.scratchpad.lore_draft_no', 'ja');
        expect(loreDraftVocabulary()).toEqual({ title: 'Title:', keys: 'Keys:', active: 'Always active:', yes: 'yes', no: 'no' });
        expect(formatEntry(entry, loreDraftVocabulary())).toContain('Title: Hafen');
    });

    test('the rehearsal draft keeps stored slash boundaries under a translated vocabulary', () => {
        language = 'de-de';
        dictionary.set('scoped.scratchpad.lore_draft_title', 'Titel:');
        dictionary.set('scoped.scratchpad.lore_draft_keys', 'Schlüssel:');
        dictionary.set('scoped.scratchpad.lore_draft_active', 'Immer aktiv:');
        dictionary.set('scoped.scratchpad.lore_draft_yes', 'ja');
        dictionary.set('scoped.scratchpad.lore_draft_no', 'nein');
        const stored = [{ world: 'Harbour', uid: 0, comment: 'Harbour', key: ['/me', '/gm', 'pier'], content: 'Quiet.', constant: false }];
        const draft = applyLoreChangeToEntries(stored, { type: 'lorebook', book: 'Harbour', action: 'edit', uid: 0, content: 'The docks creak.' }, 'Titel: Harbour\nSchlüssel: /me, /gm, dock\nImmer aktiv: nein\n\nThe docks creak.');
        expect(draft[0]).toMatchObject({ key: ['/me', '/gm', 'dock'], content: 'The docks creak.' });
    });
});
