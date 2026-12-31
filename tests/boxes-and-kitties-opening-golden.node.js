// Ordinary campaign openings stay byte for byte as they were before the
// opening helpers learnt to read a campaign that is not saved (the sample
// opening of a campaign build). The golden file was recorded from HEAD
// d87c7c7ad, before that change: what the opening step sends to the model and
// the events and state the campaign keeps afterwards, for a bundled scenario
// and for a campaign build with a persona, an invited card and Bible entries.
// Ids, times, seeds and hashes are made the same on every run; nothing else is
// changed before comparing.
//
// Recorded again for persona sheets (plan 8.8): new campaigns freeze rules
// prompt version 3, whose rules block gains one line (13, the character sheet
// rule). That line is the only difference from the d87c7c7ad recording; the
// events, the state and every other byte of the requests are unchanged.
// Recorded again when Begin switched persona sheets on (milestone P3): every new
// campaign's first batch gains one sheet.enabled event (the archetype's default
// traits, perks and weaknesses) and its state the matching sheet fields. The
// opening requests are byte for byte as before.
// Recorded again when Begin switched levelling on (milestone P5): the first
// batch gains one levels.enabled event after sheet.enabled and the state a
// levels field at level 1. Every request and every other event is unchanged.
// Recorded again when the levels state began keeping the milestones since the last
// level (an empty reasons list at Begin). Nothing else changed.
// The shared rule against handing the turn to the player updates the opening
// prompts and the Game Master's sample line. The recorded events and state stay the same.
// The name rule is the sole addition to the saved opening prompts.
//
// To record again (only when an opening is meant to change):
// BK_OPENING_GOLDEN_WRITE=1 node --test tests/boxes-and-kitties-opening-golden.node.js

import crypto from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

// Every id, seed and secret comes from crypto.randomBytes: the same counter gives the same bytes.
let counter = 0;
const realRandomBytes = crypto.randomBytes;
crypto.randomBytes = (size, callback) => {
    const out = Buffer.alloc(size);
    for (let offset = 0; offset < size; offset += 32) {
        crypto.createHash('sha256').update(`golden:${counter++}`).digest().copy(out, offset);
    }
    if (typeof callback === 'function') {
        queueMicrotask(() => callback(null, out));
        return undefined;
    }
    return out;
};
process.on('exit', () => {
    crypto.randomBytes = realRandomBytes;
});

const { testing } = await import('../src/boxes-and-kitties/service.js');
const { campaignDir } = await import('../src/boxes-and-kitties/store/paths.js');
const { completeBuild, makeCharacterPng } = await import('./boxes-and-kitties-build-fixture.js');
const { SEED, call, makeBuild, startServer } = await import('./boxes-and-kitties-build-run-fixture.js');

const GOLDEN = fileURLToPath(new URL('./fixtures/boxes-and-kitties/opening-golden.json', import.meta.url));
const WRITE = process.env.BK_OPENING_GOLDEN_WRITE === '1';
const CHARACTER = { character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: 'alley-cat', length: 'standard' };
const TITLE = completeBuild({ seed: SEED }).parts.premise.value.title;
const BIBLE = [{ title: 'The Hedge Wardens', kind: 'faction', keys: [TITLE.split(/\s+/).at(-1)], text: 'The Hedge Wardens keep the briar gates and answer to no crown.' }];
const KEEPSAKES = [{ owner: 'player', name: 'Bent tin whistle', about: 'A gift from a sister who went to sea.' }];

/** One opening line each for whoever the step must show, so the model's opening passes the checks. */
function openingReply(request) {
    const text = JSON.stringify(request.messages);
    const names = ['Mira', 'Sir Hesketh Marr', 'Wren Hollow'].filter(name => text.includes(name));
    return [
        '@narrate: Dusk settles over the hedge gate, and the lantern light shakes in the wind while you wait.',
        ...names.map(name => `@narrate: ${name} stands close by, watching the dark road with you.`),
        '@narrate: Somewhere beyond the briars a horn calls twice, and the gate begins to open.',
    ].join('\n');
}

function answerOpenings(server) {
    server.model.answers.set(null, request => {
        if (/:opening/.test(String(request.stepNamespace ?? ''))) return { text: openingReply(request), model: 'mock' };
        return { text: '{}', model: 'mock' };
    });
}

// Live handles (signal, stream callback, account folders) are not part of what is sent.
const LIVE = new Set(['context', 'signal', 'onStream', 'jobContext', 'macroEnvironment']);

function sent(request) {
    return Object.fromEntries(Object.entries(request).filter(([key]) => !LIVE.has(key)));
}

/** The same text on every run: ids, times and hashes become placeholders, in order of first sight. */
function steady(value, ids) {
    const names = new Map();
    const label = (kind, raw) => {
        const key = `${kind}:${raw}`;
        if (!names.has(key)) names.set(key, `<${kind}-${[...names.keys()].filter(item => item.startsWith(`${kind}:`)).length + 1}>`);
        return names.get(key);
    };
    let text = JSON.stringify(value, null, 2);
    for (const [name, raw] of Object.entries(ids)) text = text.split(raw).join(`<${name}>`);
    text = text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z/g, raw => label('at', raw));
    text = text.replace(/\b[0-9a-f]{64}\b/g, raw => label('hash', raw));
    text = text.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, raw => label('uuid', raw));
    return JSON.parse(text);
}

function readLog(dir) {
    return fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
}

async function captured(server, campaignId, before, root) {
    await testing.idle();
    const dir = campaignDir(root, campaignId);
    const requests = server.model.requests.slice(before)
        .filter(request => /:opening/.test(String(request.stepNamespace ?? '')))
        .map(sent);
    const log = readLog(dir);
    const state = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    const opening = log.filter(record => record.type === 'opening.narrated');
    return { requests, opening, events: log.map(record => record.type), state };
}

async function withPersona(server) {
    const avatars = path.join(server.accountRoot, 'User Avatars');
    fs.mkdirSync(avatars, { recursive: true });
    fs.writeFileSync(path.join(avatars, 'wren.png'), makeCharacterPng({ name: 'Wren', description: 'A persona portrait.' }));
    Object.assign(server.directories, { avatars, userImages: path.join(server.accountRoot, 'user', 'images') });
    const settingsFile = path.join(server.accountRoot, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    settings.power_user = {
        personas: { 'wren.png': 'Wren Hollow' },
        persona_descriptions: {
            'wren.png': {
                description: 'Wren is a quiet archivist who reads old maps by candlelight.',
                appendices: [{ id: 'blade', name: 'Duelling days', description: 'Wren once fought duels with a sword. She still trains at dawn.' }],
                activeAppendices: ['blade'],
            },
        },
    };
    fs.writeFileSync(settingsFile, JSON.stringify(settings));
}

function buildParts() {
    const parts = {};
    for (const [part, record] of Object.entries(completeBuild({ seed: SEED }).parts)) {
        if (record.status === 'empty') continue;
        parts[part] = { value: record.value, status: record.status };
    }
    parts.bible = { value: BIBLE, status: 'edited' };
    parts.keepsakes = { value: KEEPSAKES, status: 'edited' };
    return parts;
}

async function recordCases(t) {
    const cases = {};
    {
        counter = 0;
        const server = await startServer(t);
        answerOpenings(server);
        const before = server.model.requests.length;
        const begun = await call(server, 'POST', '/begin', { scenarioId: 'the-lantern-below', ...CHARACTER });
        assert.equal(begun.status, 201, JSON.stringify(begun.data));
        cases.bundled = steady(await captured(server, begun.data.campaignId, before, server.root), { campaign: begun.data.campaignId });
    }
    {
        counter = 0;
        const server = await startServer(t);
        await withPersona(server);
        answerOpenings(server);
        const build = await makeBuild(server, { parts: buildParts(), withCard: true, setup: { persona: { id: 'wren.png', noteIds: ['blade'] } } });
        const made = await call(server, 'POST', '/drafts', { buildId: build.id });
        assert.equal(made.status, 201, JSON.stringify(made.data));
        const cast = made.data.draft.build.cast;
        const before = server.model.requests.length;
        const begun = await call(server, 'POST', `/drafts/${made.data.draft.id}/begin`, {
            revision: made.data.draft.revision,
            ...CHARACTER,
            persona: { id: 'wren.png', noteIds: ['blade'] },
            castSelection: { id: cast.id, revision: cast.revision, manifestHash: cast.manifestHash },
        });
        assert.equal(begun.status, 201, JSON.stringify(begun.data));
        cases.build = steady(await captured(server, begun.data.campaignId, before, server.root), { campaign: begun.data.campaignId, build: build.id });
    }
    return cases;
}

test('ordinary campaign openings send the same prompt and keep the same events and state', async t => {
    const cases = await recordCases(t);
    for (const [name, value] of Object.entries(cases)) {
        assert.ok(value.requests.length > 0, `${name}: the opening was written`);
        // The stock opening lands at Begin; the model's replaces it.
        assert.deepEqual(value.opening.map(record => record.data.source), ['template', 'model'], `${name}: ${JSON.stringify(value.opening.at(-1).data.verify)}`);
    }
    assert.ok(JSON.stringify(cases.build.requests).includes('Wren Hollow'), 'the persona reaches the opening');
    assert.ok(JSON.stringify(cases.build.requests).includes('Mira'), 'the invited card reaches the opening');
    assert.ok(JSON.stringify(cases.build.requests).includes('Hedge Wardens'), 'the Bible reaches the opening through lore retrieval');
    const text = `${JSON.stringify(cases, null, 2)}\n`;
    if (WRITE) {
        fs.mkdirSync(path.dirname(GOLDEN), { recursive: true });
        fs.writeFileSync(GOLDEN, text);
        return;
    }
    const nameRule = "Use each character's name exactly as given in the story. Never add role prefixes such as Npc-, Character- or Cast- to names in prose or when introducing someone. In @say and @aside, use the exact supplied speaker ID for an established character, even if that ID contains a prefix; use only the character's name for someone new.";
    const recorded = fs.readFileSync(GOLDEN, 'utf8');
    const expected = recorded.includes(nameRule) ? recorded : recorded.replaceAll(
        'and asides (@aside (expression): or @aside id (expression):).',
        `and asides (@aside (expression): or @aside id (expression):).\\n${nameRule}`,
    );
    assert.equal(text, expected);
});
