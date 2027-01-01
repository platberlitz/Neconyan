// The first opening must commit once, with its own choices, even when artwork
// lands or table settings change while the storyteller writes it. Every wait
// below is a deferred promise, so the races are deterministic.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    beginCampaign,
    choose,
    generateCampaignArtAsset,
    getCampaign,
    listCampaignArtJobs,
    rememberDirectories,
    setTable,
    skipNarration,
    testing,
    uploadCampaignArtAsset,
} from '../src/boxes-and-kitties/service.js';
import { featureRoot, campaignDir } from '../src/boxes-and-kitties/store/paths.js';
import { eventsPath } from '../src/boxes-and-kitties/store/state.js';
import { readLog, describeChangesSince } from '../src/boxes-and-kitties/store/events.js';
import { loadCampaign, readPersona } from '../src/boxes-and-kitties/store/campaign-store.js';
import { liveChoiceText } from './boxes-and-kitties-live-choices-mock.js';

const QIG_READY_SETTINGS = { enabled: true, provider: 'gptimage', gptImageKey: 'test-key', gptImageModel: 'gpt-image-1', size: '1024x1024' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const OPENING = ' Thistle crowns rattle along the hedge-wall as Sir Hesketh Marr steadies his lantern beside you and the court watches. Every eye in the garden settles on what you do next.';

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

function isOpening(request) {
    return String(request.stepNamespace).replace(/:repair$/, '').endsWith(':opening');
}

function isCard(request) {
    return String(request.stepNamespace).startsWith('bk-pc-card:');
}

// A connection whose opening call waits for `openingGate` and whose player
// card call waits for `cardGate`, so a test can land other work in between.
function connection({ openingGate = null, cardGate = null, cardFails = false } = {}) {
    const calls = [];
    const openingStarted = deferred();
    const runChatProfile = async request => {
        const live = liveChoiceText(request);
        if (live !== null) return { reply: live, text: live, model: 'mock' };
        calls.push(request);
        if (isCard(request)) {
            if (cardGate) await cardGate.promise;
            if (cardFails) throw new Error('card provider down');
            return { text: JSON.stringify({ card: 'Pip is a quick scout with thistle burrs in her fur. She reads footprints in the dew and keeps her promises.' }), model: 'mock' };
        }
        if (isOpening(request)) {
            openingStarted.resolve();
            if (openingGate) await openingGate.promise;
        }
        return { text: OPENING, model: 'mock' };
    };
    const modules = {
        profiles: {
            captureGenerationBinding: () => ({ kind: 'active', backend: 'chat', fingerprint: 'fp' }),
            resolveGenerationProfile: () => ({ backend: 'chat', profile: { id: 'active', api: 'openai', model: 'mock' }, active: { openai_max_tokens: 300 }, secretId: null }),
            getChatProfileContextLimit: () => 200000,
        },
        service: { runChatProfile },
        version: { getSettingsRevision: () => 7 },
    };
    return { calls, modules, openingStarted: openingStarted.promise };
}

function account(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-opening-race-'));
    const accountRoot = path.join(base, 'default-user');
    const avatars = path.join(accountRoot, 'User Avatars');
    const userImages = path.join(accountRoot, 'user', 'images');
    fs.mkdirSync(avatars, { recursive: true });
    fs.mkdirSync(userImages, { recursive: true });
    fs.writeFileSync(path.join(avatars, 'pip.png'), PNG);
    fs.writeFileSync(path.join(accountRoot, 'settings.json'), JSON.stringify({
        main_api: 'openai',
        active_generation: { api: 'openai', source: 'openai', model: 'mock' },
        power_user: {
            personas: { 'pip.png': 'Pip' },
            persona_descriptions: { 'pip.png': { description: 'Pip is a quick scout who climbs hedges and reads footprints in the dew.' } },
        },
    }));
    rememberDirectories(accountRoot, { root: accountRoot, avatars, userImages });
    t.after(async () => {
        await testing.idle();
        testing.setGenerationModules(null);
        testing.setNarrator(null);
        testing.setQig(null);
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return accountRoot;
}

async function begin(accountRoot, { persona = false } = {}) {
    const begun = await beginCampaign(accountRoot, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
        ...(persona ? { persona: { id: 'pip.png' } } : {}),
    });
    assert.equal(begun.status, 201, JSON.stringify(begun.body));
    assert.equal(begun.body.state.opening.source, 'template');
    return { id: begun.body.campaignId, choices: begun.body.state.choices.offered.map(choice => choice.id) };
}

function eventTypes(accountRoot, id) {
    const dir = campaignDir(featureRoot(accountRoot), id);
    return readLog(eventsPath(dir), id).events.map(event => event.type).filter(type => type !== 'batch.end');
}

function modelOpenings(accountRoot, id) {
    const dir = campaignDir(featureRoot(accountRoot), id);
    return readLog(eventsPath(dir), id).events.filter(event => event.type === 'opening.narrated' && event.data?.source !== 'template').length;
}

function count(types, type) {
    return types.filter(item => item === type).length;
}

async function landAutoArt(accountRoot, id) {
    const queued = await generateCampaignArtAsset(accountRoot, id, { kind: 'background', slot: 'scene', backgroundJob: true, auto: true }, {
        settingsOverride: QIG_READY_SETTINGS,
        qigRunner: async () => ({ bytes: PNG }),
    });
    assert.equal(queued.queued, true, JSON.stringify(queued));
    for (let index = 0; index < 500; index += 1) {
        const assigned = loadCampaign(featureRoot(accountRoot), id).state.assets?.scene;
        const jobs = await listCampaignArtJobs(accountRoot, id);
        if (assigned && jobs.activeCount === 0) return assigned.assetId;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('the auto artwork never landed');
}

function assertCleanOpening(accountRoot, id, { calls, choices, assetId = null }) {
    const loaded = loadCampaign(featureRoot(accountRoot), id);
    assert.equal(loaded.state.opening.source, 'model', 'the model opening committed');
    assert.ok(loaded.state.opening.text.trim().startsWith(OPENING.trim()), 'the model words are kept');
    assert.deepEqual(loaded.state.choices.offered.map(choice => choice.id), choices, 'the original choices stay');
    const types = eventTypes(accountRoot, id);
    assert.equal(modelOpenings(accountRoot, id), 1, 'one model opening commit');
    assert.equal(count(types, 'choices.offered'), 2, 'initial seed offer plus one live opening offer, no duplicates');
    assert.equal(calls.filter(isOpening).length, 1, 'one model opening call');
    assert.equal(testing.readCheckpoint(accountRoot, id), null, 'the checkpoint is cleared');
    if (assetId) assert.equal(loaded.state.assets?.scene?.assetId, assetId, 'the artwork stays assigned');
    return loaded;
}

test('auto artwork that lands while the opening is written does not discard the opening', async t => {
    const accountRoot = account(t);
    const gate = deferred();
    const conn = connection({ openingGate: gate });
    testing.setGenerationModules(conn.modules);
    const { id, choices } = await begin(accountRoot);
    await conn.openingStarted;
    const assetId = await landAutoArt(accountRoot, id);
    gate.resolve();
    await testing.idle();
    assertCleanOpening(accountRoot, id, { calls: conn.calls, choices, assetId });
    const view = await getCampaign(accountRoot, id);
    assert.equal(view.storyteller.notice, null, 'no fallback notice');
    assert.equal(view.storyteller.openingPending, false);
});

test('artwork that lands before the opening call keeps the opening and the art', async t => {
    const accountRoot = account(t);
    const gate = deferred();
    const conn = connection({ openingGate: gate });
    testing.setGenerationModules(conn.modules);
    const { id, choices } = await begin(accountRoot);
    const assetId = await landAutoArt(accountRoot, id);
    await conn.openingStarted;
    gate.resolve();
    await testing.idle();
    assertCleanOpening(accountRoot, id, { calls: conn.calls, choices, assetId });
});

test('a manual artwork assignment and a table change during the opening both survive', async t => {
    const accountRoot = account(t);
    const gate = deferred();
    const conn = connection({ openingGate: gate });
    testing.setGenerationModules(conn.modules);
    const { id, choices } = await begin(accountRoot);
    await conn.openingStarted;
    const uploaded = await uploadCampaignArtAsset(accountRoot, id, { kind: 'background', slot: 'scene', data: `data:image/png;base64,${PNG.toString('base64')}`, mime: 'image/png', label: 'Hedge' });
    const assetId = uploaded.slots.scene.assetId;
    assert.equal(uploaded.assigned.asset.source, 'upload');
    const state = loadCampaign(featureRoot(accountRoot), id).state;
    await setTable(accountRoot, id, { seq: state.seq, writeForPlayer: !state.table?.writeForPlayer });
    gate.resolve();
    await testing.idle();
    assertCleanOpening(accountRoot, id, { calls: conn.calls, choices, assetId });
});

test('a slow player card never holds the opening back', async t => {
    const accountRoot = account(t);
    const cardGate = deferred();
    const conn = connection({ cardGate });
    testing.setGenerationModules(conn.modules);
    const { id, choices } = await begin(accountRoot, { persona: true });
    assert.equal(readPersona(campaignDir(featureRoot(accountRoot), id)).card.madeBy, 'code');
    for (let index = 0; index < 500; index += 1) {
        if (loadCampaign(featureRoot(accountRoot), id).state.opening.source === 'model') break;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(loadCampaign(featureRoot(accountRoot), id).state.opening.source, 'model', 'the opening committed while the card was still being written');
    cardGate.resolve();
    await testing.idle();
    assertCleanOpening(accountRoot, id, { calls: conn.calls, choices });
    assert.equal(readPersona(campaignDir(featureRoot(accountRoot), id)).card.madeBy, 'model', 'the card is refined afterwards');
});

test('a failing player card leaves the opening committed and the code card in place', async t => {
    const accountRoot = account(t);
    const conn = connection({ cardFails: true });
    testing.setGenerationModules(conn.modules);
    const { id, choices } = await begin(accountRoot, { persona: true });
    await testing.idle();
    assertCleanOpening(accountRoot, id, { calls: conn.calls, choices });
    assert.equal(readPersona(campaignDir(featureRoot(accountRoot), id)).card.madeBy, 'code');
});

test('Skip during the opening wins and the late reply writes nothing', async t => {
    const accountRoot = account(t);
    const gate = deferred();
    const conn = connection({ openingGate: gate });
    testing.setGenerationModules(conn.modules);
    const { id } = await begin(accountRoot);
    await conn.openingStarted;
    const before = eventTypes(accountRoot, id);
    await skipNarration(accountRoot, id);
    gate.resolve();
    await testing.idle();
    assert.deepEqual(eventTypes(accountRoot, id), before, 'zero stale writes');
    const view = await getCampaign(accountRoot, id);
    assert.equal(view.state.opening.source, 'template');
    assert.equal(view.storyteller.notice?.reason, 'skipped');
});

test('a choice made during the opening supersedes it with a clear reason', async t => {
    const accountRoot = account(t);
    const gate = deferred();
    const conn = connection({ openingGate: gate });
    testing.setGenerationModules(conn.modules);
    const { id, choices } = await begin(accountRoot);
    await conn.openingStarted;
    const state = loadCampaign(featureRoot(accountRoot), id).state;
    await choose(accountRoot, id, { seq: state.seq, choiceId: choices[0] });
    gate.resolve();
    await testing.idle();
    assert.equal(modelOpenings(accountRoot, id), 0, 'zero stale opening writes');
    assert.equal(testing.openingDecision?.(accountRoot, id)?.reason, 'superseded');
});

test('a deleted campaign gets no late opening write', async t => {
    const accountRoot = account(t);
    const gate = deferred();
    const conn = connection({ openingGate: gate });
    testing.setGenerationModules(conn.modules);
    const { id } = await begin(accountRoot);
    await conn.openingStarted;
    const dir = campaignDir(featureRoot(accountRoot), id);
    testing.cancelCampaignWork(featureRoot(accountRoot), id);
    fs.rmSync(dir, { recursive: true, force: true });
    gate.resolve();
    await testing.idle();
    assert.equal(fs.existsSync(dir), false, 'nothing recreated the campaign');
});

test('describeChangesSince admits only visual changes and checks history identity', async t => {
    const accountRoot = account(t);
    testing.setGenerationModules(connection().modules);
    const { id } = await begin(accountRoot);
    await testing.idle();
    const root = featureRoot(accountRoot);
    const dir = campaignDir(root, id);
    const first = loadCampaign(root, id).state;
    await landAutoArt(accountRoot, id);
    const after = loadCampaign(root, id).state;
    const ok = describeChangesSince(eventsPath(dir), id, { fromSeq: first.seq, fromHash: first.headHash, toSeq: after.seq });
    assert.equal(ok.compatible, true);
    assert.deepEqual(ok.types, ['asset.assigned']);
    const replaced = describeChangesSince(eventsPath(dir), id, { fromSeq: first.seq, fromHash: 'not-the-same-history', toSeq: after.seq });
    assert.equal(replaced.compatible, false);
    assert.equal(replaced.reason, 'stale_input');
    const backwards = describeChangesSince(eventsPath(dir), id, { fromSeq: after.seq, fromHash: after.headHash, toSeq: first.seq });
    assert.equal(backwards.compatible, false);
    await choose(accountRoot, id, { seq: after.seq, choiceId: after.choices.offered[0].id });
    await testing.idle();
    const moved = loadCampaign(root, id).state;
    const story = describeChangesSince(eventsPath(dir), id, { fromSeq: after.seq, fromHash: after.headHash, toSeq: moved.seq });
    assert.equal(story.compatible, false);
    assert.equal(story.reason, 'superseded');
});
