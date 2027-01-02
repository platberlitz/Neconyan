/* global globalThis */
// A mistyped ID or label must never reach another saved key: a deleted key cannot be recovered.
// Every case runs a real command line through the slash-command parser, against a stand-in server with fake keys.
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../public/script.js', () => ({
    event_types: {},
    eventSource: { emit: async () => {} },
    getRequestHeaders: () => ({}),
    saveSettings: () => {},
    // The only macro used here is a variable that was never set, which comes out as empty text
    substituteParams: text => text.replaceAll('{{getvar::oldkey}}', ''),
}));
jest.unstable_mockModule('../public/lib.js', () => ({ DOMPurify: {}, moment: () => ({}), sha256: {}, hljs: { registerLanguage: () => {} } }));
jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ t: (strings, ...values) => String.raw({ raw: strings }, ...values) }));
jest.unstable_mockModule('../public/scripts/openai.js', () => ({ chat_completion_sources: {} }));
jest.unstable_mockModule('../public/scripts/popup.js', () => ({ callGenericPopup: () => {}, Popup: {}, POPUP_RESULT: {}, POPUP_TYPE: {} }));
jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandCommonEnumsProvider.js', () => ({ enumIcons: {} }));
jest.unstable_mockModule('../public/scripts/templates.js', () => ({ renderTemplateAsync: async () => '' }));
jest.unstable_mockModule('../public/scripts/textgen-settings.js', () => ({ textgen_types: {} }));
jest.unstable_mockModule('../public/scripts/user.js', () => ({ getCurrentUserHandle: () => 'test-user' }));
jest.unstable_mockModule('../public/scripts/utils.js', () => ({
    copyText: async () => {},
    escapeHtml: text => text,
    isTrueBoolean: value => value === 'true',
    uuidv4: () => 'test-uuid',
}));
jest.unstable_mockModule('../public/scripts/util/AccountStorage.js', () => ({ accountStorage: {} }));

const { SlashCommandParser } = await import('../public/scripts/slash-commands/SlashCommandParser.js');
const { SlashCommand } = await import('../public/scripts/slash-commands/SlashCommand.js');
const { SlashCommandArgument } = await import('../public/scripts/slash-commands/SlashCommandArgument.js');
const { initSecrets, readSecretState } = await import('../public/scripts/secrets.js');

const KEY = 'api_key_openai';
const savedKeys = () => [
    { id: 'id-twin', value: 'FAKE-TWIN', label: 'id-old', active: false },
    { id: 'id-old', value: 'FAKE-OLD', label: 'Old', active: false },
    { id: 'id-blank', value: 'FAKE-BLANK', label: '', active: false },
    { id: 'id-live', value: 'FAKE-LIVE', label: 'Work', active: true },
    { value: 'FAKE-NOID', label: 'NoId', active: false },
    { id: 'id-equals', value: 'FAKE-EQUALS', label: 'work=2', active: false },
];

let vault;
let requests;
let messages;

// Delete and find pick a key the same way as src/endpoints/secrets.js: without an ID they take the active one
async function server(url, { body }) {
    const action = url.split('/').pop();
    if (action === 'read') {
        return { ok: true, json: async () => ({ [KEY]: structuredClone(vault) }) };
    }

    const { id, label } = JSON.parse(body);
    const matches = secret => id ? secret.id === id : secret.active;
    requests.push(`${action} ${id}`);
    const found = vault.find(matches);
    if (action === 'delete' && found) {
        vault.splice(vault.indexOf(found), 1);
    }
    if (action === 'rename' && found) {
        found.label = label;
    }
    return { ok: true, json: async () => ({ value: found?.value }) };
}

async function run(line) {
    const closure = new SlashCommandParser().parse(line, true, {});
    return (await closure.execute()).pipe;
}

beforeAll(async () => {
    const element = { on: () => {}, attr: () => '', trigger: () => {} };
    globalThis.$ = () => element;
    globalThis.document = { getElementById: () => ({}), querySelectorAll: () => [] };
    globalThis.location = { search: '' };
    globalThis.fetch = jest.fn(server);
    globalThis.toastr = {
        error: message => messages.push(`error: ${message}`),
        success: message => messages.push(`success: ${message}`),
    };
    jest.spyOn(console, 'warn').mockImplementation(() => {});

    await initSecrets();
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'echo',
        callback: (_, value) => value,
        helpString: 'Test',
        unnamedArgumentList: [SlashCommandArgument.fromProps({ description: 'Test' })],
    }));
});

afterAll(() => {
    jest.restoreAllMocks();
    for (const name of ['$', 'document', 'location', 'toastr']) delete globalThis[name];
});

beforeEach(async () => {
    vault = savedKeys();
    await readSecretState();
    requests = [];
    messages = [];
});

const notFound = id => `error: No saved key found with ID ${id} for ${KEY}`;

async function outcomeOf(line) {
    const result = await run(line);
    return { result, requests, messages };
}

// Nothing was sent to the server, the command returned empty text, and at most this message was shown
const refused = message => ({ result: '', requests: [], messages: message ? [message] : [] });

describe('an unknown ID or label changes nothing', () => {
    // 'old' and 'Ol' are close to the label 'Old', but only an exact match counts
    const lines = ['Wrok', 'id-gone', 'old', 'Ol'].flatMap(id => [
        [`/secret-delete key=${KEY} ${id}`, id],
        [`/secret-delete key=${KEY} id=${id}`, id],
        [`/secret-read key=${KEY} ${id}`, id],
        [`/secret-read key=${KEY} id=${id}`, id],
        [`/secret-rename key=${KEY} id=${id} New name`, id],
    ]);

    test.each(lines)('%s', async (line, id) => {
        expect(await outcomeOf(line)).toEqual(refused(notFound(id)));
    });

    test.each(lines)('%s, quietly', async line => {
        expect(await outcomeOf(line.replace(KEY, `${KEY} quiet=true`))).toEqual(refused(null));
    });

    test('control: /secret-id already refuses an unknown label', async () => {
        expect(await outcomeOf(`/secret-id key=${KEY} Wrok`)).toEqual(refused(notFound('Wrok')));
    });
});

describe('a correct ID or label reaches that key, not the active one', () => {
    // "id-old" is also the label of another key: the exact ID wins
    test.each(['id-old', 'Old'].flatMap(typed => [
        [`/secret-delete key=${KEY} ${typed}`, 'delete id-old', 'id-old'],
        [`/secret-delete key=${KEY} id=${typed}`, 'delete id-old', 'id-old'],
        [`/secret-read key=${KEY} ${typed}`, 'find id-old', 'FAKE-OLD'],
        [`/secret-read key=${KEY} id=${typed}`, 'find id-old', 'FAKE-OLD'],
        [`/secret-rename key=${KEY} id=${typed} New name`, 'rename id-old', 'id-old'],
    ]))('%s', async (line, request, result) => {
        expect(await run(line)).toBe(result);
        expect(requests).toEqual([request]);
    });
});

describe('no ID at all means the active key', () => {
    test.each([
        [`/secret-delete key=${KEY}`, 'delete id-live', 'id-live'],
        [`/echo hello || /secret-delete key=${KEY}`, 'delete id-live', 'id-live'],
        [`/secret-read key=${KEY}`, 'find id-live', 'FAKE-LIVE'],
        [`/secret-rename key=${KEY} New name`, 'rename id-live', 'id-live'],
        [`/secret-rename key=${KEY} id="" New name`, 'rename id-live', 'id-live'],
    ])('%s', async (line, request, result) => {
        expect(await run(line)).toBe(result);
        expect(requests).toEqual([request]);
    });

    test.each([
        `/secret-delete key=${KEY}`,
        `/secret-read key=${KEY}`,
        `/secret-rename key=${KEY} New name`,
    ])('%s with no active key', async line => {
        vault.find(secret => secret.active).active = false;
        await readSecretState();
        expect(await outcomeOf(line)).toEqual(refused(`error: No active key found for ${KEY}`));
    });
});

describe('a saved key without an ID is not used, because the server would take the active one', () => {
    test.each([
        `/secret-delete key=${KEY} NoId`,
        `/secret-read key=${KEY} NoId`,
        `/secret-rename key=${KEY} id=NoId New name`,
    ])('%s', async line => {
        expect(await outcomeOf(line)).toEqual(refused(notFound('NoId')));
    });
});

describe('/secret-delete refuses an ID that was given but is not a saved key', () => {
    test.each([
        [`/secret-id key=${KEY} quiet=true Wrok | /secret-delete key=${KEY}`, '""'],
        [`/secret-delete key=${KEY} {{getvar::oldkey}}`, '""'],
        [`/secret-delete key=${KEY} id=""`, '""'],
        [`/secret-id key=${KEY} | /secret-delete key=${KEY} id=""`, '""'],
        [`/echo id-old | /secret-delete key=${KEY} id={{getvar::oldkey}}`, '""'],
        [`/echo hello | /secret-delete key=${KEY}`, 'hello'],
        // The parser reads name=value as an argument, not as the ID
        [`/secret-delete key=${KEY} label=Old`, 'label=Old'],
        [`/secret-delete key=${KEY} work=2`, 'work=2'],
        [`/secret-delete key=${KEY} ID=Old`, 'ID=Old'],
        [`/secret-delete key=${KEY} label=Old id-old`, 'label=Old'],
        [`/secret-id key=${KEY} | /secret-delete key=${KEY} label=Old`, 'label=Old'],
    ])('%s', async (line, id) => {
        expect(await outcomeOf(line)).toEqual(refused(notFound(id)));
    });

    test.each([
        `/secret-delete key=${KEY} quiet=true id=""`,
        `/secret-delete key=${KEY} quiet=true {{getvar::oldkey}}`,
        `/secret-delete key=${KEY} quiet=true label=Old`,
    ])('%s shows no message', async line => {
        expect(await outcomeOf(line)).toEqual(refused(null));
    });

    test('a label that holds "=" works in quotes', async () => {
        expect(await run(`/secret-delete key=${KEY} "work=2"`)).toBe('id-equals');
        expect(requests).toEqual(['delete id-equals']);
    });
});

describe('the success message names the key that was changed', () => {
    const deleted = id => `success: Secret with ID: ${id} has been deleted for the key: ${KEY}`;
    const renamed = id => `success: Secret with ID: ${id} has been renamed to "New name" for the key: ${KEY}`;

    test.each([
        [`/secret-delete key=${KEY} Old`, deleted('id-old')],
        [`/secret-delete key=${KEY}`, deleted('id-live')],
        [`/secret-rename key=${KEY} id=Old New name`, renamed('id-old')],
        [`/secret-rename key=${KEY} New name`, renamed('id-live')],
    ])('%s', async (line, message) => {
        await run(line);
        expect(messages).toEqual([message]);
    });
});
