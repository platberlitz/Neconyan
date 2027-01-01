import '../src/fetch-patch.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';
import { Jimp } from '../src/jimp.js';
import { beginCampaign, choose, createDraft, getCampaign, listPersonasFor, rememberDirectories, testing } from '../src/boxes-and-kitties/service.js';
import { PERSONA_CAPS } from '../src/boxes-and-kitties/personas.js';
import { surpriseOptions } from '../src/boxes-and-kitties/surprise.js';
import { readPersona } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { SCHEMAS } from '../src/endpoints/boxes-and-kitties.js';
import { liveChoiceText } from './boxes-and-kitties-live-choices-mock.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

// Three long Scenario Notes, each about 4,000 characters, with a first and a
// last sentence that only appear once so a cut anywhere shows up.
function longNote(label) {
    const first = `${label} begins in the reed marsh behind the old granary.`;
    const last = `${label} ends with a promise kept under the banyan tree.`;
    const middle = `${label} keeps walking past the lantern stalls and counts the bells. `.repeat(60);
    return { first, last, text: `${first} ${middle}${last}` };
}

const NOTES = [longNote('Amber thread'), longNote('Cobalt thread'), longNote('Saffron thread')];

async function setup(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-notes-'));
    const accountRoot = path.join(base, 'default-user');
    const avatars = path.join(accountRoot, 'User Avatars');
    const userImages = path.join(accountRoot, 'user', 'images');
    fs.mkdirSync(avatars, { recursive: true });
    fs.mkdirSync(userImages, { recursive: true });
    const image = new Jimp({ width: 16, height: 16, color: 0x336699ff });
    fs.writeFileSync(path.join(avatars, 'tighnari.png'), Buffer.from(await image.getBuffer('image/png')));
    const settings = {
        user_avatar: 'tighnari.png',
        power_user: {
            default_persona: 'tighnari.png',
            personas: { 'tighnari.png': 'Tighnari' },
            persona_descriptions: {
                'tighnari.png': {
                    description: 'A forest watcher of Avidya Forest with sharp ears.',
                    appendices: NOTES.map((note, index) => ({ id: `n${index + 1}`, name: `Note ${index + 1}`, description: note.text })),
                    activeAppendices: [],
                },
            },
        },
    };
    fs.writeFileSync(path.join(accountRoot, 'settings.json'), JSON.stringify(settings, null, 4));
    const directories = { root: accountRoot, avatars, userImages };
    rememberDirectories(accountRoot, directories);
    t.after(async () => {
        await testing.idle();
        testing.setNarrator(null);
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { accountRoot, root: featureRoot(accountRoot) };
}

function capture() {
    const prompts = {};
    const generate = async request => {
        const live = liveChoiceText(request);
        if (live !== null) return { text: live, model: 'mock' };
        const step = String(request.stepNamespace ?? '').replace(/:repair$/, '').split(':').at(-1);
        (prompts[step] ??= []).push((request.messages ?? []).map(message => String(message.content ?? '')).join('\n'));
        if (step === 'opening') return { text: 'Tighnari steps out of the reeds as the lanterns of Sumeru City glow along the river.' };
        if (step === 'narration') return { text: 'Tighnari listens, then follows the bells towards the granary.' };
        return { text: 'ok' };
    };
    return { prompts, narrator: { binding: { kind: 'profile', profileId: 'mock' }, generate } };
}

function assertWhole(text, where) {
    for (const note of NOTES) {
        assert.ok(text.includes(note.first), `${where} keeps the first sentence of '${note.first.split(' ').slice(0, 2).join(' ')}'`);
        assert.ok(text.includes(note.last), `${where} keeps the last sentence of '${note.last.split(' ').slice(0, 2).join(' ')}'`);
    }
}

test('Scenario Notes have no length cap and are frozen whole', async t => {
    const { accountRoot, root } = await setup(t);
    const listed = await listPersonasFor(accountRoot);
    assert.equal(listed.caps.note, undefined);
    assert.equal(PERSONA_CAPS.note, undefined);
    assert.equal(PERSONA_CAPS.notes, undefined);
    const begun = await beginCampaign(accountRoot, {
        scenarioId: 'the-lantern-below',
        tier: 'housecat',
        length: 'short',
        character: { name: 'Tighnari', archetype: 'scout' },
        accept: true,
        persona: { id: 'tighnari.png', noteIds: ['n1', 'n2', 'n3'] },
    });
    assert.equal(begun.status, 201);
    const persona = readPersona(campaignDir(root, begun.body.campaignId));
    assert.deepEqual(persona.notes.map(note => note.description.length), NOTES.map(note => note.text.length));
    for (const note of persona.notes) assert.equal(note.truncated, undefined);
});

test('every attached Scenario Note reaches the opening and the turn in full', async t => {
    const { accountRoot } = await setup(t);
    const { prompts, narrator } = capture();
    testing.setNarrator(narrator);
    const begun = await beginCampaign(accountRoot, {
        scenarioId: 'the-lantern-below',
        tier: 'housecat',
        length: 'short',
        character: { name: 'Tighnari', archetype: 'scout' },
        accept: true,
        persona: { id: 'tighnari.png', noteIds: ['n1', 'n2', 'n3'] },
    });
    await testing.idle();
    assert.ok(prompts.opening?.length, 'the opening asked the model');
    assertWhole(prompts.opening[0], 'the opening prompt');
    assert.match(prompts.opening[0], /# Scenario Notes/);
    const id = begun.body.campaignId;
    const opened = await getCampaign(accountRoot, id);
    const offered = opened.state.choices?.offered ?? [];
    assert.ok(offered.length, 'the opening offers a choice');
    await choose(accountRoot, id, { seq: opened.state.seq, choiceId: offered[0].id });
    await testing.idle();
    assert.ok(prompts.narration?.length, 'the turn asked the model');
    assertWhole(prompts.narration.at(-1), 'the turn prompt');
});

test('a Surprise brief carries the chosen Scenario Notes in full', async t => {
    const { accountRoot } = await setup(t);
    const briefs = [];
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mock' },
        generate: async ({ messages }) => {
            const text = messages.map(message => String(message.content ?? '')).join('\n');
            if (text.includes('from the player\'s brief')) briefs.push(text);
            return { text: 'not json' };
        },
    });
    const setupBody = { gmInStory: true, persona: { id: 'tighnari.png', noteIds: ['n1', 'n2', 'n3'] } };
    assert.equal(SCHEMAS.draft.check?.({ surprise: { instructions: 'Sumeru City', setup: setupBody } }) ?? true, true);
    assert.deepEqual(surpriseOptions({ instructions: 'Sumeru City', setup: setupBody }).setup.persona, { id: 'tighnari.png', noteIds: ['n1', 'n2', 'n3'] });
    await createDraft(accountRoot, { surprise: { instructions: 'A forest watch in Sumeru City', setup: setupBody } });
    await testing.idle();
    assert.equal(briefs.length >= 1, true, 'the brief reached the model');
    assertWhole(briefs[0], 'the Surprise brief');
});
