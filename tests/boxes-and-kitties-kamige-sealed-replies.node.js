// A sealed surprise kamige: nothing that lies ahead may stand in any reply the server sends, on any route.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { storyIdOf, storyIds } from '../src/boxes-and-kitties/art/story-art.js';
import { loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { buildDir } from '../src/boxes-and-kitties/store/paths.js';
import { requireBuild } from '../src/boxes-and-kitties/store/builds.js';
import { KAMIGE_TABLES } from '../src/boxes-and-kitties/rules/tables/kamige-v1.js';
import { BUILD_ROUTE_TABLE } from '../src/endpoints/boxes-and-kitties-builds.js';
import { ROUTE_TABLE } from '../src/endpoints/boxes-and-kitties.js';
import { settled, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { chapterOfferId, evidenceFor, nextCard } from './boxes-and-kitties-kamige-fixture.js';
import { openRun } from './boxes-and-kitties-kamige-stored.js';
import { requestId } from './boxes-and-kitties-kamige-tellings.js';
import { writeAnything } from './boxes-and-kitties-kamige-writer.js';

/** One picture of every bundled story. A surprise kamige has none of its own. */
const OTHER_STORIES = Object.values(JSON.parse(fs.readFileSync(new URL('../src/boxes-and-kitties/art/story-pictures.json', import.meta.url), 'utf8')).stories).map(story => story.cgs[0].id);
const MARK = /Zq\d+z/g;

/** Routes that serve the account, the app's own files or a character card, and are never asked about one story. */
const NOT_ABOUT_A_STORY = /^builds (?:GET \/card-source|POST \/from-card)$|^\w+ \/(rules|settings|art\/|assets\/|audio\/(?!jobs)|voices|voice\/|spotify|lorebooks|web-search|ui|gms|avatar-thumbnail|personas|persona|notes|genres|chatroom-styles|chatroom-style|cast-library|cast-selections|library\/|setup\/)/;

/** Where every marked sentence lives in the build: 'part.path', with the things that have an id called by it. */
function placesOf(parts) {
    const places = new Map();
    const walk = (value, at) => {
        if (typeof value === 'string') for (const mark of value.match(MARK) ?? []) places.set(mark, [...(places.get(mark) ?? []), at]);
        else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) walk(item, `${at}.${Array.isArray(value) && item?.id ? item.id : key}`);
    };
    for (const [part, record] of Object.entries(parts)) walk(record.value, part);
    return places;
}

/** One surprise kamige, taken from the draw to the Album and out again, with every reply kept. */
async function walk(t, script) {
    const server = await startServer(t);
    let marks = 0;
    writeAnything(server, () => `Zq${++marks}z`);
    server.model.answers.set(null, '@narrate: Rain taps at the shutters while you think it over.');
    const told = { replies: [], visited: new Set(), server };
    const ids = {};

    /** Asks one route of the table, whatever it answers, and keeps the reply with what the game had shown by then. */
    async function ask(entry, body, { query = '', params = {}, builds = false } = {}) {
        const [method, path] = entry.split(' ');
        told.visited.add(`${builds ? 'builds ' : ''}${entry}`);
        const real = `${builds ? '/builds' : ''}${path === '/' ? '' : path}`.replace(/:(\w+)/g, (whole, name) => params[name] ?? 'nothing-here');
        const answer = await fetch(`${server.url}${real}${query}`, {
            method, ...(method === 'GET' ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) }),
        });
        let text;
        if (path.endsWith('/stream')) {
            const reader = answer.body.getReader();
            text = Buffer.from((await reader.read()).value ?? []).toString();
            await reader.cancel();
        } else text = await answer.text();
        if (ids.campaign) {
            try {
                told.run = openRun(server, ids.campaign).state;
            } catch {
                // The finished game has gone to the archive, so the last look at it counts.
                if (told.run) told.run = { ...told.run, status: 'over' };
            }
        }
        const { run } = told;
        let data = null;
        try {
            data = JSON.parse(text);
        } catch { /* a picture, a stream or a text file */ }
        told.replies.push({ at: `${builds ? 'builds ' : ''}${entry}${query}`, status: answer.status, text, run: run ? structuredClone(run) : null });
        const headers = Object.fromEntries(answer.headers);
        delete headers.date;
        return { status: answer.status, data, text, headers };
    }
    const maker = (entry, body, options = {}) => ask(entry, body, { params: { id: ids.build, ...options.params }, ...options, builds: true });
    const game = (entry, body, options = {}) => ask(entry, body, { params: { id: ids.campaign, ...options.params }, ...options });
    const good = answer => {
        assert.ok(answer.status < 300, `${told.replies.at(-1).at}: ${answer.status} ${told.replies.at(-1).text.slice(0, 400)}`);
        return answer.data;
    };
    const refused = answer => assert.ok(answer.status >= 400, `${told.replies.at(-1).at} is refused`);
    const revision = () => requireBuild(server.root, ids.build).build.revision;

    return { server, told, ids, ask, maker, game, good, refused, revision, script };
}

/** The kamige is drawn, fails once, is written, saved, copied, kept and refused things. */
async function make({ server, told, ids, ask, maker, good, refused, revision, script }) {
    const drawn = good(await ask('POST /', { kind: 'kamige', origin: 'surprise', sealed: true, brief: { genres: ['cosy-mystery'], kamige: { focus: 'both', script } } }, { builds: true }));
    ids.build = drawn.build.id;
    // The first try breaks off half way, with a reply that quotes the story and an error that does too.
    const write = server.model.answers.get('build-talks');
    server.model.answers.set('build-talks', async request => ({ text: `${(await write(request)).text.slice(0, 900)} and then Zq999999z broke off`, model: 'mock' }));
    const early = server.model.answers.get('build-endings');
    server.model.answers.set('build-endings', () => { throw new Error('Zq999998z was too long for this connection'); });
    good(await maker('POST /:id/estimate', { action: 'write' }));
    const first = good(await maker('POST /:id/run', { revision: revision(), action: 'write', finish: true }));
    good(await maker('GET /:id/job'));
    const failed = await settled(server, first.generation.operationId);
    assert.ok(failed.result.failed.length, 'the first try leaves something unwritten');
    server.model.answers.set('build-talks', write);
    server.model.answers.set('build-endings', early);
    good(await maker('GET /:id/job'));
    good(await ask('GET /generations', null, { query: `?buildId=${ids.build}` }));
    good(await ask('GET /generations/:id', null, { params: { id: first.generation.operationId } }));
    refused(await ask('POST /drafts', { buildId: ids.build }));
    const again = await ask('POST /generations/:id/retry', {}, { params: { id: first.generation.operationId } });
    let ticket = again.data?.generation ?? again.data;
    if (again.status >= 300) ticket = good(await maker('POST /:id/run', { revision: revision(), action: 'write', finish: true })).generation;
    let done = await settled(server, ticket.operationId);
    if (done.result.failed.length) done = await settled(server, good(await maker('POST /:id/run', { revision: revision(), action: 'write', finish: true })).generation.operationId);
    assert.deepEqual([done.status, done.result.failed], ['completed', []], JSON.stringify(done));
    good(await ask('GET /generations/:id', null, { params: { id: ticket.operationId } }));
    await ask('POST /generations/:id/stop', {}, { params: { id: ticket.operationId } });
    await ask('POST /generations/stop-by-submission', { kind: 'build', submission: 'nothing-here' });
    good(await maker('GET /:id/job'));

    good(await ask('GET /', null, { builds: true, query: '?kind=kamige' }));
    good(await maker('GET /:id'));
    const { brief } = good(await maker('GET /:id')).build;
    good(await maker('PUT /:id', { revision: revision(), brief: { ...brief, text: 'More rain, please.' } }));
    refused(await maker('PUT /:id', { revision: revision(), title: 'Mine now' }));
    refused(await maker('PUT /:id', { revision: revision(), parts: { finale: { value: null } } }));
    refused(await maker('POST /:id/frame', { revision: revision() }));
    refused(await maker('POST /:id/run', { revision: revision(), action: 'review' }));
    good(await maker('POST /:id/versions', { name: 'Before anything' }));
    const { versions } = good(await maker('GET /:id/versions'));
    good(await maker('GET /:id/source'));
    good(await maker('POST /:id/versions/:n/restore', { revision: revision() }, { params: { id: ids.build, n: versions[0].n } }));
    for (const { n } of good(await maker('GET /:id/versions')).versions) good(await maker('DELETE /:id/versions/:n', {}, { params: { id: ids.build, n } }));
    await maker('POST /:id/proposals/:proposalId/accept', { revision: revision() });
    await maker('DELETE /:id/proposals/:proposalId', { revision: revision() });
    good(await maker('POST /:id/keep', {}));
    refused(await maker('POST /:id/copy', { as: 'kamige' }));
    // A plain copy stays sealed, so it is broken here: the check that refuses to play it must not say what is wrong with it.
    const copy = good(await maker('POST /:id/copy', {})).build.id;
    assert.equal(requireBuild(server.root, copy).build.sealed, true);
    await breakIt(server, copy);
    good(await maker('GET /:id', null, { params: { id: copy } }));
    refused(await ask('POST /drafts', { buildId: copy }));
    good(await maker('DELETE /:id', {}, { params: { id: copy } }));
    // The file is the one place that holds all of it, and an opened copy is made to be read: neither is kept as a reply here.
    for (const entry of ['GET /:id/export', 'POST /:id/copy']) {
        const from = told.replies.length;
        const answer = good(await maker(entry, entry.startsWith('GET') ? null : { open: true }));
        assert.match(told.replies.at(-1).text, /Zq\d+z/);
        told.replies.length = from;
        if (entry.startsWith('GET')) {
            // A file somebody changed is taken in with a note, and the note does not say what stands in it.
            const changed = structuredClone(answer);
            changed.parts.endings.value[0].when = { all: [{ fact: 'Zq999997z', op: 'nonsense' }] };
            const odd = good(await ask('POST /import', changed, { builds: true }));
            good(await maker('DELETE /:id', {}, { params: { id: odd.build.id } }));
            const other = good(await ask('POST /import', answer, { builds: true }));
            good(await maker('DELETE /:id', {}, { params: { id: other.build.id } }));
        } else good(await maker('DELETE /:id', {}, { params: { id: answer.build.id } }));
    }
    told.places = placesOf(requireBuild(server.root, ids.build).build.parts);
    const { testimonies, deductions } = requireBuild(server.root, ids.build).build.parts.testimonies.value;
    told.scenes = Object.fromEntries([...testimonies, ...deductions].map(({ id, scene }) => [id, scene]));
    assert.ok(told.places.size > 60, `${told.places.size} marked sentences`);
}

/** Rewrites a stored build past its checks, the way a damaged file or an older app could leave it. */
async function breakIt(server, id) {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const file = path.join(buildDir(server.root, id), 'build.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const { parts } = saved.data ?? saved;
    parts.endings.value[0].id = 'the-ending-nobody-knows';
    parts.endings.value[0].when = { all: [{ fact: 'fact-that-gives-it-away', op: 'known' }] };
    fs.writeFileSync(file, JSON.stringify(saved));
}

/** The kamige is set up, begun and played to its ending, with every other route asked at the start and again half way. */
async function play(steps) {
    const { server, told, ids, ask, game, good } = steps;
    told.before = told.replies.length;
    const { draft } = good(await ask('POST /drafts', { buildId: ids.build }));
    const setup = (entry, body, options = {}) => ask(entry, body, { params: { id: draft.id }, ...options });
    good(await setup('GET /drafts/:id'));
    const same = { revision: draft.revision };
    good(await setup('POST /drafts/:id/world', same));
    await setup('PUT /drafts/:id', { ...same, title: 'Mine now' });
    await setup('POST /drafts/:id/surprise', same);
    await setup('POST /drafts/:id/powers/compile', same);
    await setup('GET /drafts/:id/powers');
    await setup('PUT /drafts/:id/powers', { revision: 1 });
    await setup('POST /drafts/:id/sheet/draft', { revision: 1, persona: { kind: 'none' } });
    await setup('GET /drafts/:id/sheet');
    await setup('PUT /drafts/:id/sheet', { revision: 1 });
    const { scenario } = draft;
    const character = { name: 'Pip', archetype: 'scout' };
    steps.refused(await setup('POST /drafts/:id/begin', { revision: draft.revision, character }));
    const begun = good(await setup('POST /drafts/:id/begin', { revision: draft.revision, character, accept: true, tier: scenario.recommendedTier, length: scenario.length }));
    ids.campaign = begun.campaignId;
    told.first = openRun(server, ids.campaign).state;

    const settledGame = async () => {
        let lastAnswer = null;
        for (let tries = 0; tries < 200; tries++) {
            const answer = await game('GET /campaigns/:id');
            lastAnswer = answer;
            if ([404, 409].includes(answer.status)) return { status: 'over' };
            const { state } = good(answer);
            if (['awaiting-choice', 'awaiting-advance'].includes(state.phase) || !['active', 'ending'].includes(state.status)) return state;
            told.replies.pop();
            await new Promise(resolve => setTimeout(resolve, 15));
        }
        throw new Error(`the turn was never told: ${JSON.stringify({ st: lastAnswer?.status, phase: lastAnswer?.data?.state?.phase, notice: lastAnswer?.data?.storyteller?.notice, turn: lastAnswer?.data?.state?.turn })}`);
    };
    let state = await settledGame();
    await everyRoute(steps, state);
    state = await settledGame();
    for (let turn = 0; state.status === 'active' && turn < 300; turn++) {
        const run = openRun(server, ids.campaign);
        const evidence = evidenceFor(run.state, run.world);
        const body = { seq: run.state.seq };
        if (evidence) good(await game('POST /campaigns/:id/present', { ...body, requestId: requestId(), ...evidence }));
        else if (state.phase === 'awaiting-advance') good(await game('POST /campaigns/:id/advance', { ...body, advanceId: chapterOfferId(run.state), rest: 2 }));
        else good(await game('POST /campaigns/:id/choose', { ...body, choiceId: nextCard(run.state, run.world, cards => cards[0]).id }));
        state = await settledGame();
        if (turn === 12 && state.status === 'active') {
            await everyRoute(steps, state);
            state = await settledGame();
            good(await game('POST /campaigns/:id/save', { seq: state.seq, requestId: requestId(), confirm: true, slot: '1' }));
            good(await game('GET /campaigns/:id/saves'));
            ids.campaign = good(await game('POST /campaigns/:id/load', { slot: '1', currentId: ids.campaign, currentSeq: state.seq, requestId: requestId(), confirm: true })).campaignId;
            state = await settledGame();
        }
    }
    assert.notEqual(state.status, 'active', 'the kamige reaches an ending');
    told.over = told.replies.length;
}

/** Every route of a game in progress, whatever it answers. A refusal is a reply too. */
async function everyRoute({ server, ids, ask, maker, game }, state) {
    const { seq } = state;
    const act = { seq, requestId: requestId() };
    for (const what of ['', '/portrait', '/turns', '/stream', '/battle', '/chatroom', '/assets', '/assets/jobs', '/saves', '/save', '/cast', '/look', '/colours', '/voices', '/audio']) await game(`GET /campaigns/:id${what}`);
    await game('GET /campaigns/:id/assets/:assetId');
    assert.ok(!storyIds().includes(storyIdOf(loadCampaign(server.root, ids.campaign).campaign)), 'no picture is drawn for a surprise');
    for (const query of ['', '?variant=phone-portrait']) {
        const story = picture => game('GET /campaigns/:id/story/:picture', null, { query, params: { id: ids.campaign, picture } });
        const madeUp = await story('cg-0000000000');
        assert.equal(madeUp.status, 404);
        for (const picture of OTHER_STORIES) assert.deepEqual(await story(picture), madeUp, picture);
    }
    await game('GET /campaigns/:id/cast/:guestId/portrait');
    await game('POST /campaigns/:id/present', { ...act, evidence: { fact: 'nothing-anybody-knows' } });
    await game('POST /campaigns/:id/hint', { ...act, puzzleId: 'nothing-here' });
    await game('POST /campaigns/:id/choose', { seq, choiceId: 'nothing-here' });
    await game('POST /campaigns/:id/say-check', { seq, say: 'Who took the money?' });
    await game('POST /campaigns/:id/item', { ...act, verb: 'use', itemKey: 'nothing-here' });
    await game('POST /campaigns/:id/trade', { ...act, action: 'buy' });
    await game('POST /campaigns/:id/opt-in', { ...act, kind: 'levels' });
    await game('POST /campaigns/:id/adventure', act);
    await game('POST /campaigns/:id/party', { seq, active: [] });
    const chat = { ...act, visit: 'nothing-here', person: 'nothing-here' };
    await game('POST /campaigns/:id/party-chat', { ...chat, text: 'Who did it?' });
    await game('POST /campaigns/:id/party-chat/answer', { ...chat, number: 1, action: 'retry' });
    await game('POST /campaigns/:id/power-upgrade', { seq, cardId: 'nothing-here', option: 'nothing-here' });
    await game('POST /campaigns/:id/advance', { seq, advanceId: 'nothing-here' });
    for (const what of ['reroll', 'resume', 'skip', 'battle/retry-narration', 'trading']) await game(`POST /campaigns/:id/${what}`, { seq });
    await game('POST /campaigns/:id/forfeit', { seq, confirm: 'no' });
    for (const what of ['retry-opening', 'retry-choices', 'skip-narration', 'story-summary/draft', 'story-summary', 'assets/generate', 'assets/upload', 'assets/assign', 'save', 'activate', 'remove']) await game(`POST /campaigns/:id/${what}`, {});
    await game('POST /campaigns/:id/assets/jobs/:jobId/cancel', {});
    await game('POST /campaigns/:id/assets/:assetId/cutout', {});
    await game('DELETE /campaigns/:id/assets/:assetId', {});
    await game('DELETE /campaigns/:id/saves/:slot', {});
    await game('PUT /campaigns/:id/chatroom', { revision: 0, enabled: true });
    await game('POST /campaigns/:id/chatroom/reply', { revision: 0, text: 'Who did it?' });
    await game('POST /campaigns/:id/chatroom/retry', { revision: 0 });
    await game('PATCH /campaigns/:id/assets/assign', {});
    await game('PUT /campaigns/:id/table', { seq, exactMeters: true });
    for (const what of ['cast/priority', 'look', 'colours', 'voices', 'audio']) await game(`PUT /campaigns/:id/${what}`, {});
    await game('POST /campaigns/:id/load', { slot: 'nothing-here' });
    await ask('GET /overview', null, { query: '?kind=kamige' });
    await ask('GET /generations', null, { query: `?campaignId=${ids.campaign}` });
    await ask('GET /audio/jobs');
    for (const what of ['cancel', 'discard', 'keep']) await ask(`POST /audio/jobs/:jobId/${what}`, {});
    await ask('GET /audio/jobs/:jobId/preview');
    await ask('GET /scenarios');
    for (const entry of ['GET /scenarios/:id', 'PUT /scenarios/:id', 'DELETE /scenarios/:id', 'POST /scenarios/:id/copy', 'GET /scenarios/:id/export']) await ask(entry, {}, { params: { id: ids.build } });
    for (const entry of ['POST /scenarios', 'POST /scenarios/import', 'POST /begin']) await ask(entry, { scenarioId: ids.build });
    await ask('GET /archive', null, { query: '?kind=kamige' });
    await ask('GET /kamige/album');
    await ask('GET /workshop', null, { query: `?campaign=${ids.campaign}` });
    await ask('GET /workshop/export', null, { query: `?campaign=${ids.campaign}` });
    await ask('GET /workshop/jobs', null, { query: `?campaign=${ids.campaign}` });
    for (const what of ['generate', 'preview', 'upload', 'clear', 'jobs/control', 'library']) await ask(`POST /workshop/${what}`, { campaign: ids.campaign });
    await maker('GET /:id');
    await ask('GET /', null, { builds: true, query: '?kind=kamige' });
}

/** The finished telling is read, told again and cleared away, and every place that remembers it is asked. */
async function lookBack({ told, ids, ask, maker, good }) {
    const { items: [ended] } = good(await ask('GET /archive', null, { query: '?kind=kamige' }));
    const params = { id: ended.id };
    told.ended = ended.ending.id;
    good(await ask('GET /archive/:id', null, { params }));
    for (const format of ['json', 'text']) await ask('GET /archive/:id/export', null, { params, query: `?format=${format}` });
    const { kamige: [album] } = good(await ask('GET /kamige/album'));
    await ask('GET /kamige/:id/album/:picture', null, { params: { id: album.id } });
    good(await ask('POST /kamige/:id/rebuild', { confirm: true }, { params: { id: album.id } }));
    await maker('POST /from-campaign/:campaignId', {}, { params: { campaignId: ended.id } });
    await maker('POST /from-draft/:draftId', {});
    good(await maker('GET /:id'));

    told.again = told.replies.length;
    const next = good(await ask('POST /archive/:id/restart', { from: 'beginning', requestId: requestId(), confirm: true }, { params }));
    ids.campaign = next.campaignId;
    good(await ask('GET /campaigns/:id', null, { params: { id: ids.campaign } }));
    await ask('DELETE /campaigns/:id', {}, { params: { id: ids.campaign } });
    await ask('POST /archive/:id/remove', { confirm: ended.title }, { params });
    await ask('DELETE /drafts/:id', {}, { params: { id: 'nothing-here' } });
    await ask('POST /kamige/:id/forget', { confirm: true }, { params: { id: album.id } });
}

const STAGES = KAMIGE_TABLES.stages.map(stage => stage.id);

/** Whether the player has come far enough for the sentence at this place of the build to stand in a reply. */
function reached(place, run, { over, ended, scenes }) {
    const [part, ...path] = place.split('.');
    const { kamige } = run;
    const past = kamige.past.map(scene => scene.id ?? scene);
    const met = scene => past.includes(scene) || kamige.scene?.id === scene;
    switch (part) {
        case 'scenes': return met(path[1]) && path[2] !== 'goal';
        case 'talks': return met(path[0]);
        case 'script': return path[0] === 'scenes' ? met(path[1]) : over && path[0] === 'earlyEndings';
        case 'testimonies': return met(scenes[path[1]]) && !/hint|results|answer/.test(place);
        // The last chapter shows its dangers as they come, and an ending is named once it is the one reached.
        case 'finale': return kamige.scene?.kind === 'finale' && (path[1] === 'text' || over);
        case 'endings': return path[0] === ended && (over || run.status !== 'active');
        case 'facts': return [...run.revealedFacts ?? [], ...kamige.carried?.facts ?? []].includes(path[0]);
        case 'bonds': {
            if (path[2] === 'routeType') return true;
            return path[2] === 'clues' && STAGES.indexOf(path[3]) <= STAGES.indexOf(kamige.bonds[path[1]]?.stage) + 1;
        }
        case 'cast': return path[1] === 'role';
        case 'keepsakes': return path[1] === 'about';
        case 'puzzles': return ['goal', 'skill', 'costly'].includes(path[1]);
        case 'routes': return path[2] === 'title' && kamige.route === path[1];
        default: return false;
    }
}

for (const script of ['live', 'ahead']) {
    describe(`A sealed surprise written ${script === 'live' ? 'as you play' : 'ahead'}`, () => {
        const closers = [];
        let steps;
        before(async () => {
            steps = await walk({ after: close => closers.push(close) }, script);
            await make(steps);
            await play(steps);
            await lookBack(steps);
        });
        after(async () => {
            for (const close of closers.reverse()) await close();
        });

        it('shows nothing of the story but its premise before it is played', () => {
            for (const { at, status, text } of steps.told.replies.slice(0, steps.told.before)) assert.deepEqual(text.match(MARK) ?? [], [], `${at} (${status})`);
        });

        it('shows only what the player has reached while it is played and afterwards', () => {
            const { told } = steps;
            const early = new Map();
            for (const [at, { at: route, text, run }] of told.replies.entries()) {
                if (at < told.before) continue;
                for (const mark of new Set(text.match(MARK) ?? [])) {
                    const places = told.places.get(mark) ?? ['nowhere'];
                    if (places.some(place => reached(place, run ?? told.first, { ...told, over: at >= told.over && at < told.again }))) continue;
                    const what = `${places.join(' | ')} in ${route}`;
                    if (!early.has(what)) early.set(what, `at ${(run ?? told.first).kamige.scene?.id}`);
                }
            }
            assert.deepEqual([...early], []);
        });

        it('asked every route that can speak of a story', () => {
            const all = [...ROUTE_TABLE, ...BUILD_ROUTE_TABLE.map(entry => `builds ${entry}`)];
            assert.deepEqual(all.filter(entry => !NOT_ABOUT_A_STORY.test(entry) && !steps.told.visited.has(entry)), []);
        });
    });
}
