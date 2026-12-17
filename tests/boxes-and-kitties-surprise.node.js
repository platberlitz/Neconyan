import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';
import {
    beginDraft,
    createDraft,
    getDraft,
    putDraft,
    requestWorld,
    rerollSurprise,
    testing,
} from '../src/boxes-and-kitties/service.js';
import { TWIST_TYPES } from '../src/boxes-and-kitties/surprise.js';
import { loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { readDraft, readDraftWorld } from '../src/boxes-and-kitties/store/drafts.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { WORLDGEN_PARTS } from '../src/boxes-and-kitties/worldgen/run.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const BEGIN = Object.freeze({ tier: 'housecat', length: 'short', character: { name: 'Pip', archetype: 'scout' }, accept: true });

const MODEL_WORDS = Object.freeze({
    title: 'The Bell Under the Harbour',
    pitch: 'A bell rings under the harbour every night. Someone has to find out who pulls the rope.',
    setting: 'A harbour town at the turn of the tide, wet and loud.',
    playerRole: 'A ferry hand who hears the bell first.',
    objective: 'Silence the bell before the spring tide.',
    threat: 'A smiling harbour lord, who is the bell ringer himself.',
});

function setup(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-surprise-'));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    t.after(async () => {
        await testing.idle();
        testing.clearFaults();
        testing.setNarrator(null);
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { accountRoot, root: featureRoot(accountRoot) };
}

function surpriseModel() {
    const calls = [];
    const generate = async ({ messages }) => {
        const task = messages.map(message => message.content).join('\n');
        if (task.includes('Write the premise of a new adventure')) {
            calls.push('surprise');
            return { text: JSON.stringify(MODEL_WORDS).slice(1), model: 'fake' };
        }
        return { text: 'not json' };
    };
    return { generate, calls, binding: { kind: 'profile', profileId: 'mock' } };
}

// Every piece of the sealed draw and world that the player must not read before Begin.
function secretsOf(root, id, view) {
    const draft = readDraft(root, id);
    const world = readDraftWorld(root, id);
    const shown = [view.draft.scenario.title, view.draft.scenario.pitch].filter(Boolean).join(' ');
    const premise = Object.values(draft.scenario.premise);
    const twist = TWIST_TYPES.find(entry => entry.id === draft.surprise.draws.twist);
    const secrets = [
        ...premise,
        draft.surprise.draws.twist,
        twist.text.split('{')[0].trim(),
        ...draft.surprise.draws.cast.map(person => person.name),
        ...draft.scenario.seeds.locations,
        world?.sealed?.digest,
        ...(world?.sealed?.locations ?? []).flatMap(location => location.affordances.map(entry => entry.text)),
    ];
    return secrets.filter(text => typeof text === 'string' && text.length > 6 && !shown.includes(text));
}

function assertNoLeak(root, id, view) {
    const json = JSON.stringify(view);
    for (const secret of secretsOf(root, id, view)) {
        assert.ok(!json.includes(secret), `the browser view leaks ${JSON.stringify(secret)}`);
    }
    for (const key of ['premise', 'seeds', 'draws', 'sealed', 'digest', 'notes']) {
        assert.ok(!json.includes(`"${key}"`), `the browser view carries ${key}`);
    }
}

test('Surprise Me draws in a job, seals the world and shows only the cover', async t => {
    const { accountRoot, root } = setup(t);
    const created = await createDraft(accountRoot, { surprise: {} });
    assert.equal(created.status, 201);
    assert.match(created.body.jobId, /^bkjob_/);
    const { id } = created.body.draft;
    assert.equal(created.body.draft.surprise.ready, false);
    assert.equal(created.body.draft.scenario.title, null, 'nothing is shown until the words are settled');
    assert.equal(created.body.draft.scenario.spoilerSealed, true);
    assertNoLeak(root, id, created.body);

    await testing.idle();
    const view = await getDraft(accountRoot, id);
    assert.equal(view.draft.surprise.ready, true);
    assert.equal(view.draft.surprise.roll, 0);
    assert.equal(view.draft.worldReady, true, 'the same job writes the world');
    assert.deepEqual([...view.draft.stockUsed].sort(), [...WORLDGEN_PARTS].sort());
    assert.ok(view.draft.scenario.title);
    assert.ok(view.draft.scenario.pitch);
    assert.deepEqual(Object.keys(view.world).sort(), ['cover', 'genreLabel', 'pitch', 'title']);
    assert.equal(readDraft(root, id).surprise.source, 'template');
    assertNoLeak(root, id, view);

    const ready = await requestWorld(accountRoot, id, { revision: view.draft.revision });
    assert.equal(ready.status, 200);
});

test('pressing Surprise Me again draws anew and drops the old world', async t => {
    const { accountRoot, root } = setup(t);
    const { body } = await createDraft(accountRoot, { surprise: { genres: ['wuxia', 'pirate-seas'] } });
    await testing.idle();
    const first = await getDraft(accountRoot, body.draft.id);
    const firstDraws = readDraft(root, body.draft.id).surprise.draws;

    await assert.rejects(rerollSurprise(accountRoot, body.draft.id, { revision: first.draft.revision + 1 }), error => error.code === 'draft_changed');
    const again = await rerollSurprise(accountRoot, body.draft.id, { revision: first.draft.revision });
    assert.equal(again.status, 202);
    assert.equal(again.body.draft.revision, first.draft.revision + 1);
    assert.equal(again.body.draft.surprise.roll, 1);
    assert.equal(again.body.draft.worldReady, false);
    assert.equal(again.body.world, null);
    assertNoLeak(root, body.draft.id, again.body);

    await testing.idle();
    const second = await getDraft(accountRoot, body.draft.id);
    const secondDraws = readDraft(root, body.draft.id).surprise.draws;
    assert.equal(second.draft.worldReady, true);
    assert.notDeepEqual(secondDraws, firstDraws);
    assert.ok(['wuxia', 'pirate-seas'].includes(secondDraws.genre), 'the tick list carries over');
    assertNoLeak(root, body.draft.id, second);

    const widened = await rerollSurprise(accountRoot, body.draft.id, { revision: second.draft.revision, genres: ['cosy-mystery'] });
    await testing.idle();
    assert.equal(readDraft(root, widened.body.draft.id).surprise.draws.genre, 'cosy-mystery');
});

test('a model writes the words when one is set up, and the twist stays sealed', async t => {
    const { accountRoot, root } = setup(t);
    const model = surpriseModel();
    testing.setNarrator(model);
    const { body } = await createDraft(accountRoot, { surprise: {} });
    await testing.idle();
    const view = await getDraft(accountRoot, body.draft.id);
    assert.deepEqual(model.calls, ['surprise']);
    assert.equal(view.draft.scenario.title, MODEL_WORDS.title);
    assert.equal(view.draft.scenario.pitch, MODEL_WORDS.pitch);
    assert.equal(readDraft(root, body.draft.id).surprise.source, 'model');
    const json = JSON.stringify(view);
    for (const key of ['setting', 'playerRole', 'objective', 'threat']) {
        assert.ok(!json.includes(MODEL_WORDS[key]), `${key} stays sealed`);
    }
});

test('a failing surprise job still settles template words and a stock world', async t => {
    const { accountRoot, root } = setup(t);
    testing.failJobs('scenario-surprise', 1, 'boom');
    const { body } = await createDraft(accountRoot, { surprise: { genres: ['heist-caper'] } });
    await testing.idle();
    const view = await getDraft(accountRoot, body.draft.id);
    assert.equal(view.draft.surprise.ready, true);
    assert.equal(view.draft.worldReady, true);
    assert.deepEqual(view.draft.stockUsed, ['all']);
    assert.equal(readDraft(root, body.draft.id).surprise.source, 'template');
    assert.ok(view.draft.scenario.title);
});

test('the picks the player handed over decide the difficulty and the Game Master', async t => {
    const { accountRoot, root } = setup(t);
    const { body } = await createDraft(accountRoot, { surprise: { tier: true, gm: true } });
    await testing.idle();
    const view = await getDraft(accountRoot, body.draft.id);
    const draws = readDraft(root, body.draft.id).surprise.draws;
    assert.ok(['housecat', 'alley-cat', 'feral'].includes(draws.tier));
    assert.ok(draws.gm);
    assert.equal(view.draft.surprise.picks.tier, draws.tier);
    assert.equal(view.draft.surprise.picks.gm, draws.gm);

    await assert.rejects(
        putDraft(accountRoot, body.draft.id, { revision: view.draft.revision, premise: { objective: 'Peek behind the curtain' } }),
        error => error.code === 'sealed_scenario',
    );

    const begun = await beginDraft(accountRoot, body.draft.id, { revision: view.draft.revision, ...BEGIN });
    assert.equal(begun.status, 201);
    const loaded = loadCampaign(root, begun.body.campaignId);
    assert.equal(loaded.campaign.frozen.tier, draws.tier);
    assert.equal(loaded.campaign.frozen.gm.id, draws.gm);
    assert.equal(loaded.campaign.frozen.genre, draws.genre);
    assert.equal(loaded.campaign.frozen.scenario.source, 'surprise');
});

const BRIEF = 'A harbour mystery set in Liyue during Lantern Rite';

const BRIEF_WORDS = Object.freeze({
    ...MODEL_WORDS,
    genre: 'cosy-mystery',
    places: ['Yujing Terrace', 'Chihu Rock', 'Wangshu Inn', 'Feiyun Slope'],
    locals: [{ name: 'Old Wen', role: 'lantern maker' }, { name: 'Mei', role: 'dock clerk' }],
});

test('a typed brief writes the premise from the brief and keeps it out of the view', async t => {
    const { accountRoot, root } = setup(t);
    const prompts = [];
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mock' },
        generate: async ({ messages }) => {
            if (!messages.some(message => String(message.content).includes('from the player\'s brief'))) return { text: 'not json' };
            prompts.push(messages);
            return { text: JSON.stringify(BRIEF_WORDS).slice(1), model: 'fake' };
        },
    });
    const { body } = await createDraft(accountRoot, { surprise: { instructions: BRIEF, setup: { gmInStory: false } } });
    await testing.idle();
    const view = await getDraft(accountRoot, body.draft.id);
    const draft = readDraft(root, body.draft.id);
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].at(-1).role, 'user', 'the request never ends on an assistant message');
    assert.ok(prompts[0].map(message => message.content).join('\n').includes(`Brief: ${BRIEF}`));
    assert.equal(view.draft.surprise.ready, true);
    assert.equal(view.draft.surprise.brief, true);
    assert.equal(view.draft.scenario.title, MODEL_WORDS.title);
    assert.equal(draft.scenario.genre, 'open-table', 'a typed brief is the player\'s own world: the model never picks a genre pack');
    assert.deepEqual(draft.scenario.seeds.locations, BRIEF_WORDS.places);
    assert.deepEqual(draft.scenario.seeds.cast.map(person => person.name), ['Old Wen', 'Mei']);
    assert.ok(!JSON.stringify(view).includes(BRIEF), 'the brief stays on the server');
    assert.equal(view.draft.surprise.options.instructions, undefined);
});

test('a failed brief keeps the brief, shows the real error and offers an offline adventure', async t => {
    const { accountRoot, root } = setup(t);
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mock' },
        generate: async () => {
            throw Object.assign(new Error('Incorrect API key provided (fixture-401)'), { status: 401 });
        },
    });
    const { body } = await createDraft(accountRoot, { surprise: { instructions: BRIEF } });
    await testing.idle();
    const failed = await getDraft(accountRoot, body.draft.id);
    assert.equal(failed.draft.surprise.ready, false);
    assert.match(failed.draft.surprise.failed.detail, /HTTP 401: Incorrect API key provided \(fixture-401\)/);
    assert.equal(readDraft(root, body.draft.id).surprise.options.instructions, BRIEF, 'the brief is kept');

    const stock = await rerollSurprise(accountRoot, body.draft.id, { revision: failed.draft.revision, instructions: BRIEF, stock: true });
    assert.equal(stock.status, 202);
    await testing.idle();
    const view = await getDraft(accountRoot, body.draft.id);
    assert.equal(view.draft.surprise.ready, true);
    assert.equal(view.draft.surprise.failed, undefined);
    assert.equal(view.draft.worldReady, true);
    assert.deepEqual(view.draft.stockUsed, ['all']);
    assert.equal(readDraft(root, body.draft.id).surprise.source, 'template');
});

test('only a surprise can be drawn again', async t => {
    const { accountRoot } = setup(t);
    const { body } = await createDraft(accountRoot, { genre: 'wuxia' });
    await assert.rejects(rerollSurprise(accountRoot, body.draft.id, { revision: body.draft.revision }), error => error.code === 'not_a_surprise');
});
