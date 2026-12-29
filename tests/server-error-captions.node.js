import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { DEFAULT_SCAN_SETTINGS } from '../public/scripts/extensions/third-party/Neconyan-WorldInfo-Lab/src/constants.js';
import { validateReplay } from '../public/scripts/extensions/third-party/Neconyan-WorldInfo-Lab/src/test-case-core.js';
import { localizeString } from '../public/scripts/ui-localization.js';
import { fixture, png } from './roleplay-transactions-fixture.js';

const { computeLab } = await import('../src/labs/compute.js');
const { write: writeCard } = await import('../src/character-card-parser.js');
const { roleplayAccountStamp } = await import('../src/roleplay-store.js');
const { captureAssistantToolRequest } = await import('../src/generation/assistant-tool-jobs.js');

// Errors that a person sees but that are raised on the server, in a worker or in code both sides share. Each one has to
// leave there in English, be a caption the collector lists, and be found again as one whole sentence on the page.

const root = fileURLToPath(new URL('..', import.meta.url));
const listing = spawnSync(process.execPath, ['scripts/build-interface-locales.js', '--list'], {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
});
assert.equal(listing.status, 0, listing.stderr);
const keys = new Set(JSON.parse(listing.stdout));

function assertCaption(message, { english, key, translation, translated }) {
    assert.equal(message, english);
    assert.ok(keys.has(key), `not collected: ${key}`);
    assert.equal(localizeString(message, { [key]: translation }), translated);
}

function suiteFile(cases, caseIds = ['a']) {
    return JSON.stringify({
        format: 'neconyan-prompting-lab', version: 1, kind: 'suite',
        suite: { id: 'suite', name: 'Suite', caseIds, baselines: {} },
        cases,
    });
}

async function importError(text) {
    try {
        await computeLab('prompting.import', { text });
    } catch (error) {
        return error;
    }
    throw new Error('The import was accepted.');
}

const importErrors = {
    'a second test case without an identifier': {
        text: suiteFile([{ id: 'a' }, {}], ['a', 'b']),
        english: 'Test case 2 in that file needs an identifier.',
        key: 'Test case ${0} in that file needs an identifier.',
        translation: 'Testfall ${0} in dieser Datei braucht eine Kennung.',
        translated: 'Testfall 2 in dieser Datei braucht eine Kennung.',
    },
    'two test cases with the same identifier': {
        text: suiteFile([{ id: 'a' }, { id: 'a' }]),
        english: 'That file contains two test cases with the identifier "a".',
        key: 'That file contains two test cases with the identifier "${0}".',
        translation: 'Diese Datei enthält zwei Testfälle mit der Kennung „${0}“.',
        translated: 'Diese Datei enthält zwei Testfälle mit der Kennung „a“.',
    },
    'an assertion that is no record': {
        text: suiteFile([{ id: 'a', assertions: ['nothing'] }]),
        english: 'Test case "a" contains an invalid assertion.',
        key: 'Test case "${0}" contains an invalid assertion.',
        translation: 'Testfall „${0}“ enthält eine ungültige Prüfung.',
        translated: 'Testfall „a“ enthält eine ungültige Prüfung.',
    },
};

for (const [name, { text, ...caption }] of Object.entries(importErrors)) {
    test(`importing a suite with ${name} names the fault in one translatable sentence`, async () => {
        const error = await importError(text);
        assert.equal(error.status, 422);
        assertCaption(error.message, caption);
    });
}

function replay(patch = {}) {
    return {
        schemaVersion: 2, sourcePlan: { chat: [], persona: [], character: [], global: [], all: [] }, mode: 'chat', settings: DEFAULT_SCAN_SETTINGS,
        maxContext: 4096, trigger: 'normal', seed: 1, timedEffects: { sticky: [], cooldown: [], delay: [] },
        character: { filename: 'Nova.png', tags: [], tagsAvailable: true }, globalScanData: {}, macroSnapshot: {},
        macroEngine: 'legacy', macroReplaySafe: true, messages: [], injections: [], forcedRefs: [], ...patch,
    };
}

const replayErrors = {
    'an unknown input mode': {
        patch: { mode: 'other' },
        english: 'Saved test input mode is invalid.',
        translation: 'Der Eingabemodus des gespeicherten Tests ist ungültig.',
    },
    'messages that are no list': {
        patch: { messages: 'Hello' },
        english: 'Saved test messages must be a list of text values.',
        translation: 'Die Nachrichten des gespeicherten Tests müssen eine Liste von Texten sein.',
    },
    'a forced entry without a hash': {
        patch: { forcedRefs: [{ id: 'entry' }] },
        english: 'Saved test forced entries must contain entry IDs and hashes.',
        translation: 'Erzwungene Einträge des gespeicherten Tests brauchen Eintrags-IDs und Prüfsummen.',
    },
};

test('a sound saved lorebook test is accepted, so each fault below is the only one', () => {
    assert.equal(validateReplay(replay()).mode, 'chat');
});

for (const [name, { patch, english, translation }] of Object.entries(replayErrors)) {
    test(`a saved lorebook test with ${name} is refused in one translatable sentence`, () => {
        assert.throws(() => validateReplay(replay(patch)), error => {
            assertCaption(error.message, { english, key: english, translation, translated: translation });
            return true;
        });
    });
}

test('an agent of an unknown kind is refused in one translatable sentence', t => {
    const f = fixture(t, false, 'assistant-tools');
    const { directories } = f.scope;
    for (const [name, folder] of [['worlds', 'worlds'], ['inChatAgents', 'agents'], ['openAI_Settings', 'openai-presets']]) {
        directories[name] = path.join(directories.root, folder);
        fs.mkdirSync(directories[name], { recursive: true });
    }
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    const card = {
        name: 'Nova', description: 'Assistant',
        data: { name: 'Nova', description: 'Assistant', extensions: { neconyan_assistant: { id: 'miso-male' } } },
    };
    fs.writeFileSync(path.join(directories.characters, 'Nova.png'), writeCard(png, JSON.stringify(card)));
    fs.writeFileSync(path.join(directories.root, 'settings.json'), JSON.stringify({ extension_settings: { connectionManager: { profiles: [] } } }));
    const create = kind => captureAssistantToolRequest(f.scope, roleplayAccountStamp(f.scope), f.source(), {
        avatar: 'Nova.png', name: 'Neconyan_Assistant_CreateAgent', callId: 'create-agent',
        args: { userConfirmed: true, agent: { name: 'Notes', prompt: 'Keep notes.', kind } },
    });

    assert.equal(create('companion').tool, 'create-agent');
    const english = 'Choose before-reply, after-reply or companion for the agent kind.';
    const translation = 'Wähle als Art des Agenten „vor der Antwort“, „nach der Antwort“ oder „Begleiter“.';
    assert.throws(() => create('other'), error => {
        assertCaption(error.message, { english, key: english, translation, translated: translation });
        return true;
    });
});
