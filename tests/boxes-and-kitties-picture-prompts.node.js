/* eslint playwright/expect-expect: off -- These checks use node:assert, not Playwright assertions. */
// Picture prompts: a text model writes the words for every Quick Image Gen
// picture. These tests read the final request the image service gets, both with
// written words and with the standard prompt. Mock connections only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { LETTERING_LINE, visiblePlace, withoutLettering, withoutSpeech, withoutTitles } from '../src/boxes-and-kitties/art/picture-words.js';
import { draftFrom, lookKey, promptStyle } from '../src/boxes-and-kitties/art/picture-brief.js';
import { applyWrittenPrompt, forgetFailedAnswer } from '../src/boxes-and-kitties/art/prompt-writer.js';
import { NPC_SPRITE_POSE_LINE } from '../src/boxes-and-kitties/art/prompt-fit.js';
import { buildMomentPrompt, buildSceneBackgroundPrompt } from '../src/boxes-and-kitties/art/qig.js';
import { SPECIALIST_ROLE_IDS, expandRoleChoices, roleForModuleId } from '../src/boxes-and-kitties/model-routing.js';
import picturePrompt from '../src/boxes-and-kitties/modules/picture-prompt.js';
import { commitEvents, loadCampaign, readPersona, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { setConfigFilePath } from '../src/util.js';
import { call, startServer } from './boxes-and-kitties-build-run-fixture.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const QIG = Object.freeze({ enabled: true, provider: 'pixai', pixaiKey: 'synthetic-not-a-key', pixaiModel: '1861558740588989558', pixaiMode: 'standard', negativePrompt: 'QIG-NEGATIVE-SENTINEL' });
const BEGIN = Object.freeze({ scenarioId: 'the-lantern-below', tier: 'alley-cat', length: 'standard', character: { name: 'Pip', archetype: 'scout' }, accept: true });
const MIRA = Object.freeze({ kind: 'character', owner: 'mira.png', name: 'Mira' });
const LOOK = 'a young woman with long silver hair, grey eyes and a brown lantern-keeper coat';
const WRITTEN = 'WRITTEN-WORDS soft lamplight, muted blues and golds, painterly anime rendering, calm and quiet';

const isWriter = request => String(request.stepNamespace ?? '').includes(':picture-prompt');
const textOf = request => request.messages.map(message => message.content).join('\n');

function written(request, extra = {}) {
    const names = [.../"looks": \{([^}]*)\}/.exec(textOf(request).split('Reply with one JSON object').at(-1))?.[1].matchAll(/"([^"]+)": "\.\.\."/g) ?? []].map(match => match[1]);
    return JSON.stringify({ prompt: WRITTEN, negative: 'WRITTEN-NEGATIVE', expressions: { neutral: 'a calm face', grim: 'a grim stare', laughing: 'a bright laugh' }, looks: Object.fromEntries(names.map(name => [name, LOOK])), ...extra });
}

function storyReply(request) {
    const step = String(request.stepNamespace ?? '').split(':').at(-1);
    if (step === 'scene-plan') return '- Pip checks the quay.\n- The fog lifts a little.\n- The harbour waits.';
    if (step === 'choices') {
        return [
            '1 | sneak | normal | medium | exposure | progress | Slip past the harbour watch',
            '2 | lore | easy | low | time | info | Inspect the chalk mark on the pier',
            '3 | persuade | normal | medium | relationship | ally | Question Tam Wren by the lantern',
        ].join('\n');
    }
    return 'Pip stepped along the slick stone pier, heard the harbour bell ring twice, and spotted the chalk cipher beside the mooring ring.';
}

/** A server whose text model writes picture prompts with `answer` and whose image service only records. */
async function setup(t, { answer = request => written(request), draw = null, qig = QIG } = {}) {
    const server = await startServer(t);
    const images = [];
    const state = { answer };
    testing.setQig({ settings: qig, runner: async request => {
        images.push(request);
        if (draw) await draw(request, images.length);
        return { bytes: PNG };
    } });
    t.after(() => testing.setQig(null));
    server.model.answers.set(null, async request => ({ text: isWriter(request) ? await state.answer(request) : storyReply(request), model: 'mock' }));
    const writers = () => server.model.requests.filter(isWriter);
    return { server, images, writers, state };
}

function saveProfiles(server, ids) {
    const file = path.join(server.accountRoot, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
    settings.extension_settings.connectionManager.profiles = ids.map(id => ({ id, name: `Profile ${id}`, api: 'openai', model: `mock-${id}` }));
    fs.writeFileSync(file, JSON.stringify(settings));
}

async function patchSettings(server, patch) {
    const { revision } = (await call(server, 'GET', '/settings')).data;
    const put = await call(server, 'PUT', '/settings', { revision, patch });
    assert.equal(put.status, 200, JSON.stringify(put.data));
    return put.data;
}

async function begin(server, extra = {}) {
    const made = await call(server, 'POST', '/begin', { ...BEGIN, ...extra });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    await testing.idle();
    return made.data.campaignId;
}

async function until(check, message) {
    for (let round = 0; round < 1000; round += 1) {
        const value = await check();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    return assert.fail(message);
}

const jobsOf = async (server, campaign = '') => (await call(server, 'GET', `/workshop/jobs${campaign ? `?campaign=${campaign}` : ''}`)).data;
const settle = (server, campaign = '') => until(async () => {
    const data = await jobsOf(server, campaign);
    return data.pending ? null : data;
}, 'the pictures never finished');

async function generate(server, body) {
    const sent = await call(server, 'POST', '/workshop/generate', { target: MIRA, expressions: ['neutral'], ...body });
    assert.equal(sent.status, 202, JSON.stringify(sent.data));
    return sent.data;
}

// The Workshop list counts sprites only, so a scene picture is followed in the campaign's own queue.
const scenesDone = (server, id) => until(async () => {
    const { data } = await call(server, 'GET', `/campaigns/${id}/assets/jobs`);
    return data.pendingCount === 0 ? data : null;
}, 'the scene picture never finished');

async function drawScene(server, id, extra = {}) {
    const sent = await call(server, 'POST', `/campaigns/${id}/assets/generate`, { kind: 'background', slot: 'scene', backgroundJob: true, ...extra });
    assert.ok([200, 201, 202].includes(sent.status), JSON.stringify(sent.data));
    return scenesDone(server, id);
}

/** Every name an image model could paint into this campaign's picture. */
function titlesOf(server, id) {
    const { dir, state, campaign } = loadCampaign(server.root, id);
    const world = readWorld(dir);
    const here = world.sealed.locations.find(place => place.id === state.scene.location);
    return [here?.name, state.scene.title, world.public?.title, campaign.title].filter(name => /\s/.test(String(name ?? '')));
}

function assertNoTitles(prompt, names) {
    assert.ok(names.length > 0, 'the story has names to look for');
    for (const name of names) assert.ok(!prompt.toLowerCase().includes(name.toLowerCase()), `'${name}' is not in: ${prompt}`);
}

test('the wording helpers take names, painted words and speech out and leave plain words alone', () => {
    const names = { places: [{ name: 'The Lamplit Tally Hall', tags: ['indoors'] }, { name: 'Harbour', tags: [] }], titles: ['Wrong Turn to Sumeru City', 'Emberfall'] };
    assert.equal(visiblePlace('The Lamplit Tally Hall', ['indoors']), 'a hall, indoors');
    assert.equal(withoutTitles('Rain on the lamplit tally hall in Wrong Turn to Sumeru City.', names), 'Rain on the hall in this scene.');
    assert.equal(withoutTitles('soft light at dusk over the harbour', names), 'soft light at dusk over the harbour');
    assert.equal(withoutTitles('soft light over emberfall', names), 'soft light over this scene');
    assert.equal(withoutLettering('a wooden sign reading "Open late", warm light'), 'a wooden sign, warm light');
    assert.equal(withoutLettering('a wooden sign reading OPEN, warm light'), 'a wooden sign, warm light');
    assert.ok(!withoutSpeech('She hugs him close by the fire and says "Welcome home."').includes('Welcome'));
});

test('a one-word title keeps ordinary lower-case uses in both picture prompts', () => {
    const brief = {
        names: { titles: ['Emberfall', 'Rain', 'Framed'] },
        setting: 'Heavy rain falls between the pillars.',
        sentence: 'The path is framed by pillars.',
    };
    const result = picturePrompt.validate({
        prompt: 'Emberfall: heavy rain falls on a path framed by pillars, Rain, Framed.',
        negative: 'emberfall, harsh rain, framed by pillars',
    }, { brief });
    assert.ok(result.ok);
    assert.equal(result.value.prompt, 'this scene: heavy rain falls on a path framed by pillars, this scene, this scene.');
    assert.equal(result.value.negative, 'this scene, harsh rain, framed by pillars');
    assert.equal(withoutTitles('low clouds over emberfall', brief.names, 'Emberfall lies ahead.'), 'low clouds over this scene');
});

test('picture prompts keep ordinary compound places and strip actual Kamige names across case variants', () => {
    const names = {
        places: ['Last Tram Stop', 'Harbour Wall', 'Marchpane’s Bakery', 'Pennywick'].map(name => ({ name, tags: ['garden'] })),
        titles: ['Kneading You', 'The Dark Light', 'Before the Bread'],
    };
    const description = 'Two friends at the last tram stop, with a low harbour wall behind them';
    assert.equal(withoutTitles(description, names), description);
    const result = picturePrompt.validate({
        prompt: `${description}, a sign reading OPEN. At LAST-TRAM-STOP, beside Harbour Wall, near marchpane's bakery in PENNYWICK. Kneading_You, the dark light, BEFORE THE BREAD.`,
        negative: 'fog, a low harbour wall, Marchpane’s BAKERY, pennywick, a label reading CLOSED',
    }, { brief: { names } });
    assert.ok(result.ok);
    assert.ok(result.value.prompt.startsWith(`${description}, a sign.`));
    assertNoTitles(result.value.prompt.slice(description.length), [
        'last-tram-stop', 'harbour wall', 'marchpane\'s bakery', 'pennywick', 'kneading_you', 'dark light', 'before the bread', 'OPEN',
    ]);
    assert.equal(result.value.negative, 'fog, a low harbour wall, the bakery, the garden, a label');
});

test('the role sits beside the others, follows the Storyteller by default and keeps its own chain apart', () => {
    assert.ok(SPECIALIST_ROLE_IDS.includes('picturePrompts'));
    assert.equal(roleForModuleId('picture-prompt'), 'picturePrompts');
    const story = { narrator: { kind: 'profile', profileId: 'story' }, narratorFallbacks: [{ kind: 'profile', profileId: 'story-2' }] };
    const inherited = expandRoleChoices('picturePrompts', { ...story, picturePrompts: { primary: { kind: 'story' }, fallbacks: [] } });
    assert.deepEqual(inherited.choices.map(choice => choice.profileId), ['story', 'story-2']);
    const own = expandRoleChoices('picturePrompts', { ...story, picturePrompts: { primary: { kind: 'profile', profileId: 'art' }, fallbacks: [{ kind: 'profile', profileId: 'art-2' }] } });
    assert.deepEqual(own.choices.map(choice => choice.profileId), ['art', 'art-2']);
});

test('the prompt style follows Quick Image Gen only where the player chose one', () => {
    assert.equal(promptStyle({ llmPromptStyle: 'tags', useLLMPrompt: false }), null, 'the untouched default is not a choice');
    assert.deepEqual(promptStyle({ llmPromptStyle: 'tags', useLLMPrompt: true }), { kind: 'tags' });
    assert.deepEqual(promptStyle({ llmPromptStyle: 'natural' }), { kind: 'natural' });
    assert.deepEqual(promptStyle({ llmPromptStyle: 'custom', llmCustomInstruction: 'Oil paint. {{scene}}' }), { kind: 'custom', text: 'Oil paint.' });
});

test('scene background: neither path sends a place, scene or story name, and both forbid lettering', async t => {
    const { server, images, writers, state } = await setup(t);
    const id = await begin(server);
    const names = titlesOf(server, id);
    const { dir } = loadCampaign(server.root, id);
    const world = readWorld(dir);
    world.public.title = 'Emberfall';
    fs.writeFileSync(path.join(dir, 'world.json'), JSON.stringify(world));
    names.push('Emberfall');
    state.answer = request => written(request, {
        prompt: `${WRITTEN}, ${names.join(', ').toLowerCase()}, a sign reading OPEN`,
        negative: 'blur, emberfall, a label reading CLOSED',
    });
    const cue = 'paint the words "Lantern Night" on a banner';
    await drawScene(server, id, { styleNote: cue });
    assert.equal(writers().length, 1, 'one text request for one picture');
    assert.ok(names.some(name => textOf(writers()[0]).includes(name)), 'the writer may read the names');
    assert.match(textOf(writers()[0]), /Image service: .*pixai/i);
    assert.ok(images[0].prompt.includes('WRITTEN-WORDS'));

    state.answer = () => 'I would rather not.';
    await drawScene(server, id, { styleNote: cue });
    assert.ok(!images[1].prompt.includes('WRITTEN-WORDS'), 'the standard prompt is used');
    for (const { prompt, negative } of images) {
        assertNoTitles(prompt, names);
        assertNoTitles(negative, names);
        assert.doesNotMatch(prompt, /\bOPEN\b/);
        assert.doesNotMatch(negative, /\bCLOSED\b/);
        assert.ok(prompt.includes(LETTERING_LINE));
        assert.ok(prompt.includes(cue), 'the player\'s own cue stays word for word, even when it asks for text');
        assert.match(negative, /lettering/);
        assert.match(negative, /QIG-NEGATIVE-SENTINEL/);
    }
});

test('campaign sprites share the frozen look with both models without sharing unselected Scenario Notes', async t => {
    const { server, images, writers, state } = await setup(t);
    const avatar = 'picture-privacy.png';
    const file = path.join(server.accountRoot, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
    settings.power_user ??= {};
    settings.power_user.personas = { [avatar]: 'Pip' };
    settings.power_user.persona_descriptions = { [avatar]: {
        description: 'Pip wears a blue raincoat.',
        appendices: [{ id: 'secret-note', name: 'Sealed Instructions', description: 'Pip hid the key under the counter.' }],
    } };
    fs.writeFileSync(file, JSON.stringify(settings));
    server.directories.avatars = path.join(server.accountRoot, 'User Avatars');
    fs.mkdirSync(server.directories.avatars, { recursive: true });
    fs.writeFileSync(path.join(server.directories.avatars, avatar), PNG);
    const campaignId = await begin(server, { persona: { id: avatar, noteIds: ['secret-note'] } });
    const frozen = readPersona(loadCampaign(server.root, campaignId).dir);
    assert.match(frozen.card.text, /hid the key under the counter/, 'the selected Note is still part of the story');
    const body = { campaignId, target: { base: 'pc' } };
    await generate(server, body);
    await settle(server, campaignId);
    state.answer = () => 'not JSON';
    await generate(server, { ...body, expressions: ['grim'] });
    await settle(server, campaignId);
    assert.equal(images.length, 2);
    assert.match(images[0].prompt, /WRITTEN-WORDS/);
    assert.match(images[1].prompt, /blue raincoat/);
    assert.equal(writers().length, 2);
    for (const prompt of [...writers().map(textOf), ...images.map(image => image.prompt)]) {
        assert.doesNotMatch(prompt, /Sealed Instructions|hid the key under the counter/);
    }
    assert.match(textOf(writers()[0]), /blue raincoat/);
});

test('story picture: the finished words of both paths carry no title, no speech and the lettering rule', () => {
    const args = {
        campaign: { title: 'Wrong Turn to Sumeru City', frozen: {} },
        world: { public: { title: 'Wrong Turn to Sumeru City' }, sealed: { locations: [{ id: 'hall', name: 'The Lamplit Tally Hall', tags: ['indoors'] }] } },
        state: { scene: { location: 'hall', title: 'The Long Count' } },
        genre: 'high-fantasy',
        moment: { sentence: 'In The Lamplit Tally Hall Mira hugs Pip close and says "Never again."', who: [{ name: 'Mira', look: 'silver hair' }] },
        locationName: 'The Lamplit Tally Hall',
        sceneTitle: 'The Long Count',
    };
    const standard = buildMomentPrompt(args);
    const model = buildMomentPrompt({ ...args, draft: { positive: WRITTEN, negative: '', looks: [{ name: 'Mira', text: LOOK }] } });
    const background = buildSceneBackgroundPrompt(args);
    for (const { prompt } of [standard, model, background]) {
        assertNoTitles(prompt, ['Lamplit Tally Hall', 'Wrong Turn to Sumeru City', 'The Long Count']);
        assert.ok(!prompt.includes('Never again'));
        assert.ok(prompt.includes(LETTERING_LINE));
    }
    assert.ok(model.prompt.includes(LOOK), 'the settled look is added by the server');
});

test('a face set costs one request, shares one look, and a later picture reuses it word for word', async t => {
    const { server, images, writers } = await setup(t);
    await generate(server, { expressions: ['neutral', 'grim', 'laughing'], details: 'completely sfw, long travelling coat' });
    await settle(server);
    assert.equal(images.length, 3);
    assert.equal(writers().length, 1);
    const sent = textOf(writers()[0]);
    assert.ok(sent.includes('Mira is a lantern-keeper with silver hair'), 'the writer always gets the appearance notes');
    assert.ok(!sent.includes('mira.png'), 'no file name is sent');
    assert.ok(!sent.includes('Quiet and stubborn'), 'personality is not a look');
    for (const { prompt } of images) {
        assert.ok(prompt.includes(LOOK));
        assert.ok(prompt.includes('completely sfw, long travelling coat'));
        assert.ok(prompt.includes(LETTERING_LINE));
    }
    assert.ok(images.some(image => image.prompt.includes('a grim stare')));

    await generate(server, { expressions: ['grim'] });
    await settle(server);
    assert.equal(writers().length, 2, 'a redraw asks once');
    assert.match(textOf(writers()[1]), /look already settled/);
    assert.ok(images.at(-1).prompt.includes(LOOK));
});

test('the chosen model is asked first, then each backup once, and the picture is still drawn when all fail', async t => {
    const { server, images, writers, state } = await setup(t);
    saveProfiles(server, ['art', 'art-2']);
    const saved = await patchSettings(server, { picturePrompts: { primary: { kind: 'profile', profileId: 'art' }, fallbacks: [{ kind: 'profile', profileId: 'art-2' }] } });
    assert.equal(saved.values.picturePrompts.primary.profileId, 'art');
    state.answer = request => {
        if (request.binding.profileId === 'art') throw new Error('HTTP 429 rate limit');
        return written(request);
    };
    await generate(server, {});
    let jobs = await settle(server);
    assert.deepEqual(writers().map(request => request.binding.profileId), ['art', 'art-2']);
    assert.ok(images[0].prompt.includes('WRITTEN-WORDS'));
    assert.equal(jobs.jobs.find(job => job.status === 'done').note ?? '', '');

    state.answer = () => { throw new Error('HTTP 503 model asleep'); };
    await generate(server, { expressions: ['grim'] });
    jobs = await settle(server);
    assert.equal(writers().length, 4, 'one request per model, no second tries');
    assert.equal(images.length, 2, 'the picture is not lost');
    assert.ok(!images[1].prompt.includes('WRITTEN-WORDS'));
    assert.match(jobs.jobs.find(job => job.note)?.note ?? '', /^Picture prompts could not answer \(.+\), so the standard prompt was used\.$/);
});

test('Review first shows the written words, an approved prompt is sent word for word, and a failure says why', async t => {
    const { server, images, writers, state } = await setup(t);
    const review = await call(server, 'POST', '/workshop/preview', { target: MIRA, expressions: ['neutral'], mode: 'draft', requestId: 'review-1' });
    assert.equal(review.status, 200, JSON.stringify(review.data));
    assert.ok(review.data.faces[0].prompt.includes('WRITTEN-WORDS'));
    assert.ok(review.data.draft.label);
    assert.equal(images.length, 0, 'a review draws nothing');
    const prompts = { neutral: { prompt: 'MY OWN WORDS with a sign reading "Hello"', negative: 'my own negative' } };
    await generate(server, { prompts, requestId: 'draw-1' });
    await settle(server);
    assert.equal(images[0].prompt, prompts.neutral.prompt);
    assert.equal(images[0].negative, prompts.neutral.negative);
    assert.equal(writers().length, 1, 'approved words cost no second request');

    state.answer = () => 'No.';
    const failed = await call(server, 'POST', '/workshop/preview', { target: MIRA, expressions: ['grim'], mode: 'draft', requestId: 'review-2' });
    assert.equal(failed.status, 200, JSON.stringify(failed.data));
    assert.equal(failed.data.draft, null);
    assert.match(failed.data.note, /standard prompt was used/);
    assert.ok(failed.data.faces[0].prompt.includes(LETTERING_LINE));
});

test('Retry reuses words already written and asks again only after a failed answer', async () => {
    const brief = { people: [], faces: [] };
    const make = () => ({ brief, promptSpec: { prompt: 'standard', fit: {} }, compose: draft => ({ prompt: draft.positive, fit: {} }) });
    const holder = {};
    let asked = 0;
    const answers = [{ standard: 'it took too long' }, { value: { prompt: WRITTEN }, model: 'm', usage: { requests: 1, tokensIn: 5, tokensOut: 6 } }];
    const ask = async () => answers[Math.min(asked++, 1)];
    const first = make();
    assert.match(await applyWrittenPrompt({ prepared: first, ask, holder }), /it took too long/);
    assert.equal(first.promptSpec.prompt, 'standard');
    forgetFailedAnswer(holder);
    const second = make();
    assert.equal(await applyWrittenPrompt({ prepared: second, ask, holder }), '');
    assert.deepEqual(second.writer, { model: 'm', requests: 1, tokensIn: 5, tokensOut: 6 });
    forgetFailedAnswer(holder);
    const third = make();
    await applyWrittenPrompt({ prepared: third, ask, holder });
    assert.equal(asked, 2, 'written words are kept for the retry');
    assert.equal(third.writer.requests, 0);
});

test('a stopped picture stops its writer, and a changed look is never mistaken for the old one', async () => {
    const controller = new AbortController();
    const prepared = { brief: { people: [] }, promptSpec: { prompt: 'standard', fit: {} }, compose: () => assert.fail('nothing is composed') };
    const ask = async () => { controller.abort(); return { standard: 'late' }; };
    await assert.rejects(applyWrittenPrompt({ prepared, ask, signal: controller.signal }), { code: 'aborted' });
    assert.notEqual(lookKey('Mira', 'silver hair'), lookKey('Mira', 'red hair'));
    const draft = draftFrom({ people: [{ name: 'Mira', key: 'k', source: 'silver hair', saved: LOOK }] }, { prompt: WRITTEN, looks: { Mira: 'another look' } });
    assert.equal(draft.look, LOOK, 'a settled look wins over a new one');
});

test('a turn finishes while the picture writer is still waiting', async t => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    t.after(() => release());
    const { server, images, writers } = await setup(t, { answer: async request => { await gate; return written(request); } });
    const id = await begin(server);
    const sent = await call(server, 'POST', `/campaigns/${id}/assets/generate`, { kind: 'background', slot: 'scene', backgroundJob: true });
    assert.ok(sent.status < 300, JSON.stringify(sent.data));
    await until(() => writers().length === 1, 'the writer was asked');
    const before = (await call(server, 'GET', `/campaigns/${id}`)).data.state;
    const card = before.choices.offered.find(choice => choice.risk !== 'deadly') ?? before.choices.offered[0];
    const played = await call(server, 'POST', `/campaigns/${id}/choose`, { seq: before.seq, choiceId: card.id });
    assert.equal(played.status, 202, JSON.stringify(played.data));
    await until(async () => {
        const { state } = (await call(server, 'GET', `/campaigns/${id}`)).data;
        return state.seq > before.seq && state.phase !== 'narrating';
    }, 'the turn waited for the picture writer');
    assert.equal(images.length, 0, 'the writer was still waiting when the turn ended');
    release();
    await scenesDone(server, id);
    assert.equal(images.length, 1);
});

test('a scene picture finished after the hero moved on is kept for the place it was ordered for', async t => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    t.after(() => release());
    const { server, images, writers } = await setup(t, { answer: async request => { await gate; return written(request); } });
    const id = await begin(server);
    const sent = await call(server, 'POST', `/campaigns/${id}/assets/generate`, { kind: 'background', slot: 'scene', backgroundJob: true });
    assert.ok(sent.status < 300, JSON.stringify(sent.data));
    await until(() => writers().length === 1, 'the writer was asked');
    const { state, campaign } = loadCampaign(server.root, id);
    const ordered = state.scene.location;
    assert.notEqual(ordered, 'harbour-office');
    commitEvents(server.root, id, state, [{ type: 'scene.updated', turn: state.turn, data: { scene: { location: 'harbour-office' } } }], { campaign });
    release();
    await scenesDone(server, id);
    assert.equal(images.length, 1);
    const moved = (await call(server, 'GET', `/campaigns/${id}`)).data;
    const kept = moved.art.assignedSlots[`location:${ordered}`];
    assert.ok(kept?.url, 'the first place keeps its picture');
    assert.equal(moved.state.scene.location, 'harbour-office');
    assert.equal(moved.art.assignedSlots.scene, undefined);
    assert.notEqual(moved.art.sceneBg, kept.url, 'the new place does not show it');

    const later = loadCampaign(server.root, id);
    commitEvents(server.root, id, later.state, [{ type: 'scene.updated', turn: later.state.turn, data: { scene: { location: ordered } } }], { campaign: later.campaign });
    assert.equal((await call(server, 'GET', `/campaigns/${id}`)).data.art.sceneBg, kept.url, 'it shows again on the way back');
});

for (const fallback of [false, true]) {
    test(`campaign NPC pose reaches the image service with ${fallback ? 'the fallback' : 'a rewritten'} prompt`, async t => {
        const { server, images, writers, state } = await setup(t);
        saveProfiles(server, ['art']);
        await patchSettings(server, { picturePrompts: { primary: { kind: 'profile', profileId: 'art' }, fallbacks: [] } });
        const id = await begin(server);
        const loaded = loadCampaign(server.root, id);
        commitEvents(server.root, id, loaded.state, [{
            type: 'npc.introduced', turn: loaded.state.turn,
            data: { id: 'chephren', name: 'Chephren', implicit: true },
        }], { campaign: loaded.campaign });
        const target = (await call(server, 'GET', `/workshop?campaign=${id}`)).data.groups
            .flatMap(group => group.people).find(person => person.base === 'cast:chephren');
        assert.ok(target);
        if (fallback) state.answer = () => { throw new Error('HTTP 503 model asleep'); };

        await generate(server, { campaignId: id, target });
        const jobs = await settle(server, id);
        assert.deepEqual(writers().map(request => request.binding.profileId), ['art']);
        assert.equal(images.length, 1);
        assert.equal(images[0].prompt.includes(WRITTEN), !fallback);
        assert.ok(images[0].prompt.includes(NPC_SPRITE_POSE_LINE));
        assert.match(images[0].prompt, /head to (?:toe|boots)|head-to-(?:toe|boots)/i);
        assert.ok(jobs.jobs.some(job => job.status === 'done'));
    });
}

test('secrets of story people never reach the writer or the image service', async t => {
    const { server, images, writers } = await setup(t);
    const id = await begin(server);
    const world = readWorld(loadCampaign(server.root, id).dir);
    const secrets = (world.sealed.cast ?? []).map(person => person.secret).filter(Boolean);
    assert.ok(secrets.length > 0, 'the story has secrets to look for');
    const people = (await call(server, 'GET', `/workshop?campaign=${id}`)).data.groups.flatMap(group => group.people).filter(person => /^(?:cast|party):/.test(person.base ?? ''));
    assert.ok(people.length > 0, 'the story has people to draw');
    for (const target of people.slice(0, 3)) {
        await generate(server, { campaignId: id, target });
        await settle(server, id);
    }
    const sent = [...writers().map(textOf), ...images.map(image => image.prompt)].join('\n');
    for (const secret of secrets) assert.ok(!sent.includes(secret), `kept: ${secret}`);
});

test('offline play draws with the standard prompt, asks no model and shows no note', async t => {
    const { server, images, writers } = await setup(t);
    await patchSettings(server, { narrator: { kind: 'none' } });
    await generate(server, {});
    const jobs = await settle(server);
    assert.equal(images.length, 1);
    assert.equal(writers().length, 0);
    assert.ok(images[0].prompt.includes(LETTERING_LINE));
    assert.ok(!jobs.jobs.some(job => job.note));
});
