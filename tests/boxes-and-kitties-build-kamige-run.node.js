// Drafting a whole kamige as one build job (milestone V11), against a scripted connection.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';
import { GM_SOURCE_SCHEMA, gmDir, readCard, writeGmPack } from '../src/boxes-and-kitties/gms.js';
import { castGuestIdForAvatar } from '../src/boxes-and-kitties/cast-library.js';

import { buildSkeleton, compileBuild } from '../src/boxes-and-kitties/builder/compile.js';
import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { namesOf } from '../src/boxes-and-kitties/builder/kamige-names.js';
import { kamigeSettings } from '../src/boxes-and-kitties/builder/kamige-parts.js';
import { valueHash } from '../src/boxes-and-kitties/builder/model.js';
import { kamigeCast, verifyInvitedCast } from '../src/boxes-and-kitties/builder/kamige-cast.js';
import { KAMIGE_WORD_PARTS, kamigeSteps, mergeKamigeStep, slotsFor } from '../src/boxes-and-kitties/modules/build-kamige.js';
import { exactFindings } from '../src/boxes-and-kitties/modules/build-kamige-check.js';
import { kamigePolishModule } from '../src/boxes-and-kitties/modules/build-polish.js';
import { hasAnyFaceGlyph, hasKaomoji, houseVoicePolicy } from '../src/boxes-and-kitties/prompts/house-voice.js';
import { GM_AVATAR_ID } from '../src/boxes-and-kitties/rules/gm-avatar.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { campaignDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { readCampaignMeta, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { requireBuild, updateBuild } from '../src/boxes-and-kitties/store/builds.js';
import { createCastSelection, deleteCastSelection, getCastSelection } from '../src/boxes-and-kitties/store/cast.js';
import { readDraftWorld } from '../src/boxes-and-kitties/store/drafts.js';
import { selectJobs } from '../src/jobs/store.js';
import { briefBlocks, kamigeRelationshipChecks } from '../src/boxes-and-kitties/modules/build-shared.js';
import { BUILD_COUNTS } from '../src/boxes-and-kitties/builder/model.js';
import { withoutRetiredWords } from '../src/boxes-and-kitties/builder/sealed.js';
import { completeBuild, makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { MIRA_TEXT, PART_VALUES, call, makeBuild, moduleOf, readBuild, run, settled, startServer, ticket } from './boxes-and-kitties-build-run-fixture.js';

// A campaign begun with the Game Master out of the story narrates its opening in the background, and that job's
// lore counter reads the server config, which the server process has set before any job runs.
setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const TOLD = buildFromKamige(JSON.parse(fs.readFileSync(new URL('../default/content/boxes-and-kitties/kamige/twelve-for-supper.json', import.meta.url), 'utf8'))).parts;
const valueOf = part => {
    if (part === 'puzzles') {
        return ['The Shut Pantry', 'The Stopped Clock'].map(title => ({
            title, goal: 'Find out why it was shut before supper.', holder: null, skill: 'Read the marks on the door with care.', costly: 'Force the lock and spoil what is inside.',
        }));
    }
    const told = TOLD[part]?.value ?? TOLD[part];
    return part === 'premise' ? { ...told, length: 'short' } : told ?? PART_VALUES[part];
};

const contextOf = (build, root = null) => ({ build, skeleton: buildSkeleton(build), ...(root ? kamigeCast(root, build) : {}), material: null, cards: [], people: [], genres: null, secondaryGenres: null });
const partOf = request => moduleOf(request).slice('build-'.length);
function stepOf(request) {
    const label = String(request.stepNamespace).split(':').at(String(request.stepNamespace).split(':').findIndex(piece => piece.startsWith('build-')) - 1);
    if (partOf(request) === 'talks') return Number(label);
    if (partOf(request) === 'script') return ['early', 'hearts'].includes(label) ? label : label.split('-');
    return undefined;
}
/** A plain reply to every blank a step asks for. */
function replyTo(slots) {
    return Object.fromEntries(slots.map((slot, n) => [slot.key,
        slot.speakers ? [{ tag: 'narrate', text: 'The rain has not stopped.' }, ...slot.speakers.slice(0, 1).map(speaker => ({ tag: 'say', speaker, expression: 'thinking', text: 'You came back.' }))]
            : slot.from ? (slot.key.endsWith('dislikes') ? slot.from.slice(4, 7) : slot.from.slice(0, slot.least))
                : `Plain words for blank ${n + 1}`.slice(0, slot.max)]));
}

/** A server whose connection can write every part of the build it is shown. */
async function begun(t, kamige, length = 'short') {
    const server = await startServer(t);
    const made = await call(server, 'POST', '/builds', {
        kind: 'kamige', title: 'Supper', brief: { text: 'A supper for twelve in a house nobody leaves.', genres: ['gothic-horror'], mode: 'auto', kamige },
    });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const { id } = made.data.build;
    const answer = async request => {
        const part = partOf(request);
        const value = KAMIGE_WORD_PARTS.includes(part) ? replyTo(slotsFor(part, contextOf(await readBuild(server, id), server.root), stepOf(request))) : part === 'premise' ? { ...valueOf(part), length } : valueOf(part);
        return { text: JSON.stringify({ value, coverage: `Wrote the ${part}.`, questions: [], characterChecks: [] }), model: 'mock' };
    };
    for (const part of new Set([...KAMIGE_WORD_PARTS, ...Object.keys(PART_VALUES)])) server.model.answers.set(`build-${part}`, answer);
    return { server, id, answer };
}
async function write(server, id) {
    const started = await run(server, await readBuild(server, id), { action: 'write' });
    assert.equal(started.status, 202, JSON.stringify(started.data));
    return settled(server, started.data.generation.operationId);
}

describe('Writing a kamige', () => {
    for (const [name, kamige] of Object.entries({ romance: { focus: 'romance' }, 'a mystery without bonds': { focus: 'mystery' }, 'a mystery and romance': { focus: 'both' } })) {
        for (const script of ['live', 'ahead']) {
            it(`drafts ${name}, ${script}, from an idea to a game that can begin`, async t => {
                const { server, id, answer } = await begun(t, { ...kamige, script });
                if (name === 'romance' && script === 'ahead') {
                    server.model.answers.set('build-script', async request => {
                        const reply = await answer(request);
                        const body = JSON.parse(reply.text);
                        for (const [key, lines] of Object.entries(body.value)) {
                            if (key.endsWith('.lines')) lines.push({ tag: 'narrate', text: 'What do you do, Mara?' });
                        }
                        return { ...reply, text: JSON.stringify(body) };
                    });
                }
                const done = await write(server, id);
                assert.equal(done.status, 'completed', JSON.stringify(done).slice(0, 1500));
                const names = server.model.requests.map(request => request.stepNamespace);
                assert.deepEqual(names.filter((entry, at) => names.indexOf(entry) !== at), [], 'every step has a name of its own');
                if (name === 'romance' && script === 'ahead') {
                    const { scenes } = (await readBuild(server, id)).parts.script.value;
                    assert.ok(Object.keys(scenes).length);
                    for (const scene of Object.values(scenes)) {
                        assert.equal(scene.lines[0].text, 'The rain has not stopped.');
                        assert.ok(scene.lines.every(line => !line.text.includes('What do you do')));
                    }
                    assert.ok(names.every(entry => !entry.includes('repair')));
                }
                t.diagnostic(`${names.length} steps`);
                const begins = await call(server, 'POST', '/drafts', { buildId: id });
                assert.equal(begins.status, 201, JSON.stringify(begins.data).slice(0, 1500));
            });
        }
    }
});

describe('Scene goals that are too long', () => {
    it('are sent back once with the length each of them had', async t => {
        const { server, id, answer } = await begun(t, { focus: 'romance', script: 'live' });
        let times = 0;
        server.model.answers.set('build-scenes', async request => {
            const reply = await answer(request);
            if (times++) return reply;
            const body = JSON.parse(reply.text);
            Object.assign(body.value, { 'c1s1.goal': 'x'.repeat(205), 'c1s2.goal': 'y'.repeat(201) });
            return { ...reply, text: JSON.stringify(body) };
        });
        assert.equal((await write(server, id)).status, 'completed');
        const asked = server.model.requests.filter(request => partOf(request) === 'scenes');
        assert.equal(asked.length, 2);
        assert.ok(asked[1].messages.some(message => message.role === 'user' && message.content.includes('Too long: "c1s1.goal" was 205 characters, "c1s2.goal" was 201 characters. Write each of these again in about 170 characters, never more than 200.')));
    });
});

describe('The longest kamige', () => {
    for (const script of ['live', 'ahead']) {
        it(`drafts an epic mystery and romance, ${script}, to a game that can begin`, async t => {
            const { server, id } = await begun(t, { focus: 'both', script }, 'epic');
            const done = await write(server, id);
            assert.equal(done.status, 'completed', JSON.stringify(done).slice(0, 1500));
            t.diagnostic(`${server.model.requests.length} steps`);
            assert.deepEqual(selectJobs(server.directories, () => true).map(job => job.label), ['Boxes & Kitties: kamige build']);
            const begins = await call(server, 'POST', '/drafts', { buildId: id });
            assert.equal(begins.status, 201, JSON.stringify(begins.data).slice(0, 1500));
        });
    }
});

describe('What the Game Master asks about a kamige', () => {
    async function asked(t, kamige) {
        const { server, id } = await begun(t, kamige);
        server.model.answers.set('build-questions', JSON.stringify({ questions: [{ plain: 'What kind of route suits the lamplighter?', suggestions: ['Slow Burn', 'Second Chance'] }], characterChecks: [] }));
        const started = await run(server, await readBuild(server, id), { action: 'questions' });
        assert.equal(started.status, 202, JSON.stringify(started.data));
        assert.equal((await settled(server, started.data.generation.operationId)).status, 'completed');
        const { rounds } = (await readBuild(server, id)).interview;
        assert.deepEqual(rounds.map(round => round.questions.map(question => question.plain)), [['What kind of route suits the lamplighter?']]);
        return JSON.stringify(server.model.requests.find(request => moduleOf(request) === 'build-questions'));
    }

    it('asks a romance about people, routes and its meters', async t => {
        const prompt = await asked(t, { focus: 'romance' });
        for (const words of ['Its focus is romance', 'Slow Burn', 'Platonic Soulmates', 'Heart', 'what must never happen']) assert.ok(prompt.includes(words), words);
        assert.ok(!prompt.includes('how hard the testimony'));
        assert.doesNotMatch(prompt, /preparing a Boxes & Kitties campaign/);
    });

    it('asks a mystery without bonds about its testimony, never about romance', async t => {
        const prompt = await asked(t, { focus: 'mystery', bonds: false });
        for (const words of ['Its focus is mystery', 'how hard the testimony', 'Dread']) assert.ok(prompt.includes(words), words);
        assert.ok(!prompt.includes('Slow Burn'));
    });

    for (const gm of ['beau', 'bella', 'mecha-kris']) {
        it(`asks in the voice of ${gm} when he or she runs it`, async t => {
            const { server, id } = await begun(t, { focus: 'romance' });
            const build = await readBuild(server, id);
            const chosen = await call(server, 'PUT', `/builds/${id}`, { revision: build.revision, setup: { ...build.setup, gm } });
            assert.equal(chosen.status, 200, JSON.stringify(chosen.data));
            const line = gm === 'mecha-kris' ? 'Uh, what kind of route, man? Slow, or messy as hell?' : 'What kind of route suits the lamplighter?';
            server.model.answers.set('build-questions', JSON.stringify({ questions: [{ plain: 'What kind of route suits the lamplighter?', suggestions: ['Slow Burn'] }], characterChecks: [] }));
            server.model.answers.set('build-ask', JSON.stringify({ greeting: gm === 'beau' ? 'Good evening, my lord.' : 'Right. Questions first. (^_^)', questions: [{ id: 'q-1', text: gm === 'bella' ? `${line} (^_^)` : line }] }));
            const started = await run(server, await readBuild(server, id), { action: 'questions' });
            assert.equal((await settled(server, started.data.generation.operationId)).status, 'completed');
            const round = (await readBuild(server, id)).interview.rounds.at(-1);
            const prompt = server.model.requests.find(request => moduleOf(request) === 'build-ask').messages.map(message => message.content).join('\n');
            assert.ok(prompt.includes(houseVoicePolicy({ id: gm, kind: 'bundled' }).directive));
            assert.ok(prompt.includes('before the kamige is written'));
            assert.equal(round.askedBy.gmId, gm);
            assert.equal(hasKaomoji(round.greeting), gm === 'beau', round.greeting);
            if (gm !== 'beau') assert.ok(!hasAnyFaceGlyph(round.greeting + round.questions[0].voiced));
            assert.equal(round.questions[0].voiced, line);
        });
    }
});

describe('A kamige run that is disturbed', () => {
    const start = async (server, id) => {
        const started = await run(server, await readBuild(server, id), { action: 'write' });
        assert.equal(started.status, 202, JSON.stringify(started.data));
        return started.data.generation.operationId;
    };
    const retry = async (server, operation) => {
        const again = await call(server, 'POST', `/generations/${operation}/retry`, {});
        assert.equal(again.status, 202, JSON.stringify(again.data));
        return settled(server, operation);
    };
    const save = async (server, id, body) => {
        const { revision } = await readBuild(server, id);
        const saved = await call(server, 'PUT', `/builds/${id}`, { revision, ...body });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
    };

    it('carries on after a restart and pays for no step twice', async t => {
        const { server, id } = await begun(t, { focus: 'both', script: 'ahead' });
        server.model.hold('build-script');
        const operation = await start(server, id);
        await server.model.waitFor('build-script');
        testing.restart();
        server.model.releaseAll();
        await testing.idle();
        const cut = await ticket(server, operation);
        assert.deepEqual([cut.status, cut.reason, cut.retryable], ['interrupted', 'server_restarted', true]);
        const kept = await readBuild(server, id);
        const before = server.model.calls.length;
        const done = await retry(server, operation);
        assert.equal(done.status, 'completed', JSON.stringify(done).slice(0, 1500));
        const asked = server.model.calls.slice(before);
        assert.ok(asked.includes('build-script'));
        for (const part of ['premise', 'cast', 'scenes', 'testimonies', 'bonds', 'talks', 'routes']) assert.ok(!asked.includes(`build-${part}`), part);
        const after = await readBuild(server, id);
        assert.deepEqual(after.parts.scenes.value, kept.parts.scenes.value);
        assert.equal((await call(server, 'POST', '/drafts', { buildId: id })).status, 201);
    });

    it('never names what a sealed kamige hides', async t => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'ahead' });
        await updateBuild(server.root, id, {}, build => ({ ...build, sealed: true }));
        const stored = () => requireBuild(server.root, id).build;
        const secret = 'Who hid the silver key?';
        const answer = request => {
            const part = partOf(request);
            const value = KAMIGE_WORD_PARTS.includes(part) ? replyTo(slotsFor(part, contextOf(stored()), stepOf(request))) : valueOf(part);
            return { text: JSON.stringify({ value, coverage: secret, questions: [{ plain: secret, suggestions: [] }], characterChecks: [] }), model: 'mock' };
        };
        for (const part of new Set([...KAMIGE_WORD_PARTS, ...Object.keys(PART_VALUES)])) server.model.answers.set(`build-${part}`, answer);
        let refused = null;
        server.model.answers.set('build-script', request => {
            const step = String(stepOf(request));
            if (step !== 'early') refused ??= step;
            return step === refused ? { text: 'I would rather not.', model: 'mock' } : answer(request);
        });
        const failed = await settled(server, await start(server, id));
        assert.equal(failed.status, 'failed');
        assert.deepEqual(failed.result.failed.map(item => Object.keys(item).sort()), [['part', 'reason']]);
        assert.equal(failed.result.failed[0].part, 'script');
        const seen = JSON.stringify([failed, await readBuild(server, id)]);
        const hidden = stored().parts.scenes.value.scenes;
        assert.ok(hidden.length > 3);
        for (const text of [secret, ...hidden.flatMap(scene => [scene.title, `"${scene.id}"`])]) assert.ok(!seen.includes(text), text);
    });

    it('keeps every script step but the one that failed, and Retry writes only that one', async t => {
        const { server, id, answer } = await begun(t, { focus: 'romance', script: 'ahead' });
        let refused = null;
        server.model.answers.set('build-script', async request => {
            const step = String(stepOf(request));
            if (step !== 'early') refused ??= step;
            return step === refused ? { text: 'I would rather not.', model: 'mock' } : answer(request);
        });
        const operation = await start(server, id);
        const failed = await settled(server, operation);
        assert.equal(failed.status, 'failed');
        assert.deepEqual(failed.result.failed.map(item => item.part), ['script']);
        assert.deepEqual(failed.result.failed[0].scenes, refused.split(','));
        const scenes = (await readBuild(server, id)).parts.script.value.scenes;
        assert.ok(Object.keys(scenes).length > 3);
        for (const scene of refused.split(',')) assert.ok(!scenes[scene]?.lines?.length, scene);
        server.model.answers.set('build-script', answer);
        const before = server.model.calls.length;
        assert.equal((await retry(server, operation)).status, 'completed');
        assert.deepEqual(server.model.calls.slice(before), ['build-script']);
        assert.equal((await call(server, 'POST', '/drafts', { buildId: id })).status, 201);
    });

    it('keeps valid scenes when one scene in a three-scene script reply fails validation, and Retry asks only for the failed one', async t => {
        const { server, id, answer } = await begun(t, { focus: 'romance', script: 'ahead' });
        let brokenBatch = null;
        server.model.answers.set('build-script', async request => {
            const step = String(stepOf(request));
            const reply = await answer(request);
            if (step !== 'early' && step.includes(',') && !brokenBatch) {
                brokenBatch = step.split(',');
            }
            if (brokenBatch && step === brokenBatch.join(',')) {
                const parsed = JSON.parse(reply.text);
                delete parsed.value[`${brokenBatch[0]}.lines`];
                return { text: JSON.stringify(parsed), model: 'mock' };
            }
            return reply;
        });
        const operation = await start(server, id);
        const failed = await settled(server, operation);
        assert.equal(failed.status, 'failed');
        assert.deepEqual(failed.result.failed.map(item => item.part), ['script']);
        assert.deepEqual(failed.result.failed[0].scenes, [brokenBatch[0]], 'only the broken scene is reported failed');
        const scenes = (await readBuild(server, id)).parts.script.value.scenes;
        assert.ok(!scenes[brokenBatch[0]]?.lines?.length, 'the broken scene has no lines');
        for (const okScene of brokenBatch.slice(1)) {
            assert.ok(scenes[okScene]?.lines?.length > 0, `sibling ${okScene} stays saved`);
        }
        const retrySteps = [];
        server.model.answers.set('build-script', async request => {
            retrySteps.push(String(stepOf(request)));
            return answer(request);
        });
        assert.equal((await retry(server, operation)).status, 'completed');
        assert.deepEqual(retrySteps, [brokenBatch[0]], 'Retry requests only the one missing scene');
        assert.equal((await call(server, 'POST', '/drafts', { buildId: id })).status, 201);
    });

    for (const [name, change] of [['edited', null], ['locked', true]]) {
        it(`never writes over a part ${name} while its step is running`, async t => {
            const { server, id, answer } = await begun(t, { focus: 'romance' });
            const asked = Promise.withResolvers();
            const gate = Promise.withResolvers();
            server.model.answers.set('build-scenes', async request => {
                const words = await answer(request);
                asked.resolve();
                await gate.promise;
                return words;
            });
            const operation = await start(server, id);
            await asked.promise;
            const { scenes } = structuredClone((await readBuild(server, id)).parts.scenes.value);
            scenes[0].title = 'The Kitchen, Before Anyone Woke';
            await save(server, id, { parts: { scenes: { value: { scenes, flags: [] } } } });
            if (change) await save(server, id, { parts: { scenes: { locked: true } } });
            gate.resolve();
            await settled(server, operation);
            const after = await readBuild(server, id);
            assert.deepEqual(after.parts.scenes.value.scenes, scenes, 'a person\u2019s own words stay');
            const late = (after.proposals ?? []).filter(entry => entry.part === 'scenes');
            assert.equal(late.length, 1, 'the late words wait as one suggestion');
            const shown = (await call(server, 'GET', `/builds/${id}`)).data;
            assert.match(JSON.stringify(shown.build.proposals ?? shown.proposals), /"stale":true/);
            assert.notEqual(late[0].after.scenes[0].title, scenes[0].title);
        });
    }

    it('retains a script scene as a stale suggestion when its scene changes mid-draft', async t => {
        const { server, id, answer } = await begun(t, { focus: 'romance', script: 'ahead' });
        const asked = Promise.withResolvers();
        const gate = Promise.withResolvers();
        let heldStep = null;
        server.model.answers.set('build-script', async request => {
            const words = await answer(request);
            const step = stepOf(request);
            if (!heldStep && Array.isArray(step) && step.length >= 2) {
                heldStep = step;
                asked.resolve();
                await gate.promise;
            }
            return words;
        });
        try {
            const operation = await start(server, id);
            await asked.promise;
            const mid = await readBuild(server, id);
            const scenesValue = structuredClone(mid.parts.scenes.value);
            const [firstId, secondId] = heldStep;
            const first = scenesValue.scenes.find(scene => scene.id === firstId);
            assert.ok(first, 'the held scene exists');
            first.goal = 'Demand the locked register before anyone leaves the hall.';
            await save(server, id, { parts: { scenes: { value: scenesValue } } });
            gate.resolve();
            await settled(server, operation);
            const after = await readBuild(server, id);
            assert.equal(after.parts.script.value.scenes[firstId], undefined, 'the changed scene is not saved as fresh script');
            assert.ok(after.parts.script.value.scenes[secondId], 'unchanged sibling scenes still save directly');
            const late = after.proposals.filter(entry => entry.part === 'script');
            assert.equal(late.length, 1, 'the late script waits as one suggestion');
            assert.equal(late[0].stale, true, 'the late script suggestion is marked stale');
            assert.ok(late[0].after.scenes[firstId], 'the late scene words are kept inside the suggestion');
        } finally {
            gate.resolve();
        }
    });

    it('marks a waiting suggestion stale when an upstream dependency changes later', async t => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'ahead' });
        assert.equal((await write(server, id)).status, 'completed');
        const before = await readBuild(server, id);
        const firstScene = before.parts.scenes.value.scenes[0];
        server.model.answers.set('build-revise', async request => {
            const label = String(request.stepNamespace).split(':').at(-2);
            const ids = label === 'early' ? 'early' : label.split('-');
            const cur = await readBuild(server, id);
            const slots = slotsFor('script', { ...contextOf(cur), again: true }, ids);
            const value = Object.fromEntries(slots.map(slot => [
                slot.key,
                Array.isArray(slot.now)
                    ? slot.now.map((line, i) => (i === 0 && slot.key === `${firstScene.id}.lines` ? { ...line, text: `${line.text} (sharper)` } : line))
                    : slot.now,
            ]));
            return { text: JSON.stringify({ value, coverage: 'Tightened opening.', questions: [], characterChecks: [] }), model: 'mock' };
        });
        const revStart = await run(server, before, { action: 'revise', parts: ['script'], instruction: 'Tighten the opening scene.' });
        assert.equal(revStart.status, 202, JSON.stringify(revStart.data));
        assert.equal((await settled(server, revStart.data.generation.operationId)).status, 'completed');
        const waiting = (await readBuild(server, id)).proposals.filter(entry => entry.part === 'script');
        assert.equal(waiting.length, 1);
        assert.equal(waiting[0].stale, false, 'suggestion starts fresh while dependencies match');

        const nowBuild = await readBuild(server, id);
        await save(server, id, {
            parts: {
                opening: {
                    value: {
                        direction: nowBuild.parts.opening.value.direction,
                        pinned: { text: '@narrate: The salt wind shakes every shutter on the pier.' },
                    },
                },
            },
        });
        const afterUpstream = await readBuild(server, id);
        const staleWaiting = afterUpstream.proposals.find(entry => entry.id === waiting[0].id);
        assert.equal(staleWaiting.stale, true, 'waiting script suggestion turns stale when upstream pinned sample changes');
        assert.equal(staleWaiting.moved, true, 'and says that its own part did not change');

        const refused = await call(server, 'POST', `/builds/${id}/proposals/${staleWaiting.id}/accept`, { revision: afterUpstream.revision });
        assert.equal(refused.status, 409, JSON.stringify(refused.data));
        assert.equal(refused.data.error, 'suggestion_stale');
        assert.match(refused.data.message, /^Something this suggestion was written from has changed\./);
        const afterRefusal = await readBuild(server, id);
        assert.equal(afterRefusal.revision, afterUpstream.revision, 'refusing a dependency-stale suggestion preserves the revision');
        assert.deepEqual(afterRefusal.parts.script.value, afterUpstream.parts.script.value, 'refusal preserves the current script words');
        assert.equal(afterRefusal.proposals.find(entry => entry.id === staleWaiting.id)?.stale, true, 'the suggestion still waits for confirmation');

        const accepted = await call(server, 'POST', `/builds/${id}/proposals/${staleWaiting.id}/accept`, {
            revision: afterRefusal.revision,
            confirmStale: true,
        });
        assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
        const afterConfirmation = await readBuild(server, id);
        assert.ok(afterConfirmation.parts.script.value.scenes[firstScene.id].lines[0].text.endsWith('(sharper)'), 'explicit confirmation applies the reviewed suggestion');
    });

    it('accepting a late script suggestion keeps hearts, early endings, prior late scenes and newer manual edits', async t => {
        const { server, id, answer } = await begun(t, { focus: 'both', script: 'ahead' });
        const firstAsked = Promise.withResolvers();
        const firstGate = Promise.withResolvers();
        const secondAsked = Promise.withResolvers();
        const secondGate = Promise.withResolvers();
        let firstBatch = null;
        let secondBatch = null;
        server.model.answers.set('build-script', async request => {
            const words = await answer(request);
            const step = stepOf(request);
            if (!firstBatch && Array.isArray(step) && step.length >= 2) {
                firstBatch = step;
                firstAsked.resolve();
                await firstGate.promise;
            } else if (firstBatch && !secondBatch && Array.isArray(step) && step.length >= 2 && step[0] !== firstBatch[0]) {
                secondBatch = step;
                secondAsked.resolve();
                await secondGate.promise;
            } else if (firstBatch) {
                await secondGate.promise;
            }
            return words;
        });
        try {
            const operation = await start(server, id);
            await Promise.all([firstAsked.promise, secondAsked.promise]);
            const mid = await readBuild(server, id);
            const scenesValue = structuredClone(mid.parts.scenes.value);
            const changedId = firstBatch[0];
            const firstScene = scenesValue.scenes.find(scene => scene.id === changedId);
            const bondedForHour = mid.brief.kamige.bonded[0];
            const roleMeters = (mid.brief.kamige.meters?.length ? mid.brief.kamige.meters : [{ id: 'heart', role: 'closeness' }, { id: 'trust', role: 'safety' }]).filter(meter => meter.role);
            firstScene.goal = 'Hold the hall door until the steward answers.';
            await save(server, id, { parts: { scenes: { value: scenesValue } } });
            // Release batch 1 first so changedId lands in the late script suggestion while its siblings write directly.
            firstGate.resolve();
            const deadline = Date.now() + 2000;
            while (Date.now() < deadline) {
                const snap = await readBuild(server, id);
                if (snap.proposals.some(entry => entry.part === 'script')) break;
                await new Promise(resolve => setTimeout(resolve, 15));
            }

            // Now add a real heart event, an hour decision on preservedSceneId, manual hearts, early endings, and a manual edit on preservedSceneId before batch 2 lands.
            const beforeBatch2 = await readBuild(server, id);
            const preservedSceneId = firstBatch[1];
            const bondedId = beforeBatch2.brief.kamige.bonded[0];
            const scenesWithHour = structuredClone(beforeBatch2.parts.scenes.value);
            const hourScene = scenesWithHour.scenes.find(scene => scene.id === preservedSceneId);
            if (!hourScene.present.includes(bondedId)) hourScene.present.push(bondedId);
            hourScene.decisions = [
                ...(hourScene.decisions ?? []),
                {
                    id: 'hour-1',
                    prompt: 'A quiet hour before dusk.',
                    options: [
                        { id: 'sit', label: 'Sit quietly by the stove.', npc: bondedId, effects: [{ type: 'meter.add', npc: bondedId, meter: roleMeters[0].id, amount: 1 }] },
                        { id: 'walk', label: 'Walk the garden path alone.', effects: [] },
                    ],
                },
            ];
            const bondsValue = structuredClone(beforeBatch2.parts.bonds.value);
            bondsValue.people[bondedId].events ??= [];
            if (!bondsValue.people[bondedId].events.length) {
                const hourOptions = scenesWithHour.scenes
                    .flatMap(scene => scene.decisions ?? [])
                    .flatMap(decision => decision.options ?? [])
                    .filter(option => option?.npc === bondedId);
                const effects = roleMeters.map(meter => {
                    const maxHour = hourOptions.reduce((best, option) => {
                        const gain = (option.effects ?? [])
                            .filter(e => e?.type === 'meter.add' && e.npc === bondedId && e.meter === meter.id)
                            .reduce((sum, e) => sum + Number(e.amount ?? 0), 0);
                        return Math.max(best, gain);
                    }, 0);
                    return { type: 'meter.add', npc: bondedId, meter: meter.id, amount: Math.max(1, maxHour) };
                });
                bondsValue.people[bondedId].events.push({
                    id: 'heart-1',
                    atStage: 'familiar',
                    title: 'Lantern on the Landing',
                    goal: 'Share a quiet moment by the stair.',
                    effects,
                });
            }
            const heartKey = bondsValue.people[bondedId].events[0].id;
            const manualHeart = [{ tag: 'say', speaker: bondedId, text: 'Keep the lantern close by the stair.' }];
            const manualEarly = { title: 'The Clock Stops Early', lines: ['The bells fall silent before supper is served.'] };
            const manualSceneLine = 'My own handwritten opening line in the scullery.';
            const scriptValue = structuredClone(beforeBatch2.parts.script.value);
            scriptValue.hearts[heartKey] = manualHeart;
            scriptValue.earlyEndings.doom = manualEarly;
            scriptValue.scenes[preservedSceneId] = {
                ...(scriptValue.scenes[preservedSceneId] ?? { lines: [], after: {}, closing: [] }),
                lines: [{ tag: 'narrate', text: manualSceneLine }],
                after: {
                    ...(scriptValue.scenes[preservedSceneId]?.after ?? {}),
                    'hour-1:sit': [{ tag: 'narrate', text: 'The stove glows steadily beside you.' }],
                    'hour-1:walk': [{ tag: 'narrate', text: 'Cold mist hangs over the gravel.' }],
                },
            };
            await save(server, id, { parts: { scenes: { value: scenesWithHour }, bonds: { value: bondsValue }, script: { value: scriptValue } } });

            secondGate.resolve();
            await settled(server, operation);

            const after = await readBuild(server, id);
            const late = after.proposals.filter(entry => entry.part === 'script');
            assert.equal(late.length, 1, 'both late arrivals accumulate into one script suggestion');
            assert.equal(late[0].stale, true);
            assert.ok(late[0].after.scenes[changedId], 'the first late scene is still in the suggestion');
            for (const sceneId of secondBatch) {
                assert.ok(late[0].after.scenes[sceneId], `second late arrival ${sceneId} is also in the suggestion`);
            }
            assert.deepEqual(late[0].after.hearts[heartKey], manualHeart, 'suggestion preserves hearts');
            assert.deepEqual(late[0].after.earlyEndings.doom, manualEarly, 'suggestion preserves early endings');

            // Locking script blocks accepting the late suggestion.
            await save(server, id, { parts: { script: { locked: true } } });
            const blockedAccept = await call(server, 'POST', `/builds/${id}/proposals/${late[0].id}/accept`, {
                revision: (await readBuild(server, id)).revision,
                confirmStale: true,
            });
            assert.equal(blockedAccept.status, 409);
            assert.equal(blockedAccept.data.error, 'part_locked');

            // Unlock and make a newer manual edit to an untouched scene plus hearts/early endings BEFORE accepting.
            const latestScript = structuredClone((await readBuild(server, id)).parts.script.value);
            const newerLine = 'A newer manual edit written after the late suggestion arrived.';
            latestScript.scenes[preservedSceneId].lines = [{ tag: 'narrate', text: newerLine }];
            latestScript.hearts[heartKey] = [{ tag: 'say', speaker: bondedId, text: 'A newer manual heart line.' }];
            latestScript.earlyEndings.doom = { title: 'The Later Early Stop', lines: ['The kettle cools while everyone waits.'] };
            await save(server, id, { parts: { script: { locked: false, value: latestScript } } });

            const accepted = await call(server, 'POST', `/builds/${id}/proposals/${late[0].id}/accept`, {
                revision: (await readBuild(server, id)).revision,
                confirmStale: true,
            });
            assert.equal(accepted.status, 200, JSON.stringify(accepted.data));

            const finalBuild = await readBuild(server, id);
            assert.equal(finalBuild.parts.script.value.scenes[preservedSceneId].lines[0].text, newerLine, 'newer manual scene edit survives accept');
            assert.deepEqual(finalBuild.parts.script.value.hearts[heartKey], latestScript.hearts[heartKey], 'newer manual heart dialogue survives accept');
            assert.deepEqual(finalBuild.parts.script.value.earlyEndings.doom, latestScript.earlyEndings.doom, 'newer manual early ending survives accept');
            assert.ok(finalBuild.parts.script.value.scenes[changedId]?.lines?.length > 0, 'first late scene applied');
            for (const sceneId of secondBatch) {
                assert.ok(finalBuild.parts.script.value.scenes[sceneId]?.lines?.length > 0, `second late scene ${sceneId} applied`);
            }
            const played = await call(server, 'POST', '/drafts', { buildId: id });
            assert.equal(played.status, 201, `build is playable after accepting late script suggestion: ${JSON.stringify(played.data)}`);
        } finally {
            firstGate.resolve();
            secondGate.resolve();
        }
    });

    it('saves a finished parallel script step before Stop and Carry on does not repeat it', async t => {
        const { server, id, answer } = await begun(t, { focus: 'romance', script: 'ahead' });
        const answered = Promise.withResolvers();
        let first = null;
        server.model.answers.set('build-script', async request => {
            if (!first) {
                first = stepOf(request);
                const reply = await answer(request);
                answered.resolve();
                return reply;
            }
            return new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true }));
        });
        const operation = await start(server, id);
        await answered.promise;
        await new Promise(resolve => setTimeout(resolve, 150));
        const running = (await call(server, 'GET', `/builds/${id}/job`)).data.job.progress.running;
        const requested = server.model.calls.filter(mod => mod === 'build-script').length;
        assert.equal(requested - running.length, 1, 'the finished sibling leaves progress.running right away');
        assert.equal((await call(server, 'POST', `/generations/${operation}/stop`, {})).status, 200);
        await settled(server, operation);
        const kept = Object.keys((await readBuild(server, id)).parts.script.value.scenes);
        assert.ok(first.every(sceneId => kept.includes(sceneId)), 'the finished script step is on disk after Stop');
        server.model.answers.set('build-script', answer);
        const before = server.model.requests.length;
        const resumed = await retry(server, operation);
        assert.equal(resumed.status, 'completed', JSON.stringify(resumed));
        const repeated = server.model.requests.slice(before).filter(r => moduleOf(r) === 'build-script').map(stepOf).flat().filter(sceneId => first.includes(sceneId));
        assert.deepEqual(repeated, [], 'Carry on never repeats scenes already saved before Stop');
    });

    it('resumes an interrupted polish pass on Carry on instead of doing nothing', async t => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'live', polish: true });
        server.model.answers.set(null, async () => {
            const build = await readBuild(server, id);
            const value = Object.fromEntries(slotsFor('scenes', { ...contextOf(build), again: true }).filter(slot => slot.key.endsWith('title')).map(slot => [slot.key, 'A mended title']));
            return { text: JSON.stringify({ value }), model: 'mock' };
        });
        server.model.hold(null);
        const operation = await start(server, id);
        await server.model.waitFor(null);
        testing.restart();
        server.model.releaseAll();
        await testing.idle();
        const cut = await settled(server, operation);
        assert.equal(cut.reason, 'server_restarted');
        assert.equal(cut.retryable, true);
        const before = server.model.requests.length;
        const resumed = await retry(server, operation);
        assert.equal(resumed.status, 'completed', JSON.stringify(resumed));
        assert.ok(server.model.requests.length > before, 'Carry on runs the interrupted polish pass');
        const after = await readBuild(server, id);
        assert.ok(after.proposals.some(item => item.part === 'scenes'), 'resumed polish saves its suggestion');
        assert.equal(after.polish, undefined, 'completed polish clears its saved queue');
    });

    it('still polishes earlier parts after Stop mid-draft and Carry on', async t => {
        const { server, id, answer } = await begun(t, { focus: 'romance', script: 'ahead', polish: true });
        const reached = Promise.withResolvers();
        server.model.answers.set('build-script', async request => {
            reached.resolve();
            return new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true }));
        });
        const operation = await start(server, id);
        await reached.promise;
        assert.equal((await call(server, 'POST', `/generations/${operation}/stop`, {})).status, 200);
        await settled(server, operation);
        const paused = await readBuild(server, id);
        assert.ok(paused.polish?.parts?.scenes, 'scenes written before Stop stays queued for polish');
        server.model.answers.set('build-script', answer);
        server.model.answers.set(null, async request => {
            const build = await readBuild(server, id);
            const prompt = request.messages.map(message => message.content).join('\n');
            const part = /It is one part of a Boxes & Kitties kamige build: (\w+)\./.exec(prompt)?.[1];
            if (part === 'scenes') {
                const value = Object.fromEntries(slotsFor('scenes', { ...contextOf(build), again: true }).filter(slot => slot.key.endsWith('title')).map(slot => [slot.key, 'A mended title']));
                return { text: JSON.stringify({ value }), model: 'mock' };
            }
            return { text: JSON.stringify({ value: {} }), model: 'mock' };
        });
        const resumed = await retry(server, operation);
        assert.equal(resumed.status, 'completed', JSON.stringify(resumed));
        const after = await readBuild(server, id);
        assert.ok(after.proposals.some(entry => entry.part === 'scenes'), 'Carry on polishes scenes drafted before Stop');
        assert.equal(after.polish, undefined, 'polish state clears once every queued part finishes');
    });

    it('keeps pending polish on failed editor calls and partial script replies, retiring only valid scenes', async t => {
        const { server, id, answer } = await begun(t, { focus: 'romance', script: 'ahead', polish: true });
        let failScenes = true;
        let failPartial = true;
        let partialStep = null;
        let droppedScene = null;
        server.model.answers.set(null, async request => {
            const prompt = request.messages.map(message => message.content).join('\n');
            const part = /It is one part of a Boxes & Kitties kamige build: (\w+)\./.exec(prompt)?.[1];
            if (!part) return answer(request);
            const build = await readBuild(server, id);
            if (part === 'scenes') {
                if (failScenes) return { text: 'I cannot edit that.', model: 'mock' };
                const value = Object.fromEntries(slotsFor('scenes', { ...contextOf(build), again: true }).filter(slot => slot.key.endsWith('title')).map(slot => [slot.key, 'Mended Scene Title']));
                return { text: JSON.stringify({ value }), model: 'mock' };
            }
            if (part === 'script') {
                const seg = String(request.stepNamespace).split(':')[3].replace(/^polish-script-/, '');
                const ids = seg === 'early' ? 'early' : seg.split('-');
                const slots = slotsFor('script', { ...contextOf(build), again: true }, ids);
                if (!partialStep && Array.isArray(ids) && ids.length >= 2) {
                    partialStep = ids;
                    droppedScene = ids[0];
                }
                if (failPartial && Array.isArray(ids) && ids.includes(droppedScene)) {
                    const keptSlots = slots.filter(slot => !slot.key.startsWith(`${droppedScene}.`));
                    const value = Object.fromEntries(keptSlots.map(slot => [
                        slot.key,
                        slot.now.map((line, idx) => idx === 0 ? { ...line, text: `${line.text} (mended)` } : line),
                    ]));
                    // Empty text on droppedScene keeps line shape intact so polish validation returns soft/missing for only droppedScene.
                    const badSlot = slots.find(slot => slot.key === `${droppedScene}.lines`);
                    value[`${droppedScene}.lines`] = badSlot.now.map((line, idx) => idx === 0 ? { ...line, text: '' } : line);
                    return { text: JSON.stringify({ value }), model: 'mock' };
                }
                const value = Object.fromEntries(slots.map(slot => [
                    slot.key,
                    Array.isArray(slot.now)
                        ? slot.now.map((line, idx) => idx === 0 ? { ...line, text: `${line.text} (mended)` } : line)
                        : `${slot.now} (mended)`,
                ]));
                return { text: JSON.stringify({ value }), model: 'mock' };
            }
            return { text: JSON.stringify({ value: {} }), model: 'mock' };
        });

        const firstOp = await start(server, id);
        const first = await settled(server, firstOp);
        assert.equal(first.status, 'failed', JSON.stringify(first));
        assert.equal(first.retryable, true, 'failed polish reports unfinished work as retryable');
        assert.ok(first.result.failed.some(item => item.part === 'scenes' && item.phase === 'polish'), 'failed scenes polish is reported in result.failed');
        assert.ok(first.result.failed.some(item => item.part === 'script' && item.phase === 'polish' && item.scenes?.includes(droppedScene)), `partial script polish failure names the missing scene: ${JSON.stringify(first.result.failed)}`);
        const afterFirst = await readBuild(server, id);
        assert.ok(afterFirst.polish?.parts?.scenes, 'failed scenes polish stays queued instead of disappearing');
        assert.ok(afterFirst.polish?.parts?.script, 'partially polished script stays queued for failed scenes');
        const keptSiblings = partialStep.slice(1);
        for (const sid of keptSiblings) {
            assert.ok(afterFirst.polish.done.includes(`script:proofread:${sid}`), `valid sibling ${sid} retired in polish.done`);
        }
        assert.ok(!afterFirst.polish.done.includes(`script:proofread:${droppedScene}`), 'failed scene stays unretired');
        const firstScriptProposal = afterFirst.proposals.find(entry => entry.part === 'script');
        assert.ok(firstScriptProposal, 'valid scenes from partial polish reply were still saved');
        assert.match(firstScriptProposal.after.scenes[keptSiblings[0]].lines[0].text, /\(mended\)$/);

        failScenes = false;
        failPartial = false;
        const beforeRetry = server.model.requests.length;
        const retried = await call(server, 'POST', `/generations/${firstOp}/retry`, {});
        assert.equal(retried.status, 202, JSON.stringify(retried.data));
        const second = await settled(server, retried.data.generation.operationId);
        assert.equal(second.status, 'completed', JSON.stringify(second));
        const retriedScriptSteps = server.model.requests.slice(beforeRetry)
            .filter(r => /kamige build: script\./.test(r.messages.map(m => m.content).join('\n')))
            .flatMap(r => String(r.stepNamespace).split(':')[3].replace(/^polish-script-/, '').split('-'));
        assert.ok(retriedScriptSteps.includes(droppedScene), 'second run retries the failed polish scene');
        const retriedProofreadSteps = server.model.requests.slice(beforeRetry)
            .filter(r => String(r.stepNamespace).endsWith(':proofread') && /kamige build: script\./.test(r.messages.map(m => m.content).join('\n')))
            .flatMap(r => String(r.stepNamespace).split(':')[3].replace(/^polish-script-/, '').split('-'));
        for (const sid of keptSiblings) {
            assert.ok(!retriedProofreadSteps.includes(sid), `already proofread sibling ${sid} is not repeated`);
        }
        const finalBuild = await readBuild(server, id);
        assert.ok(finalBuild.proposals.some(entry => entry.part === 'scenes'), 'retried scenes polish now saved');
        assert.equal(finalBuild.polish, undefined, 'polish queue clears once all parts complete');
    });

    it('fails retryably on malformed polish JSON without value and preserves pending polish for Retry', async t => {
        const { server, id, answer } = await begun(t, { focus: 'romance', script: 'live', polish: true });
        let malformed = true;
        const polishSeen = [];
        server.model.answers.set(null, async request => {
            const prompt = request.messages.map(message => message.content).join('\n');
            const part = /It is one part of a Boxes & Kitties kamige build: (\w+)\./.exec(prompt)?.[1];
            if (!part) return answer(request);
            polishSeen.push(part);
            if (part === 'scenes' && malformed) {
                return { text: JSON.stringify({ error: 'editor unavailable' }), model: 'mock' };
            }
            const build = await readBuild(server, id);
            const value = Object.fromEntries(slotsFor('scenes', { ...contextOf(build), again: true }).filter(slot => slot.key.endsWith('title')).map(slot => [slot.key, 'Mended Title']));
            return { text: JSON.stringify({ value }), model: 'mock' };
        });

        const firstOp = await start(server, id);
        const first = await settled(server, firstOp);
        assert.equal(first.status, 'failed', JSON.stringify(first));
        assert.equal(first.retryable, true, 'malformed polish JSON must remain retryable');
        assert.ok(first.result.failed.some(item => item.part === 'scenes' && item.phase === 'polish'));
        const afterFirst = await readBuild(server, id);
        assert.ok(afterFirst.polish?.parts?.scenes, 'queued scenes polish is NOT retired on malformed JSON');
        assert.equal(afterFirst.proposals.some(entry => entry.part === 'scenes'), false);

        malformed = false;
        const callsBefore = server.model.requests.length;
        const retryRes = await call(server, 'POST', `/generations/${firstOp}/retry`, {});
        assert.equal(retryRes.status, 202, JSON.stringify(retryRes.data));
        const retried = await settled(server, retryRes.data.generation.operationId);
        assert.equal(retried.status, 'completed', JSON.stringify(retried));
        assert.equal(server.model.requests.length - callsBefore, 1, 'retry runs only the one pending polish step');
        const finalBuild = await readBuild(server, id);
        assert.ok(finalBuild.proposals.some(entry => entry.part === 'scenes'), 'retried scenes polish saved');
        assert.equal(finalBuild.polish, undefined, 'polish queue clears once retried polish completes');
    });

    it('keeps pending polish when suggestion storage is full and preserves unasked parts on narrower runs', async t => {
        const { server, id, answer } = await begun(t, { focus: 'mystery', script: 'live', polish: true });
        server.model.answers.set(null, async request => {
            const prompt = request.messages.map(message => message.content).join('\n');
            const part = /It is one part of a Boxes & Kitties kamige build: (\w+)\./.exec(prompt)?.[1];
            if (!part) return answer(request);
            const build = await readBuild(server, id);
            if (part === 'scenes') {
                const value = Object.fromEntries(slotsFor('scenes', { ...contextOf(build), again: true }).filter(slot => slot.key.endsWith('title')).map(slot => [slot.key, 'Mended Mystery Scene']));
                return { text: JSON.stringify({ value }), model: 'mock' };
            }
            if (part === 'testimonies') {
                const value = Object.fromEntries(slotsFor('testimonies', { ...contextOf(build), again: true }).filter(slot => slot.key.endsWith('.title')).map(slot => [slot.key, 'Mended Hearing Title']));
                return { text: JSON.stringify({ value }), model: 'mock' };
            }
            return { text: JSON.stringify({ value: {} }), model: 'mock' };
        });

        // Fill suggestion storage to its 64-proposal limit before drafting.
        const fullProposals = Array.from({ length: 64 }, (_, idx) => ({
            id: `filler-${idx}`,
            part: 'premise',
            before: null,
            after: { title: `Filler ${idx}`, logline: 'Filler', tone: 'Mystery', themes: [], length: 'short' },
            coverage: '',
            by: { kind: 'model', label: 'Filler' },
            at: new Date().toISOString(),
            jobId: `job-filler-${idx}`,
            stale: false,
            late: false,
        }));
        await updateBuild(server.root, id, {}, current => ({ ...current, proposals: fullProposals }));

        const fullRun = await write(server, id);
        assert.equal(fullRun.status, 'failed', JSON.stringify(fullRun));
        assert.equal(fullRun.retryable, true, 'full suggestion storage leaves polish retryable');
        assert.ok(fullRun.result.failed.some(item => item.part === 'scenes' && item.phase === 'polish' && item.reason === 'too_many_suggestions'));
        assert.ok(fullRun.result.failed.some(item => item.part === 'testimonies' && item.phase === 'polish' && item.reason === 'too_many_suggestions'));
        const afterFull = await readBuild(server, id);
        assert.ok(afterFull.polish?.parts?.scenes, 'scenes polish stays queued when proposal storage is full');
        assert.ok(afterFull.polish?.parts?.testimonies, 'testimonies polish stays queued when proposal storage is full');
        assert.equal(afterFull.proposals.filter(entry => entry.part === 'scenes').length, 0, 'no scenes suggestion could be stored while full');

        // Free two slots and run a narrower request asking only for scenes.
        for (const filler of fullProposals.slice(0, 2)) {
            const dropped = await call(server, 'DELETE', `/builds/${id}/proposals/${filler.id}`);
            assert.equal(dropped.status, 200, JSON.stringify(dropped.data));
        }
        const narrowOp = await run(server, await readBuild(server, id), { action: 'write', parts: ['scenes'] });
        assert.equal(narrowOp.status, 202, JSON.stringify(narrowOp.data));
        const narrowDone = await settled(server, narrowOp.data.generation.operationId);
        assert.equal(narrowDone.status, 'completed', JSON.stringify(narrowDone));
        const afterNarrow = await readBuild(server, id);
        assert.ok(afterNarrow.proposals.some(entry => entry.part === 'scenes'), 'narrow run stored scenes polish');
        assert.equal(afterNarrow.polish?.parts?.scenes, undefined, 'scenes polish retired once stored');
        assert.ok(afterNarrow.polish?.parts?.testimonies, 'narrow run preserved unrelated pending testimonies polish');

        // Follow-up write finishes the remaining queued testimonies polish.
        const finish = await write(server, id);
        assert.equal(finish.status, 'completed', JSON.stringify(finish));
        const finalBuild = await readBuild(server, id);
        assert.ok(finalBuild.proposals.some(entry => entry.part === 'testimonies'), 'remaining testimonies polish finished');
        assert.equal(finalBuild.polish, undefined, 'polish queue cleared after every pending part finished');
    });

    it('keeps progress.total steady across initial layout, writing, Stop, Carry on and polish', async t => {
        const { server, id, answer } = await begun(t, { focus: 'both', script: 'ahead', polish: true });
        await updateBuild(server.root, id, {}, current => ({
            ...current,
            parts: { ...current.parts, premise: { ...current.parts.premise, value: { ...current.parts.premise.value, length: 'short' } } },
        }));
        const firstRunTotals = [];
        const secondRunTotals = [];
        const stopAt = Promise.withResolvers();
        let activeTotals = firstRunTotals;
        let activeOp = null;
        let scriptDraftCalls = 0;
        let resumed = false;
        let polishCalls = 0;

        const recordTotal = async () => {
            const snap = (await call(server, 'GET', `/builds/${id}/job`)).data?.job?.progress;
            if (snap?.total) activeTotals.push({ done: snap.done, total: snap.total, running: [...(snap.running ?? [])] });
        };

        const namedModules = [
            'build-premise', 'build-core', 'build-cast', 'build-places', 'build-facts',
            'build-loot', 'build-keepsakes', 'build-bible', 'build-opening', 'build-scenes',
            'build-bonds', 'build-testimonies', 'build-talks', 'build-routes', 'build-endings',
            'build-loops', 'build-script',
        ];
        for (const mod of namedModules) {
            server.model.answers.set(mod, async request => {
                await recordTotal();
                if (mod === 'build-script' && !resumed) {
                    scriptDraftCalls += 1;
                    if (scriptDraftCalls === 1) {
                        const out = await answer(request);
                        stopAt.resolve();
                        return out;
                    }
                    return new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true }));
                }
                return answer(request);
            });
        }
        server.model.answers.set(null, async request => {
            await recordTotal();
            const prompt = request.messages.map(m => m.content).join('\n');
            if (/kamige build: (scenes|testimonies|script)\./.test(prompt)) {
                polishCalls += 1;
                const part = /kamige build: (scenes|testimonies|script)\./.exec(prompt)[1];
                const current = await readBuild(server, id);
                const label = String(request.stepNamespace).split(':').at(-2);
                const rawStep = part === 'script'
                    ? (label === 'polish-script-early' ? 'early' : label.replace(/^polish-script-/, '').split('-'))
                    : undefined;
                const slots = slotsFor(part, { ...contextOf(current), again: true }, rawStep);
                const value = Object.fromEntries(slots.map(slot => [
                    slot.key,
                    Array.isArray(slot.now)
                        ? slot.now.map((line, idx) => idx === 0 ? { ...line, text: `${line.text} (polished)` } : line)
                        : `${slot.now} (polished)`,
                ]));
                return { text: JSON.stringify({ value }), model: 'mock' };
            }
            return { text: JSON.stringify({ value: {} }), model: 'mock' };
        });

        activeOp = await start(server, id);
        await recordTotal();
        await stopAt.promise;
        await new Promise(resolve => setTimeout(resolve, 150));
        await recordTotal();
        assert.equal((await call(server, 'POST', `/generations/${activeOp}/stop`, {})).status, 200);
        const stopped = await settled(server, activeOp);
        assert.equal(stopped.status, 'cancelled', JSON.stringify(stopped));
        resumed = true;
        if (stopped.progress?.total) firstRunTotals.push({ done: stopped.progress.done, total: stopped.progress.total });

        assert.ok(firstRunTotals.length >= 6, `expected multiple progress samples before Stop, saw ${firstRunTotals.length}`);
        for (let i = 1; i < firstRunTotals.length; i++) {
            assert.ok(
                firstRunTotals[i].total >= firstRunTotals[i - 1].total,
                `first run total dipped from ${firstRunTotals[i - 1].total} to ${firstRunTotals[i].total}: ${JSON.stringify(firstRunTotals)}`,
            );
        }
        const initialTotal = firstRunTotals[0].total;
        assert.equal(firstRunTotals.at(-1).total, initialTotal, `initial total stayed steady at ${initialTotal} across layout and writing: ${JSON.stringify(firstRunTotals)}`);

        activeTotals = secondRunTotals;
        const retried = await call(server, 'POST', `/generations/${activeOp}/retry`, {});
        assert.equal(retried.status, 202, JSON.stringify(retried.data));
        activeOp = retried.data.generation.operationId;
        await recordTotal();
        const finished = await settled(server, activeOp);
        assert.equal(finished.status, 'completed', JSON.stringify(finished));
        if (finished.progress?.total) secondRunTotals.push({ done: finished.progress.done, total: finished.progress.total });

        assert.ok(secondRunTotals.length >= 6, `expected multiple progress samples on Carry on, saw ${secondRunTotals.length}`);
        for (let i = 1; i < secondRunTotals.length; i++) {
            assert.ok(
                secondRunTotals[i].total >= secondRunTotals[i - 1].total,
                `resumed run total dipped from ${secondRunTotals[i - 1].total} to ${secondRunTotals[i].total}: ${JSON.stringify(secondRunTotals)}`,
            );
        }
        assert.equal(secondRunTotals.at(-1).total, secondRunTotals[0].total, `resumed total stayed steady through writing and polish: ${JSON.stringify(secondRunTotals)}`);
        assert.equal(polishCalls, 19, 'all 19 polish calls ran (1 scenes + 2 testimonies + 16 script steps across proofread and humanise)');
        const doneAtStop = firstRunTotals.at(-1).done;
        assert.ok(doneAtStop > 0, JSON.stringify(firstRunTotals));
        for (const sample of secondRunTotals) assert.ok(sample.done >= doneAtStop, `Carry on went back from ${doneAtStop}: ${JSON.stringify(secondRunTotals)}`);
        assert.equal(secondRunTotals[0].total, doneAtStop + 7 + 3 + 19, 'resumed total is what was done before, plus 7 remaining script steps + 3 post-script parts + 19 polish calls');
        assert.deepEqual(finished.result.polished, ['scenes', 'testimonies', 'script']);
    });

    it('keeps progress.total non-decreasing for automatic length when Premise chooses Short or Standard', async t => {
        for (const chosen of ['short', 'standard']) {
            const { server, id, answer } = await begun(t, { focus: 'both', script: 'ahead', polish: true });
            assert.equal((await readBuild(server, id)).parts.premise.value.length, null, 'new build starts with automatic length');
            const totals = [];
            const recordTotal = async () => {
                const snap = (await call(server, 'GET', `/builds/${id}/job`)).data?.job?.progress;
                if (snap?.total) totals.push({ done: snap.done, total: snap.total });
            };
            const namedModules = [
                'build-premise', 'build-core', 'build-cast', 'build-places', 'build-facts',
                'build-loot', 'build-keepsakes', 'build-bible', 'build-opening', 'build-scenes',
                'build-bonds', 'build-testimonies', 'build-talks', 'build-routes', 'build-endings',
                'build-loops', 'build-script',
            ];
            for (const mod of namedModules) {
                server.model.answers.set(mod, async request => {
                    await recordTotal();
                    const out = await answer(request);
                    if (mod === 'build-premise') {
                        const parsed = JSON.parse(out.text);
                        parsed.value.length = chosen;
                        return { ...out, text: JSON.stringify(parsed) };
                    }
                    return out;
                });
            }
            server.model.answers.set(null, async request => {
                await recordTotal();
                return { text: JSON.stringify({ value: {} }), model: 'mock' };
            });

            const op = await start(server, id);
            const done = await settled(server, op);
            assert.equal(done.status, 'completed', JSON.stringify(done));
            assert.ok(totals.length >= 20, `recorded progress through full automatic-${chosen} run`);
            for (let i = 1; i < totals.length; i++) {
                assert.ok(
                    totals[i].total >= totals[i - 1].total,
                    `automatic-${chosen} total dipped from ${totals[i - 1].total} to ${totals[i].total}: ${JSON.stringify(totals)}`,
                );
            }
            if (chosen === 'short') {
                assert.equal(totals[0].total, 47, 'automatic length starts at truthful minimum (47) and stays 47 for Short');
                assert.equal(totals.at(-1).total, 47);
            } else {
                assert.equal(totals[0].total, 47, 'automatic length starts at truthful minimum (47)');
                assert.ok(totals.at(-1).total > 47, `Standard adjusts upward truthfully (${totals.at(-1).total})`);
            }
        }
    });

    it('saves finished parallel revision steps immediately before Stop', async t => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'ahead' });
        assert.equal((await write(server, id)).status, 'completed');
        const answered = Promise.withResolvers();
        let first = null;
        server.model.answers.set('build-revise', async request => {
            const ids = String(request.stepNamespace).split(':').at(-2).split('-');
            if (!first) {
                first = ids;
                const build = await readBuild(server, id);
                const value = Object.fromEntries(slotsFor('script', { ...contextOf(build), again: true }, ids).map(slot => [
                    slot.key,
                    [{ tag: 'narrate', text: 'A sharper, wetter rain beats against the glass.' }, ...slot.speakers.slice(0, 1).map(speaker => ({ tag: 'say', speaker, expression: 'thinking', text: 'Stay here.' }))],
                ]));
                answered.resolve();
                return { text: JSON.stringify({ value, coverage: 'Sharpened the rain.', questions: [], characterChecks: [] }), model: 'mock' };
            }
            return new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true }));
        });
        const started = await run(server, await readBuild(server, id), { action: 'revise', parts: ['script'], instruction: 'Make the rain sharper.' });
        assert.equal(started.status, 202);
        const operation = started.data.generation.operationId;
        await answered.promise;
        await new Promise(resolve => setTimeout(resolve, 150));
        assert.equal((await call(server, 'POST', `/generations/${operation}/stop`, {})).status, 200);
        await settled(server, operation);
        const proposals = (await readBuild(server, id)).proposals.filter(item => item.part === 'script');
        assert.equal(proposals.length, 1, 'finished parallel revision step is kept as a suggestion after Stop');
        assert.ok(first.every(sceneId => proposals[0].after.scenes[sceneId]?.lines?.[0]?.text.includes('sharper')), 'the revised scenes are retained');
    });

    it('resumes an interrupted revision without repeating completed steps, duplicating suggestions, or losing character checks', async t => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'ahead' });
        const selection = createCastSelection(server.root, { items: [{ key: 'mira.png', name: 'Mira', role: 'starter' }] });
        const beforeSeed = await readBuild(server, id);
        const seeded = await call(server, 'PUT', `/builds/${id}`, {
            revision: beforeSeed.revision,
            setup: {
                ...beforeSeed.setup,
                castSelection: { id: selection.id, revision: selection.revision, manifestHash: selection.manifestHash },
            },
        });
        assert.equal(seeded.status, 200, JSON.stringify(seeded.data));
        assert.equal((await write(server, id)).status, 'completed');

        const answered = Promise.withResolvers();
        let firstStepLabel = null;
        let firstIds = null;
        let firstRun = true;
        const retryLabels = [];
        server.model.answers.set('build-revise', async request => {
            const label = String(request.stepNamespace).split(':').at(-2);
            const step = label === 'early' ? label : label.split('-');
            if (firstRun) {
                if (!firstStepLabel && Array.isArray(step)) {
                    firstStepLabel = label;
                    firstIds = step;
                    const build = await readBuild(server, id);
                    const value = Object.fromEntries(slotsFor('script', { ...contextOf(build), again: true }, step).map(slot => [
                        slot.key,
                        [{ tag: 'narrate', text: 'A sharper, wetter rain beats against the glass.' }, ...slot.speakers.slice(0, 1).map(speaker => ({ tag: 'say', speaker, expression: 'thinking', text: 'Stay here.' }))],
                    ]));
                    answered.resolve();
                    return {
                        text: JSON.stringify({
                            value,
                            coverage: 'Sharpened the first batch.',
                            questions: [{ plain: 'Should the storm reach the pantry?', suggestions: ['Yes', 'No'] }],
                            characterChecks: [{ subject: 'mira.png', trait: 'personality', asWritten: 'never lies', proposed: 'Mira tells a white lie to calm the parlour.' }],
                        }),
                        model: 'mock',
                    };
                }
                return new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true }));
            }
            const index = retryLabels.push(label);
            const build = await readBuild(server, id);
            const value = Object.fromEntries(slotsFor('script', { ...contextOf(build), again: true }, step).map(slot => [
                slot.key,
                slot.speakers
                    ? [{ tag: 'narrate', text: 'The storm rattles every latch in the house.' }, ...slot.speakers.slice(0, 1).map(speaker => ({ tag: 'say', speaker, expression: 'thinking', text: 'Listen.' }))]
                    : 'The Storm Ends Early',
            ]));
            return {
                text: JSON.stringify({
                    value,
                    coverage: `Sharpened ${label}.`,
                    questions: index === 1 ? [{ plain: 'Should the lanterns go out together?', suggestions: ['Yes', 'One by one'] }] : [],
                    characterChecks: [],
                }),
                model: 'mock',
            };
        });

        const started = await run(server, await readBuild(server, id), { action: 'revise', parts: ['script'], instruction: 'Make the storm sharper.' });
        assert.equal(started.status, 202, JSON.stringify(started.data));
        const op1 = started.data.generation.operationId;
        await answered.promise;
        await new Promise(resolve => setTimeout(resolve, 150));
        assert.equal((await call(server, 'POST', `/generations/${op1}/stop`, {})).status, 200);
        await settled(server, op1);

        const afterStop = await readBuild(server, id);
        const firstProposals = afterStop.proposals.filter(item => item.part === 'script');
        assert.equal(firstProposals.length, 1, 'one partial suggestion is saved before retry');
        const originalProposalId = firstProposals[0].id;
        assert.ok(afterStop.revisionRun && afterStop.revisionRun.proposalId === originalProposalId, 'revision checkpoint is persisted on disk');
        assert.ok(firstIds.every(sceneId => afterStop.revisionRun.done.includes(`script:${sceneId}`)), 'completed step scenes are recorded in checkpoint');
        assert.equal(afterStop.interview.characterChecks.length, 1, 'character check from completed step persisted immediately before Stop');
        assert.equal(afterStop.interview.characterChecks[0].proposed, 'Mira tells a white lie to calm the parlour.');

        firstRun = false;
        const retried = await call(server, 'POST', `/generations/${op1}/retry`);
        assert.equal(retried.status, 202, JSON.stringify(retried.data));
        const done = await settled(server, retried.data.generation.operationId);
        assert.equal(done.status, 'completed', JSON.stringify(done));
        assert.ok(!retryLabels.includes(firstStepLabel), `already completed step ${firstStepLabel} is not repeated on retry`);
        assert.ok(retryLabels.length > 0, 'remaining steps ran on retry');

        const afterRetry = await readBuild(server, id);
        const finalProposals = afterRetry.proposals.filter(item => item.part === 'script');
        assert.equal(finalProposals.length, 1, 'retry updates the original suggestion without duplicating it');
        assert.equal(finalProposals[0].id, originalProposalId, 'original proposal ID is reused');
        assert.ok(firstIds.every(sceneId => finalProposals[0].after.scenes[sceneId]?.lines?.[0]?.text.includes('sharper')), 'first batch wording stayed intact');
        const otherSceneId = Object.keys(afterRetry.parts.script.value.scenes).find(sceneId => !firstIds.includes(sceneId));
        assert.match(finalProposals[0].after.scenes[otherSceneId].lines[0].text, /rattles every latch/);
        assert.equal(afterRetry.revisionRun, undefined, 'revision checkpoint clears once all steps complete');
        assert.equal(afterRetry.interview.characterChecks.length, 1, 'character check stays deduplicated');
        const raisedQuestions = afterRetry.interview.rounds.flatMap(round => round.questions.map(q => q.plain));
        assert.ok(raisedQuestions.includes('Should the storm reach the pantry?'), 'question from step before Stop was retained and raised');
        assert.ok(raisedQuestions.includes('Should the lanterns go out together?'), 'question from retried step was also raised');
    });

    it('handles a locked-edit race during a revision cleanly without losing finished work or launching further groups', async t => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'ahead' });
        assert.equal((await write(server, id)).status, 'completed');

        const firstAsked = Promise.withResolvers();
        const gate = Promise.withResolvers();
        let held = false;
        let callCount = 0;
        let heldIds = null;
        server.model.answers.set('build-revise', async request => {
            callCount++;
            const label = String(request.stepNamespace).split(':').at(-2);
            const step = label === 'early' ? label : label.split('-');
            if (!held && Array.isArray(step)) {
                held = true;
                heldIds = step;
                firstAsked.resolve();
            }
            if (callCount <= 3) await gate.promise;
            const build = await readBuild(server, id);
            const value = Object.fromEntries(slotsFor('script', { ...contextOf(build), again: true }, step).map(slot => [
                slot.key,
                slot.speakers
                    ? [{ tag: 'narrate', text: 'Candles flicker across the oak table.' }, ...slot.speakers.slice(0, 1).map(speaker => ({ tag: 'say', speaker, expression: 'thinking', text: 'Wait.' }))]
                    : 'An Early Silence',
            ]));
            return { text: JSON.stringify({ value, coverage: 'Revised.', questions: [], characterChecks: [] }), model: 'mock' };
        });

        const started = await run(server, await readBuild(server, id), { action: 'revise', parts: ['script'], instruction: 'Add candlelight.' });
        assert.equal(started.status, 202, JSON.stringify(started.data));
        try {
            await firstAsked.promise;
            // Player edits a scene and locks script while group 1 is in flight.
            const mid = await readBuild(server, id);
            const manualScript = structuredClone(mid.parts.script.value);
            manualScript.scenes[heldIds[0]].lines = [{ tag: 'narrate', text: 'The player locked this scene by hand.' }];
            await save(server, id, { parts: { script: { value: manualScript, locked: true } } });
        } finally {
            gate.resolve();
        }
        const done = await settled(server, started.data.generation.operationId);
        assert.equal(done.status, 'completed', JSON.stringify(done));
        const after = await readBuild(server, id);
        assert.equal(after.parts.script.locked, true);
        assert.equal(after.parts.script.value.scenes[heldIds[0]].lines[0].text, 'The player locked this scene by hand.', 'locked manual edit is untouched');
        assert.ok(callCount <= 3, `later groups were not launched after lock (saw ${callCount} calls)`);
        const late = after.proposals.filter(item => item.part === 'script');
        assert.equal(late.length, 1, 'finished in-flight step saved as one stale suggestion');
        assert.equal(late[0].stale, true, 'suggestion is marked stale after lock/edit race');
        assert.equal(after.revisionRun, undefined, 'revision checkpoint cleared cleanly after lock');
    });

    it('keeps a revision suggestion stale when script is locked then unlocked unchanged between parallel responses', async t => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'ahead' });
        assert.equal((await write(server, id)).status, 'completed');

        const bothArrived = Promise.withResolvers();
        const gate1 = Promise.withResolvers();
        const gate2 = Promise.withResolvers();
        let arrived = 0;
        let firstLabel = null;
        let secondLabel = null;
        server.model.answers.set('build-revise', async request => {
            const label = String(request.stepNamespace).split(':').at(-2);
            const step = label === 'early' ? label : label.split('-');
            arrived += 1;
            const slotIndex = arrived;
            if (slotIndex === 1) firstLabel = label;
            if (slotIndex === 2) secondLabel = label;
            if (arrived >= 2) bothArrived.resolve();
            if (slotIndex === 1) await gate1.promise;
            else await gate2.promise;
            const build = await readBuild(server, id);
            const value = Object.fromEntries(slotsFor('script', { ...contextOf(build), again: true }, step).map(slot => [
                slot.key,
                slot.speakers
                    ? [{ tag: 'narrate', text: `Candlelight shifts across ${label}.` }, ...slot.speakers.slice(0, 1).map(speaker => ({ tag: 'say', speaker, expression: 'thinking', text: 'Wait.' }))]
                    : 'An Early Silence',
            ]));
            return { text: JSON.stringify({ value, coverage: 'Revised.', questions: [], characterChecks: [] }), model: 'mock' };
        });

        const started = await run(server, await readBuild(server, id), { action: 'revise', parts: ['script'], instruction: 'Add candlelight.' });
        assert.equal(started.status, 202, JSON.stringify(started.data));
        try {
            await bothArrived.promise;
            assert.ok(firstLabel && secondLabel);
            // Lock script without editing it, let step 1 save while locked, then unlock unchanged before step 2 saves.
            await save(server, id, { parts: { script: { locked: true } } });
            gate1.resolve();
            for (let wait = 0; wait < 40; wait++) {
                const mid = await readBuild(server, id);
                if (mid.proposals.some(item => item.part === 'script')) break;
                await new Promise(resolve => setTimeout(resolve, 25));
            }
            const mid = await readBuild(server, id);
            assert.equal(mid.proposals.filter(item => item.part === 'script')[0]?.stale, true, 'first response saved stale while locked');
            await save(server, id, { parts: { script: { locked: false } } });
        } finally {
            gate1.resolve();
            gate2.resolve();
        }
        const done = await settled(server, started.data.generation.operationId);
        assert.equal(done.status, 'completed', JSON.stringify(done));
        const after = await readBuild(server, id);
        assert.equal(after.parts.script.locked, false, 'script stays unlocked and unchanged');
        const late = after.proposals.filter(item => item.part === 'script');
        assert.equal(late.length, 1, 'both parallel responses merged into one suggestion');
        assert.equal(late[0].stale, true, 'unlocking unchanged between parallel responses cannot make a stale suggestion fresh again');
        assert.notEqual(late[0].before, valueHash(after.parts.script.value), 'the marker that keeps it stale is preserved');
        assert.equal(late[0].moved, undefined, 'nothing it was written from changed');
    });

    it('combines complementary scenes across first reply (A,B) and repair (B,C) into complete A,B,C', async t => {
        const { server, id, answer } = await begun(t, { focus: 'romance', script: 'ahead' });
        let targetIds = null;
        let attempts = 0;
        server.model.answers.set('build-script', async request => {
            const ids = stepOf(request);
            const raw = await answer(request);
            if (!targetIds && Array.isArray(ids) && ids.length === 3) targetIds = ids;
            if (targetIds && Array.isArray(ids) && targetIds.every(sid => ids.includes(sid))) {
                attempts += 1;
                const parsed = JSON.parse(raw.text);
                // First attempt drops scene C (keeps A and B valid); repair drops scene A (keeps B and C valid).
                const badId = attempts === 1 ? targetIds[2] : targetIds[0];
                delete parsed.value[`${badId}.lines`];
                return { text: JSON.stringify(parsed), model: 'mock' };
            }
            return raw;
        });
        const done = await write(server, id);
        assert.equal(done.status, 'completed', JSON.stringify(done));
        assert.equal(attempts, 2, 'one initial attempt plus one repair combined into a complete step');
        assert.deepEqual(done.result.failed, [], 'no scene failed after combining complementary replies');
        const after = await readBuild(server, id);
        for (const sid of targetIds) {
            assert.ok(after.parts.script.value.scenes[sid]?.lines?.length > 0, `scene ${sid} preserved in combined result`);
        }
        assert.equal((await call(server, 'POST', '/drafts', { buildId: id })).status, 201);
    });

    it('never discards manual press text or deduction hints during automatic chapter layout', async t => {
        const manualPress = 'She swears the pantry key stayed in her apron pocket all evening.';
        const manualHint = 'Compare the soot on the candlestick with the cellar grate.';
        const manual = {
            testimonies: [{
                id: 'hearing-1',
                title: '',
                witness: 'bryony-sallow',
                scene: 'c1s3',
                statements: [{ id: 's1', text: '', press: { gist: manualPress } }],
                contradictions: [],
                routes: { skill: { text: '' }, costly: { text: '', says: '' } },
            }],
            deductions: [{
                id: 'deduction-1',
                scene: 'c1s4',
                question: '',
                answer: '',
                hints: [manualHint, '', ''],
                reveal: '',
                missed: '',
            }],
        };

        // Case A: player lays out chapters, adds only manual press text and a deduction hint, then writes the rest.
        const { server, id } = await begun(t, { focus: 'mystery', script: 'live' });
        const worldStart = await run(server, await readBuild(server, id), { action: 'write', parts: ['premise', 'core', 'cast', 'places', 'facts', 'loot'] });
        assert.equal(worldStart.status, 202, JSON.stringify(worldStart.data));
        const worldDone = await settled(server, worldStart.data.generation.operationId);
        assert.equal(worldDone.status, 'completed', JSON.stringify(worldDone));
        const laid = await call(server, 'POST', `/builds/${id}/frame`, { revision: (await readBuild(server, id)).revision });
        assert.equal(laid.status, 200, JSON.stringify(laid.data));
        await save(server, id, { parts: { testimonies: { value: manual } } });
        const keptOnFrame = await write(server, id);
        assert.equal(keptOnFrame.status, 'completed', JSON.stringify(keptOnFrame));
        const afterFrame = await readBuild(server, id);
        assert.equal(afterFrame.parts.testimonies.value.testimonies[0].statements[0].press.gist, manualPress, 'manual press text survived write over blank-titled frame');
        assert.equal(afterFrame.parts.testimonies.value.deductions[0].hints[0], manualHint, 'manual deduction hint survived write over blank-titled frame');

        // Case B: scenes is still empty while testimonies holds manual press & hint -> automatic layout refuses to wipe testimonies.
        const fresh = await begun(t, { focus: 'mystery', script: 'live' });
        await save(fresh.server, fresh.id, { parts: { testimonies: { value: manual } } });
        const refused = await write(fresh.server, fresh.id);
        assert.equal(refused.status, 'failed', JSON.stringify(refused));
        assert.ok(refused.result.failed.some(item => item.reason === 'frame_not_empty'), JSON.stringify(refused.result));
        const afterRefused = await readBuild(fresh.server, fresh.id);
        assert.equal(afterRefused.parts.testimonies.value.testimonies[0].statements[0].press.gist, manualPress, 'manual press text not discarded when layout runs');
        assert.equal(afterRefused.parts.testimonies.value.deductions[0].hints[0], manualHint, 'manual deduction hint not discarded when layout runs');
    });

    it('names a part once when the chapters cannot be laid out', async t => {
        const { server, id } = await begun(t, { focus: 'romance' });
        server.model.answers.set('build-premise', () => ({ text: '{ "value": {} }', model: 'm' }));
        const done = await write(server, id);
        assert.equal(done.status, 'failed');
        const parts = done.result.failed.map(entry => entry.part);
        assert.deepEqual(parts, [...new Set(parts)]);
        assert.ok(parts.includes('premise'));
        assert.deepEqual(done.result.waiting, [...new Set(done.result.waiting)]);
    });

    it('waits to lay out a mystery until Facts succeeds, so Retry still creates hearings', async t => {
        const { server, id, answer } = await begun(t, { focus: 'mystery', script: 'live' });
        server.model.answers.set('build-facts', () => ({ text: 'I would rather not.', model: 'm' }));
        const first = await start(server, id);
        const failed = await settled(server, first);
        assert.equal(failed.status, 'failed');
        assert.ok(failed.result.failed.some(entry => entry.part === 'facts'));
        const mid = await readBuild(server, id);
        assert.equal(mid.parts.scenes.value.scenes.length, 0, 'chapters are not laid out without facts');
        assert.equal(mid.parts.testimonies.value.testimonies.length, 0);

        server.model.answers.set('build-facts', answer);
        const retried = await call(server, 'POST', `/generations/${first}/retry`);
        assert.equal(retried.status, 202, JSON.stringify(retried.data));
        const done = await settled(server, retried.data.generation.operationId);
        assert.equal(done.status, 'completed', JSON.stringify(done));
        const after = await readBuild(server, id);
        assert.ok(after.parts.facts.value.length >= 2, 'facts are restored on retry');
        assert.ok(after.parts.testimonies.value.testimonies.length > 0, 'hearings are created once facts exist');
        assert.equal((await call(server, 'POST', '/drafts', { buildId: id })).status, 201);
    });

    for (const kind of ['revision', 'polish']) {
        it(`confirming a stale script ${kind} keeps unrelated manual edits all the way into Play`, async t => {
            const { server, id, answer } = await begun(t, { focus: 'romance', script: 'ahead', ...(kind === 'polish' ? { polish: true } : {}) });
            if (kind === 'revision') {
                const draftDone = await write(server, id);
                assert.equal(draftDone.status, 'completed', JSON.stringify(draftDone));
            }
            const before = await readBuild(server, id);
            const targetStep = kind === 'revision'
                ? kamigeSteps('script', before, true).find(step => Array.isArray(step) && step.length >= 2)
                : null;
            const asked = Promise.withResolvers();
            const gate = Promise.withResolvers();
            let chosen = targetStep;
            let held = false;
            const modKey = kind === 'revision' ? 'build-revise' : null;
            server.model.answers.set(modKey, async request => {
                const prompt = request.messages.map(m => m.content).join('\n');
                const pass = String(request.stepNamespace).split(':').at(-1);
                if (kind === 'polish' && (pass !== 'proofread' || !/kamige build: script\./.test(prompt))) {
                    return { text: JSON.stringify({ value: {} }), model: 'mock' };
                }
                const seg = kind === 'polish'
                    ? String(request.stepNamespace).split(':')[3]?.replace(/^polish-script-/, '')
                    : String(request.stepNamespace).split(':').at(-2);
                const ids = seg === 'early' ? 'early' : seg?.split('-');
                const current = await readBuild(server, id);
                const slots = slotsFor('script', { ...contextOf(current), again: true }, ids);
                if (!Array.isArray(ids) || ids.length < 2) {
                    return kind === 'revision'
                        ? { text: JSON.stringify({ value: Object.fromEntries(slots.map(slot => [slot.key, slot.now])), coverage: 'Kept.', questions: [], characterChecks: [] }), model: 'mock' }
                        : { text: JSON.stringify({ value: {} }), model: 'mock' };
                }
                if (!chosen) chosen = ids;
                if (ids[0] === chosen[0] && !held) {
                    held = true;
                    asked.resolve();
                    await gate.promise;
                    const value = Object.fromEntries(slots.map(slot => {
                        if (slot.key === `${chosen[0]}.lines`) {
                            return [slot.key, slot.now.map((line, i) => i === 0 ? { ...line, text: `Model changed ${kind} line for A.` } : line)];
                        }
                        return [slot.key, slot.now];
                    }));
                    return { text: JSON.stringify({ value, coverage: 'Tightened scene A.', questions: [], characterChecks: [] }), model: 'mock' };
                }
                if (kind === 'revision') {
                    return { text: JSON.stringify({ value: Object.fromEntries(slots.map(slot => [slot.key, slot.now])), coverage: 'Kept.', questions: [], characterChecks: [] }), model: 'mock' };
                }
                return { text: JSON.stringify({ value: {} }), model: 'mock' };
            });
            if (kind === 'polish') {
                server.model.answers.set('humanise', () => ({ text: JSON.stringify({ value: {} }), model: 'mock' }));
            }

            const started = kind === 'revision'
                ? await run(server, before, { action: 'revise', parts: ['script'], instruction: 'Tighten only scene A.' })
                : await run(server, before, { action: 'write' });
            assert.equal(started.status, 202, JSON.stringify(started.data));
            let sceneA;
            let sceneB;
            const manualB = 'Player hand-edited scene B after the snapshot.';
            try {
                await asked.promise;
                const mid = await readBuild(server, id);
                [sceneA, sceneB] = chosen;
                const editedScript = structuredClone(mid.parts.script.value);
                editedScript.scenes[sceneB].lines[0].text = manualB;
                await save(server, id, { parts: { script: { value: editedScript } } });
            } finally {
                gate.resolve();
            }
            const done = await settled(server, started.data.generation.operationId);
            assert.equal(done.status, 'completed', JSON.stringify(done));

            const waiting = await readBuild(server, id);
            const proposal = waiting.proposals.find(entry => entry.part === 'script');
            assert.ok(proposal, 'script suggestion is waiting');
            assert.equal(proposal.stale, true, 'suggestion is marked stale after manual edit to scene B');
            assert.deepEqual(proposal.only?.scenes, [sceneA], 'only the changed scene A is in proposal.only.scenes');

            const accepted = await call(server, 'POST', `/builds/${id}/proposals/${proposal.id}/accept`, { revision: waiting.revision, confirmStale: true });
            assert.equal(accepted.status, 200, JSON.stringify(accepted.data));

            const afterAccept = await readBuild(server, id);
            assert.equal(afterAccept.parts.script.value.scenes[sceneA].lines[0].text, `Model changed ${kind} line for A.`, 'scene A took the model wording');
            assert.equal(afterAccept.parts.script.value.scenes[sceneB].lines[0].text, manualB, 'scene B kept the player manual edit');

            const play = await call(server, 'POST', '/drafts', { buildId: id });
            assert.equal(play.status, 201, JSON.stringify(play.data));
            const world = readDraftWorld(server.root, play.data.draft.id);
            const playable = world?.sealed?.kamige?.scripts?.scenes ?? {};
            assert.equal(playable?.[sceneA]?.lines?.[0]?.text, `Model changed ${kind} line for A.`, 'Play compiled scene A change');
            assert.equal(playable?.[sceneB]?.lines?.[0]?.text, manualB, 'Play preserved unrelated manual edit in scene B');
        });
    }

    for (const interruption of ['stop', 'restart']) {
        it(`keeps character checks and questions from initial drafting across ${interruption} and resume without duplicates`, async t => {
            const { server, id, answer } = await begun(t, { focus: 'romance' });
            const selection = createCastSelection(server.root, { items: [{ key: 'mira.png', name: 'Mira', role: 'starter' }] });
            const setup = structuredClone((await readBuild(server, id)).setup);
            setup.gm = 'bella';
            setup.castSelection = { id: selection.id, revision: selection.revision, manifestHash: selection.manifestHash };
            await save(server, id, { setup });

            const firstCheck = {
                subject: 'mira.png',
                trait: 'personality',
                asWritten: 'never lies',
                proposed: 'Mira hides a nervous tell when pressed.',
            };
            const laterCheck = {
                subject: 'mira.png',
                trait: 'personality',
                asWritten: 'never lies',
                proposed: 'Mira speaks in terse half-sentences when nervous.',
            };
            const firstQuestion = { plain: 'Should the supper take place before midnight?', suggestions: ['Before midnight', 'At dawn'] };
            const laterQuestion = { plain: 'Should the host stay silent until dessert?', suggestions: ['Stay silent', 'Speak early'] };

            const coreArrived = Promise.withResolvers();
            const holdCore = Promise.withResolvers();
            let interrupted = false;
            server.model.answers.set('build-ask', () => ({
                text: JSON.stringify({
                    greeting: 'Two quick things before we lock the board.',
                    questions: [
                        { id: 'q-1', text: 'Should the inn stay snowed in until morning?' },
                        { id: 'q-2', text: 'Who lit the pantry lamp first?' },
                    ],
                }),
                model: 'mock',
            }));
            server.model.answers.set('build-premise', async request => {
                const raw = await answer(request);
                const parsed = JSON.parse(raw.text);
                parsed.questions = [firstQuestion];
                parsed.characterChecks = [firstCheck];
                return { text: JSON.stringify(parsed), model: 'mock' };
            });
            server.model.answers.set('build-core', async request => {
                if (!interrupted) {
                    coreArrived.resolve();
                    if (interruption === 'stop') {
                        return new Promise((_, reject) => {
                            request.signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true });
                        });
                    }
                    await holdCore.promise;
                    return { text: '{}', model: 'mock' };
                }
                const raw = await answer(request);
                const parsed = JSON.parse(raw.text);
                parsed.questions = [laterQuestion];
                parsed.characterChecks = [firstCheck, laterCheck];
                return { text: JSON.stringify(parsed), model: 'mock' };
            });
            server.model.answers.set('build-ask', request => {
                const prompt = request.messages.map(m => m.content).join('\n');
                const ids = [...new Set([...prompt.matchAll(/\b(q-\d+)\b/g)].map(m => m[1]))];
                return {
                    text: JSON.stringify({
                        greeting: 'A couple of quick checks before we lay the table.',
                        questions: ids.map((qid, idx) => ({ id: qid, text: `Tell me question ${idx + 1}.` })),
                    }),
                    model: 'mock',
                };
            });

            const operation = await start(server, id);
            await coreArrived.promise;
            while ((await readBuild(server, id)).parts.premise.status !== 'drafted') {
                await new Promise(resolve => setTimeout(resolve, 20));
            }

            if (interruption === 'stop') {
                await call(server, 'POST', `/generations/${operation}/stop`);
                await settled(server, operation);
            } else {
                testing.restart();
                holdCore.resolve();
                await testing.idle();
            }

            const mid = await readBuild(server, id);
            assert.equal(mid.parts.premise.status, 'drafted', 'premise finished before interruption');
            assert.equal(mid.interview.characterChecks.length, 1, 'character check from premise is already persisted');
            assert.equal(mid.interview.characterChecks[0].proposed, firstCheck.proposed);
            assert.equal(mid.interview.rounds.length, 1, 'question from premise is already persisted in an open round');
            assert.equal(mid.interview.rounds[0].questions[0].plain, firstQuestion.plain);

            interrupted = true;
            const done = await retry(server, operation);
            assert.equal(done.status, 'completed', JSON.stringify(done));

            const after = await readBuild(server, id);
            const checks = after.interview.characterChecks.map(entry => entry.proposed);
            assert.deepEqual(checks, [firstCheck.proposed, laterCheck.proposed], 'both checks kept with zero duplicates');
            const writeRounds = after.interview.rounds.filter(round => round.step === 'write');
            assert.equal(writeRounds.length, 1, 'all write questions merged into one round');
            assert.deepEqual(
                writeRounds[0].questions.map(q => q.plain),
                [firstQuestion.plain, laterQuestion.plain],
                'both pre-interruption and post-resume questions kept without duplicates',
            );
            assert.ok(writeRounds[0].greeting, 'the merged write round is voiced once drafting finishes');
        });
    }

    it('writes nothing into parts somebody has written or locked before', async t => {
        const { server, id } = await begun(t, { focus: 'mystery' });
        const loot = ['A brass key', 'A torn menu', 'A silver bell'];
        await save(server, id, { parts: { loot: { value: loot } } });
        await start(server, id).then(operation => settled(server, operation));
        assert.deepEqual((await readBuild(server, id)).parts.loot.value, loot);
        assert.ok(!server.model.calls.includes('build-loot'));
    });
});

describe('Asking for a change to a kamige', () => {
    /** What one step of a revision may change, and which step it is. */
    async function asked(server, id, part, request, chip) {
        const pieces = String(request.stepNamespace).split(':');
        const label = pieces.at(pieces.findIndex(piece => piece === 'build-revise') - 1);
        const step = part === 'talks' ? Number(label) : part === 'script' ? (label === 'early' ? label : label.split('-')) : undefined;
        if (!KAMIGE_WORD_PARTS.includes(part)) return { step, slots: [] };
        return { step, slots: slotsFor(part, { ...contextOf(await readBuild(server, id)), again: true, chip }, step) };
    }
    /** Runs one revision whose steps answer with `words(slots, step)`; null stands for a reply that is no use. */
    async function revise(server, id, part, words, { instruction = 'Make it warmer.', chip, during = async () => {} } = {}) {
        server.model.answers.set('build-revise', async request => {
            const { slots, step } = await asked(server, id, part, request, chip);
            const value = words(slots, step);
            await during();
            return { text: value ? JSON.stringify({ value, coverage: 'Changed what was asked.', questions: [], characterChecks: [] }) : 'I would rather not.', model: 'mock' };
        });
        const started = await run(server, await readBuild(server, id), { action: 'revise', parts: [part], ...(chip ? { chip } : { instruction }) });
        assert.equal(started.status, 202, JSON.stringify(started.data));
        return { done: await settled(server, started.data.generation.operationId), build: await readBuild(server, id) };
    }
    const accept = async (server, build) => {
        const used = await call(server, 'POST', `/builds/${build.id}/proposals/${build.proposals[0].id}/accept`, { revision: build.revision });
        assert.equal(used.status, 200, JSON.stringify(used.data));
        return readBuild(server, build.id);
    };
    const plays = async (server, id) => {
        const begins = await call(server, 'POST', '/drafts', { buildId: id });
        assert.equal(begins.status, 201, JSON.stringify(begins.data).slice(0, 1500));
    };

    it('changes the words that were asked for and nothing else', async t => {
        const { server, id } = await begun(t, { focus: 'both' });
        await write(server, id);
        const { value } = (await readBuild(server, id)).parts.scenes;
        const { done, build } = await revise(server, id, 'scenes', slots => ({ [slots.find(slot => slot.now === value.scenes[0].title).key]: 'The Lamp Room' }), { instruction: 'Call the first scene after the lamp room.' });
        assert.equal(done.status, 'completed', JSON.stringify(done).slice(0, 1500));
        assert.match(JSON.stringify(server.model.requests.at(-1)), /Call the first scene after the lamp room\./);
        assert.deepEqual(build.parts.scenes.value, value, 'the part itself waits for the player');
        const wanted = structuredClone(value);
        wanted.scenes[0].title = 'The Lamp Room';
        assert.equal(build.proposals.length, 1);
        assert.deepEqual(build.proposals[0].after, wanted);
        assert.deepEqual((await accept(server, build)).parts.scenes.value, wanted);
        await plays(server, id);
    });

    it('asks for the lines chapter by chapter and offers them as one suggestion', async t => {
        const { server, id } = await begun(t, { focus: 'romance' });
        await write(server, id);
        const { value } = (await readBuild(server, id)).parts.talks;
        const before = server.model.calls.length;
        const { done, build } = await revise(server, id, 'talks', (slots, step) => (step === 2 ? {} : { [slots[0].key]: `New words ${step}` }));
        assert.equal(done.status, 'completed', JSON.stringify(done).slice(0, 1500));
        assert.ok(server.model.calls.length - before > 1);
        assert.equal(build.proposals.length, 1);
        const flat = talks => Object.entries(talks).flatMap(([scene, lines]) => lines.flatMap(line => Object.entries(line).map(([key, held]) => [scene, line.id, key, held])));
        const after = flat(build.proposals[0].after);
        const changed = flat(value).flatMap((entry, at) => (JSON.stringify(entry) === JSON.stringify(after[at]) ? [] : [after[at][3]]));
        assert.deepEqual(changed, ['New words 1', 'New words 3']);
        assert.equal(after.length, flat(value).length);
    });

    it('keeps what came back when one step of a script fails', async t => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'ahead' });
        await write(server, id);
        const { value } = (await readBuild(server, id)).parts.script;
        const first = Object.keys(value.scenes)[0];
        const { done, build } = await revise(server, id, 'script', (slots, step) => (step.includes(first) ? null : Object.fromEntries(Object.entries(replyTo(slots)).map(([key, held]) => [key,
            Array.isArray(held) ? held.map(line => ({ ...line, text: `${line.text} Again.` })) : held.slice(1)]))), { chip: 'write-again' });
        assert.equal(done.status, 'failed');
        assert.ok(done.result.failed[0].scenes.includes(first));
        const { after } = build.proposals[0];
        assert.deepEqual(after.scenes[first], value.scenes[first]);
        const last = Object.keys(value.scenes).at(-1);
        assert.match(after.scenes[last].lines[0].text, /Again\.$/);
        assert.deepEqual(Object.keys(after.scenes), Object.keys(value.scenes));
        assert.deepEqual(build.parts.script.value, value);
    });

    for (const [name, change] of [['edited', { value: null }], ['locked', { locked: true }]]) {
        it(`marks a suggestion as out of date when the part was ${name} meanwhile`, async t => {
            const { server, id } = await begun(t, { focus: 'romance' });
            await write(server, id);
            const own = structuredClone((await readBuild(server, id)).parts.scenes.value);
            own.scenes[1].title = 'My Own Title';
            const during = async () => {
                const { revision } = await readBuild(server, id);
                const saved = await call(server, 'PUT', `/builds/${id}`, { revision, parts: { scenes: change.locked ? change : { value: own } } });
                assert.equal(saved.status, 200, JSON.stringify(saved.data));
            };
            const { build } = await revise(server, id, 'scenes', slots => ({ [slots[0].key]: 'The Lamp Room' }), { during });
            assert.equal(build.proposals.length, 1);
            assert.equal(build.proposals[0].stale, true);
            assert.equal(build.parts.scenes.value.scenes[1].title === 'My Own Title', name === 'edited');
            const refused = await call(server, 'POST', `/builds/${id}/proposals/${build.proposals[0].id}/accept`, { revision: build.revision });
            assert.equal(refused.status, 409, JSON.stringify(refused.data));
        });
    }

    it('takes a new name through the whole story once it is used', async t => {
        const { server, id } = await begun(t, { focus: 'romance' });
        await write(server, id);
        const old = await readBuild(server, id);
        const { done, build } = await revise(server, id, 'cast', () => old.parts.cast.value.map((person, at) => ({ name: at ? person.name : 'Makiri Vale', role: person.role, secret: person.secret, disposition: person.disposition })));
        assert.equal(done.status, 'completed', JSON.stringify(done).slice(0, 1500));
        const used = await accept(server, build);
        assert.equal(used.parts.cast.value[0].name, 'Makiri Vale');
        const gone = Object.keys(old.parts.bonds.value.people)[0];
        assert.ok(Object.hasOwn(used.parts.bonds.value.people, 'makiri-vale'), JSON.stringify(Object.keys(used.parts.bonds.value.people)));
        assert.ok(!JSON.stringify([used.parts.scenes.value, used.parts.talks.value, used.parts.routes.value]).includes(`"npc":"${gone}"`));
        await plays(server, id);
    });

    it('says so when nothing was changed', async t => {
        const { server, id } = await begun(t, { focus: 'romance' });
        await write(server, id);
        const { done, build } = await revise(server, id, 'talks', () => ({}));
        assert.equal(done.status, 'failed');
        assert.match(done.result.failed[0].detail, /changed nothing in this part/);
        assert.equal(build.proposals.length, 0);
    });

    it('has nothing to revise in a part without words', async t => {
        const { server, id } = await begun(t, { focus: 'romance' });
        const refused = await run(server, await readBuild(server, id), { action: 'revise', parts: ['scenes'], instruction: 'Make it warmer.' });
        assert.deepEqual([refused.status, refused.data.message], [409, 'This part is empty. Write it first, then ask for a change.']);
    });

    it('uses the selected house Game Master bond sheet when gm-avatar is bonded', async t => {
        const { server, id } = await begun(t, { focus: 'romance' });
        await write(server, id);
        const before = await readBuild(server, id);
        const bonded = [GM_AVATAR_ID, before.brief.kamige.bonded[0]];
        // A Game Master counts as one of the bondable people only while they
        // are put in the story.
        const updated = await call(server, 'PUT', `/builds/${id}`, {
            revision: before.revision,
            setup: { gm: 'beau', gmInStory: true },
            brief: { ...before.brief, kamige: { ...before.brief.kamige, bonded } },
        });
        assert.equal(updated.status, 200, JSON.stringify(updated.data));
        assert.ok(updated.data.names.people.some(person => person.id === GM_AVATAR_ID), 'the house Game Master is one of the people while in the story');
        let askedKeys = [];
        server.model.answers.set('build-revise', async request => {
            const promptText = JSON.stringify(request.messages);
            askedKeys = [...promptText.matchAll(/- \\"([^"\\]+)\\"/g)].map(match => match[1]);
            const current = await readBuild(server, id);
            const slots = slotsFor('bonds', { ...contextOf(current), gm: { id: 'beau', kind: 'house' }, again: true });
            const raw = replyTo(slots);
            const changed = Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, typeof value === 'string' ? `${value} (revised)` : value]));
            return { text: JSON.stringify({ value: changed, coverage: 'Wrote bonds.', questions: [], characterChecks: [] }), model: 'mock' };
        });
        const started = await run(server, await readBuild(server, id), { action: 'revise', parts: ['bonds'], chip: 'write-again' });
        assert.equal(started.status, 202, JSON.stringify(started.data));
        const done = await settled(server, started.data.generation.operationId);
        assert.equal(done.status, 'completed', JSON.stringify(done));
        assert.ok(!askedKeys.some(key => key.startsWith(`${GM_AVATAR_ID}.`)), `gm-avatar uses Beau house sheet instead of model slots: ${askedKeys.join(', ')}`);
        const built = await readBuild(server, id);
        const gmBond = built.proposals[0]?.after?.people?.[GM_AVATAR_ID];
        assert.ok(gmBond, 'gm-avatar bond sheet present in proposal');
        assert.equal(gmBond.routeType, 'Secret Admirer', 'Beau hand-written house bond sheet is used');
        assert.match(gmBond.words.want, /coat and the tray/);
        const turnedOut = await call(server, 'PUT', `/builds/${id}`, {
            revision: (await readBuild(server, id)).revision,
            setup: { gm: 'beau', gmInStory: false },
        });
        assert.equal(turnedOut.status, 200, JSON.stringify(turnedOut.data));
        assert.ok(!turnedOut.data.names.people.some(person => person.id === GM_AVATAR_ID), 'the house Game Master leaves the people when turned out of the story');
        assert.deepEqual(turnedOut.data.build.brief.kamige.bonded, bonded, 'the choice stays in the Brief for when they are put back');
    });

    it('preserves a pinned sample scene across an opening revision', async t => {
        const { server, id } = await begun(t, { focus: 'romance' });
        await write(server, id);
        const pinned = { text: '@narrate: Rain rattles the conservatory glass.' };
        const seeded = await call(server, 'PUT', `/builds/${id}`, {
            revision: (await readBuild(server, id)).revision,
            parts: { opening: { value: { direction: 'Begin in the conservatory.', pinned } } },
        });
        assert.equal(seeded.status, 200, JSON.stringify(seeded.data));
        const { done, build } = await revise(server, id, 'opening', () => ({ direction: 'Begin at midnight in the conservatory.' }));
        assert.equal(done.status, 'completed', JSON.stringify(done));
        assert.equal(build.proposals[0].after.pinned?.text, pinned.text, 'proposal preserves pinned sample');
        const used = await accept(server, build);
        assert.equal(used.parts.opening.value.direction, 'Begin at midnight in the conservatory.');
        assert.equal(used.parts.opening.value.pinned?.text, pinned.text, 'accepted opening revision keeps pinned sample');
    });
});

describe('Checking a kamige', () => {
    /** Runs the check; `judge(key, data, request)` answers one question, null for a reply that is no use. */
    async function check(server, id, judge) {
        const before = await readBuild(server, id);
        const from = server.model.requests.length;
        server.model.answers.set('build-review', request => {
            const text = JSON.stringify(request.messages);
            const keys = [...new Set([...text.matchAll(/- \\"(q\d+)\\": /g)].map(match => match[1]))];
            const answers = keys.map(key => [key, judge(key, text, request)]);
            return { text: answers.some(([, answer]) => answer === null) ? 'I would rather not.' : JSON.stringify({ answers: Object.fromEntries(answers) }), model: 'mock' };
        });
        const started = await run(server, before, { action: 'review' });
        assert.equal(started.status, 202, JSON.stringify(started.data));
        const done = await settled(server, started.data.generation.operationId);
        const after = await readBuild(server, id);
        assert.deepEqual([after.revision, after.parts], [before.revision, before.parts], 'a check changes nothing');
        return { done, requests: server.model.requests.slice(from).filter(request => moduleOf(request) === 'build-review'), build: after };
    }
    const no = { answer: 'no', why: '', suggestion: '' };
    const written = async (t, kamige) => {
        const { server, id } = await begun(t, kamige);
        assert.equal((await write(server, id)).status, 'completed');
        return { server, id };
    };

    it('asks one narrow question for each contradiction, clue and written scene, and finds nothing in a sound story', async t => {
        const { server, id } = await written(t, { focus: 'both', script: 'ahead' });
        const { done, requests, build } = await check(server, id, () => no);
        assert.equal(done.status, 'completed', JSON.stringify(done));
        assert.deepEqual(done.result.findings, []);
        assert.equal(done.result.reviewedRevision, build.revision);
        const text = requests.map(request => JSON.stringify(request.messages)).join('\n');
        const count = words => text.split(words).length - 1;
        const { testimonies } = build.parts.testimonies.value;
        assert.equal(count('Can both be true?'), testimonies.flatMap(hearing => hearing.contradictions).length);
        assert.equal(count('Read only this clue and this person.'), Object.values(build.parts.bonds.value.people).flatMap(sheet => Object.values(sheet.clues ?? {}).filter(Boolean)).length);
        assert.equal(count('Check this scene part by part'), build.parts.scenes.value.scenes.length);
        const contradiction = requests.find(request => JSON.stringify(request.messages).includes('Can both be true?'));
        assert.match(JSON.stringify(contradiction.messages), /when they cannot both be true, nothing is wrong and the answer is no/);
        const speaker = namesOf(build).people.find(person => person.id === testimonies[0].npc).name;
        assert.ok(contradiction.messages.at(-1).content.includes(`"speaker":${JSON.stringify(speaker)}`), 'the judge is told who says it');
        assert.ok(!JSON.stringify(contradiction.messages).includes(testimonies[0].statements[1].text), 'only the one statement is shown');
    });

    it('checks narration presence, witness identity, per-branch knowledge and identifies scenes by id', async t => {
        const { server, id } = await written(t, { focus: 'both', script: 'ahead' });
        const build = await readBuild(server, id);
        const scenesValue = structuredClone(build.parts.scenes.value);
        const hearingScene = scenesValue.scenes.find(scene => scene.testimony);
        const otherScene = scenesValue.scenes.find(scene => scene.id !== hearingScene.id);
        otherScene.title = hearingScene.title;
        const saved = await call(server, 'PUT', `/builds/${id}`, { revision: build.revision, parts: { scenes: { value: scenesValue } } });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        const { done, requests } = await check(server, id, (key, _text, request) => {
            const raw = request.messages.map(msg => msg.content).join('\n');
            const match = raw.match(new RegExp(`<data[^>]*key="${key}"[^>]*>([\\s\\S]*?)</data>`));
            if (match?.[1]?.includes(`"sceneId":"${hearingScene.id}"`)) {
                return { answer: 'yes', why: 'An absent person speaks in narration.', suggestion: 'Remove the absent person.' };
            }
            return no;
        });
        assert.equal(done.status, 'completed', JSON.stringify(done));
        const sceneReq = requests.find(req => req.messages.some(msg => String(msg.content).includes(`"sceneId":"${hearingScene.id}"`)));
        assert.ok(sceneReq, 'a check request was sent for the hearing scene');
        const raw = sceneReq.messages.map(msg => msg.content).join('\n');
        assert.match(raw, /peopleAbsent/, 'absent cast members are listed explicitly');
        assert.match(raw, /witness/, 'the testimony witness is named explicitly');
        assert.match(raw, /"part":"opening"/, 'opening lines are checked as their own part');
        const scriptFindings = done.result.findings.filter(finding => finding.part === 'script');
        assert.equal(scriptFindings.length, 1);
        assert.equal(scriptFindings[0].at, hearingScene.id, 'scene findings carry the scene id, not just the title');
    });

    it('checks a script recall against its required earlier conversation, not an optional line or earlier tellings', async t => {
        const { server, id } = await written(t, { focus: 'both', script: 'ahead', loops: true });
        const build = await readBuild(server, id);
        const { scenes } = build.parts.scenes.value;
        const talks = build.parts.talks.value;
        let recalled = null;
        for (const scene of scenes) {
            const at = scenes.indexOf(scene);
            for (const earlier of scenes.slice(0, at)) {
                const required = (earlier.required ?? []).map(lineId => (talks[earlier.id] ?? []).find(line => line.id === lineId)).find(line => line && !line.when);
                const optional = (talks[earlier.id] ?? []).find(line => line.id !== required?.id && (line.when || !(earlier.required ?? []).includes(line.id)));
                if (required && optional && !earlier.when && ['common', scene.route].includes(earlier.route) && build.parts.script.value.scenes[scene.id]?.lines?.length) {
                    recalled = { scene, earlier, required, optional };
                    break;
                }
            }
            if (recalled) break;
        }
        assert.ok(recalled, 'the authentic drafted build contains guaranteed and optional earlier talks');
        const script = structuredClone(build.parts.script.value);
        const lines = script.scenes[recalled.scene.id].lines;
        lines[0].recalls = recalled.required.id;
        const optionalLine = { ...lines[0], recalls: recalled.optional.id };
        lines.splice(1, 0, optionalLine);
        const saved = await call(server, 'PUT', `/builds/${id}`, { revision: build.revision, parts: { script: { value: script } } });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));

        const { done, requests } = await check(server, id, () => no);
        assert.equal(done.status, 'completed', JSON.stringify(done));
        const request = requests.find(item => item.messages.some(message => String(message.content).includes(`"sceneId":"${recalled.scene.id}"`)));
        assert.ok(request, 'the saved build sends its recalled scene to the checker');
        const raw = request.messages.map(message => message.content).join('\n');
        const shown = [...raw.matchAll(/<data[^>]*key="q\d+"[^>]*>([\s\S]*?)<\/data>/g)]
            .map(match => JSON.parse(match[1])).find(value => value.sceneId === recalled.scene.id);
        assert.ok(shown, 'the checker question contains readable scene data');
        assert.equal(shown.recallsLines.length, 2);
        assert.equal(shown.recallsLines[0].requiredConversation.sceneId, recalled.earlier.id);
        assert.equal(shown.recallsLines[0].requiredConversation.ask, recalled.required.label);
        assert.equal(shown.recallsLines[0].requiredConversation.answer, recalled.required.gist);
        assert.equal(shown.recallsLines[1].requiredConversation, undefined, 'an optional earlier branch is never supplied as guaranteed');
        assert.ok(!JSON.stringify(shown.recallsLines).includes(recalled.optional.gist), 'the optional answer is not substituted for the required conversation');
        assert.ok(shown.rememberedFromEarlierTellings, 'loop memories remain a separate source when loops are enabled');
        assert.match(raw, /requiredConversation/, 'the checker is told to compare the actual required conversation');
    });

    it('puts a yes on its part, with a change ready to ask for', async t => {
        const { server, id } = await written(t, { focus: 'mystery', bonds: false });
        const { done, build } = await check(server, id, () => ({ answer: 'yes', why: 'The lamp could have gone out twice.', suggestion: 'Say it never went out.' }));
        const [hearing] = build.parts.testimonies.value.testimonies;
        assert.deepEqual(done.result.findings, [{ id: 'finding-1', part: 'testimonies', issue: `${hearing.title}: The lamp could have gone out twice.`, suggestion: `${hearing.title}: Say it never went out.` }]);
    });

    it('lets the game find what it can prove, without a model', async t => {
        const { server, id } = await written(t, { focus: 'romance' });
        const build = await readBuild(server, id);
        const endings = build.parts.endings.value.map(ending => ({ ...ending, class: 'victory' }));
        const saved = await call(server, 'PUT', `/builds/${id}`, { revision: build.revision, parts: { endings: { value: endings } } });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        const { done } = await check(server, id, () => no);
        const exact = done.result.findings.filter(finding => finding.exact);
        assert.ok(exact.some(finding => finding.part === 'endings' && /a defeat or a death/.test(finding.issue)), JSON.stringify(done.result.findings));
    });

    it('is done at once when no question is left for the model', async t => {
        const { server, id } = await begun(t, { focus: 'romance' });
        const { revision } = await readBuild(server, id);
        const saved = await call(server, 'PUT', `/builds/${id}`, { revision, parts: { premise: { value: valueOf('premise') } } });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        const { done, requests } = await check(server, id, () => no);
        assert.equal(done.status, 'completed', JSON.stringify(done));
        assert.equal(requests.length, 0);
    });

    it('keeps what the other questions found when one gets no answer', async t => {
        const { server, id } = await written(t, { focus: 'both', script: 'ahead' });
        const { done } = await check(server, id, (key, text) => (text.includes('Can both be true?') ? null : text.includes('this clue') ? { answer: 'yes', why: 'It points at a thing they dislike.', suggestion: '' } : no));
        assert.equal(done.status, 'failed', JSON.stringify(done));
        assert.equal(done.result.complete, false, 'a failed check is never marked complete');
        assert.ok(done.result.findings.length > 0 && done.result.findings.every(finding => finding.part === 'bonds'));
        assert.equal(done.result.failed[0].part, 'review');
    });

    it('never reports a clean empty findings list when a check fails or the build changes mid-check', async t => {
        const { server, id } = await written(t, { focus: 'mystery', bonds: false });
        const failed = await check(server, id, () => null);
        assert.equal(failed.done.status, 'failed', JSON.stringify(failed.done));
        assert.equal(failed.done.result.complete, false);
        assert.equal(failed.done.result.findings, undefined, 'failed check with no findings must not return an empty clean list');

        const asked = Promise.withResolvers();
        const gate = Promise.withResolvers();
        server.model.answers.set('build-review', async request => {
            asked.resolve();
            await gate.promise;
            const raw = request.messages.map(m => m.content).join('\n');
            const keys = [...raw.matchAll(/<data[^>]*key="(q\d+)"/g)].map(m => m[1]);
            return { text: JSON.stringify({ answers: Object.fromEntries(keys.map(k => [k, no])) }), model: 'mock' };
        });
        const before = await readBuild(server, id);
        const started = await run(server, before, { action: 'review' });
        assert.equal(started.status, 202, JSON.stringify(started.data));
        await asked.promise;
        try {
            const edited = await call(server, 'PUT', `/builds/${id}`, {
                revision: before.revision,
                parts: { premise: { value: { ...before.parts.premise.value, title: 'Edited During Check' } } },
            });
            assert.equal(edited.status, 200, JSON.stringify(edited.data));
        } finally {
            gate.resolve();
        }
        const raced = await settled(server, started.data.generation.operationId);
        assert.equal(raced.status, 'completed', JSON.stringify(raced));
        assert.equal(raced.result.reviewedRevision, before.revision);
        assert.equal(raced.result.stale, true, 'check started before an edit is flagged stale');
        assert.notEqual(raced.result.reviewedRevision, (await readBuild(server, id)).revision);
    });
});

describe('A sample scene of a kamige', () => {
    const LINE = 'Rain runs down the tall windows while the last carriage turns away.';
    async function sampled(t, script) {
        const { server, id } = await begun(t, { focus: 'romance', script });
        const parts = ['premise', 'core', 'cast', 'places', 'finale', 'facts', 'scenes', 'endings', 'bonds', 'routes', 'talks'];
        const early = await run(server, await readBuild(server, id), { action: 'sample-opening' });
        assert.equal(early.status, 409);
        assert.match(early.data.message, /^Write the rest of the kamige first, starting with the .+\.$/);
        const wrote = await run(server, await readBuild(server, id), { action: 'write', parts });
        assert.equal(wrote.status, 202, JSON.stringify(wrote.data));
        assert.equal((await settled(server, wrote.data.generation.operationId)).status, 'completed');
        server.model.answers.set(null, request => {
            if (!/:opening/.test(String(request.stepNamespace))) return { text: '{}', model: 'mock' };
            const names = valueOf('cast').map(person => person.name).filter(name => JSON.stringify(request.messages).includes(name));
            return { text: [`@narrate: ${LINE}`, ...names.map(name => `@narrate: ${name} waits in the hall with you.`)].join('\n'), model: 'mock' };
        });
        const started = await run(server, await readBuild(server, id), { action: 'sample-opening' });
        assert.equal(started.status, 202, JSON.stringify(started.data));
        const done = await settled(server, started.data.generation.operationId);
        assert.equal(done.status, 'completed', JSON.stringify(done).slice(0, 1500));
        const build = await readBuild(server, id);
        const [proposal] = build.proposals;
        assert.ok(proposal.after.pinned.text.includes(LINE));
        const kept = await call(server, 'POST', `/builds/${id}/proposals/${proposal.id}/accept`, { revision: build.revision });
        assert.equal(kept.status, 200, JSON.stringify(kept.data));
        return { server, id, proposal };
    }
    async function opensWith(server, id) {
        const { playPlan } = await import('../src/boxes-and-kitties/builder/begin.js');
        return playPlan(await readBuild(server, id)).play.opening;
    }

    it('starts a live kamige word for word', async t => {
        const { server, id, proposal } = await sampled(t, 'live');
        assert.match(proposal.coverage, /start every game from this build on this scene/);
        assert.ok((await opensWith(server, id)).includes(LINE));
    });

    it('is written before the script of one written ahead, and is its style guide', async t => {
        const { server, id, proposal } = await sampled(t, 'ahead');
        assert.match(proposal.coverage, /The game itself keeps to the script/);
        server.model.requests.length = 0;
        const done = await write(server, id);
        assert.equal(done.status, 'completed', JSON.stringify(done).slice(0, 1500));
        const scripts = server.model.requests.filter(request => partOf(request) === 'script');
        assert.ok(scripts.length > 0);
        for (const request of scripts) assert.ok(JSON.stringify(request.messages).includes(LINE), request.stepNamespace);
        assert.equal(await opensWith(server, id), null);
    });
});

describe('The polish pass of a kamige', () => {
    const polishing = request => /:polish-([a-z]+)-([^:]+):(proofread|humanise)/.exec(request.stepNamespace);

    /** Both editors answer from the draft they were given. `mend` may spoil the answer. */
    async function polished(t, kamige, mend = value => value) {
        const { server, id } = await begun(t, kamige);
        server.model.answers.set(null, async request => {
            const [, part, label, pass] = polishing(request);
            const build = await readBuild(server, id);
            const step = label === 'all' ? undefined : label === 'early' ? label : kamigeSteps(part, build, true).find(entry => Array.isArray(entry) && entry.join('-') === label);
            const value = {};
            for (const slot of slotsFor(part, { ...contextOf(build), again: true }, step)) {
                if (slot.speakers) value[slot.key] = slot.now.map(line => ({ ...line, text: `Mended by ${pass}, ${line.tag}.` }));
                else if (pass === 'proofread' && /title$/.test(slot.key)) value[slot.key] = 'A mended title';
            }
            return { text: JSON.stringify({ value: mend(value, { part, pass }) }), model: 'mock' };
        });
        const done = await write(server, id);
        return { server, id, done, build: await readBuild(server, id), asked: server.model.requests.map(polishing).filter(Boolean) };
    }

    it('lands as one suggestion per part and leaves the draft alone', async t => {
        const { server, id, done, build, asked } = await polished(t, { focus: 'both', script: 'ahead', polish: true });
        assert.equal(done.status, 'completed', JSON.stringify(done).slice(0, 1500));
        assert.deepEqual(new Set(asked.map(([, part, , pass]) => `${part} ${pass}`)), new Set(['scenes proofread', 'testimonies proofread', 'testimonies humanise', 'script proofread', 'script humanise']));
        assert.ok(!JSON.stringify(build.parts).includes('ended by'));
        assert.deepEqual(build.proposals.map(item => item.part).sort(), ['scenes', 'script', 'testimonies']);
        const script = build.proposals.find(item => item.part === 'script').after;
        const drafted = build.parts.script.value;
        for (const [scene, { lines }] of Object.entries(script.scenes)) {
            assert.deepEqual(lines.map(({ text, ...rest }) => (void text, rest)), drafted.scenes[scene].lines.map(({ text, ...rest }) => (void text, rest)));
            for (const line of lines) assert.equal(line.text, line.tag === 'say' ? 'Mended by humanise, say.' : `Mended by proofread, ${line.tag}.`);
        }
        for (const { id: proposal } of build.proposals) {
            const { revision } = await readBuild(server, id);
            assert.equal((await call(server, 'POST', `/builds/${id}/proposals/${proposal}/accept`, { revision, confirmStale: true })).status, 200);
        }
        assert.equal((await call(server, 'POST', '/drafts', { buildId: id })).status, 201);
    });

    it('keeps the draft where an editor moves a line or gives nonsense, and reports failed polish as retryable', async t => {
        const { done, build } = await polished(t, { focus: 'mystery', bonds: false, script: 'ahead', polish: true }, (value, { part }) => (part === 'script'
            ? Object.fromEntries(Object.entries(value).map(([key, lines]) => [key, Array.isArray(lines) ? lines.slice(1) : lines]))
            : part === 'scenes' ? Object.fromEntries(Object.keys(value).map(key => [key, 'x'.repeat(2000)])) : value));
        assert.equal(done.status, 'failed');
        assert.equal(done.retryable, true);
        assert.ok(done.result.failed.some(item => item.part === 'scenes' && item.phase === 'polish'), 'failed scenes polish is reported');
        assert.ok(build.polish?.parts?.scenes, 'failed scenes polish remains queued for Carry on');
        assert.ok(!build.proposals.some(item => item.part === 'scenes'));
        // The titles of the early endings were mended properly; not one line was.
        const script = build.proposals.find(item => item.part === 'script').after;
        const drafted = build.parts.script.value;
        const linesOf = endings => Object.values(endings).map(ending => ending.lines);
        assert.deepEqual(script.scenes, drafted.scenes);
        assert.deepEqual(linesOf(script.earlyEndings), linesOf(drafted.earlyEndings));
    });

    it('lets the Dialogue Humaniser touch only what is said aloud', async t => {
        const { build } = await polished(t, { focus: 'mystery', bonds: false, script: 'ahead' });
        const { scenes } = build.parts.script.value;
        const [scene] = Object.keys(scenes);
        // A line with a condition has its list worded line by line.
        scenes[scene].lines[0].when = { route: 'own-way' };
        const mended = (part, step) => {
            const ctx = contextOf(build);
            const value = Object.fromEntries(slotsFor(part, { ...ctx, again: true }, step).filter(slot => !slot.speakers && !slot.from).map(slot => [slot.key, 'Quite other words than before.']));
            const checked = kamigePolishModule('humanise', part, step).validate({ value }, ctx);
            assert.equal(checked.ok, true, JSON.stringify(checked.errors));
            return checked.value.value;
        };
        const share = mended('script', kamigeSteps('script', build, true).find(entry => entry.includes(scene)));
        const lines = mergeKamigeStep('script', build.parts.script.value, share).scenes[scene].lines;
        lines.forEach((line, at) => assert.equal(line.text !== scenes[scene].lines[at].text, line.tag === 'say', `line ${at + 1}`));
        const [after, before] = [mended('testimonies').testimonies[0], build.parts.testimonies.value.testimonies[0]];
        assert.equal(after.title, before.title);
        assert.deepEqual(after.contradictions, before.contradictions);
        assert.ok(after.statements.every(statement => statement.text === 'Quite other words than before.'));
    });

    it('stays away until it is switched on', async t => {
        const { done, build, asked } = await polished(t, { focus: 'romance', script: 'live' });
        assert.equal(done.status, 'completed');
        assert.deepEqual([asked.length, build.proposals.length], [0, 0]);
    });
});

describe('Bonded Game Master, custom GM safeguards, distinct roles and pinned sample', () => {
    it('keeps Beau and invited Mira selectable and identical through drafting, Play, Begin and reopen', async t => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'ahead' });
        const init = await readBuild(server, id);
        const metersBefore = structuredClone(init.brief.kamige.meters);
        const selection = createCastSelection(server.root, { items: [{ key: 'mira.png', name: 'Mira', role: 'Invited character' }] });
        const miraId = castGuestIdForAvatar('mira.png');
        const seeded = await call(server, 'PUT', `/builds/${id}`, {
            revision: init.revision,
            setup: {
                ...init.setup,
                gm: 'beau',
                gmInStory: true,
                castSelection: { id: selection.id, revision: selection.revision, manifestHash: selection.manifestHash },
            },
            brief: { ...init.brief, kamige: { ...init.brief.kamige, bonded: ['npc-gm-avatar', miraId] } },
            parts: { opening: { value: { direction: 'Begin with everybody in the conservatory.', pinned: { text: `${[...init.parts.cast.value.map(person => person.name), 'Beau', 'Mira'].join(', ')} wait in the conservatory as the rain begins.` } } } },
        });
        assert.equal(seeded.status, 200, JSON.stringify(seeded.data));
        const shownMira = seeded.data.names.people.find(person => person.id === miraId);
        const shownGm = seeded.data.names.people.find(person => person.id === 'npc-gm-avatar');
        assert.deepEqual(shownMira, { id: miraId, name: 'Mira', role: 'guest' });
        assert.deepEqual(shownGm, { id: 'npc-gm-avatar', name: 'Beau', role: 'Game Master' });
        assert.ok(!JSON.stringify(seeded.data.names).includes('mira.png'), 'the browser receives no private avatar key');
        server.model.answers.set('build-keepsakes', () => ({
            text: JSON.stringify({
                value: [
                    { owner: miraId, name: 'Lantern', about: 'Mira carries it.' },
                    { owner: miraId, name: 'Invented Ruby Dagger', about: 'Not on Mira\'s card.' },
                ],
                coverage: 'Keepsakes.', questions: [], characterChecks: [],
            }),
            model: 'mock',
        }));
        const drafted = await write(server, id);
        assert.equal(drafted.status, 'completed', JSON.stringify(drafted));

        const built = await readBuild(server, id);
        assert.deepEqual(built.brief.kamige.bonded, ['npc-gm-avatar', miraId], 'drafting retains both selected identities');
        assert.ok(built.parts.bonds.value.people['npc-gm-avatar'], 'GM bond sheet exists');
        assert.ok(built.parts.bonds.value.people[miraId], 'invited Mira is never dropped from drafting');
        assert.deepEqual(built.parts.keepsakes.value.map(item => [item.owner, item.name]), [[miraId, 'Lantern']], 'Mira keeps her card-backed item and the invented dagger is rejected');
        assert.deepEqual(built.interview.characterChecks.map(check => ({
            kind: check.subject.kind,
            key: check.subject.key,
            trait: check.trait,
            asWritten: check.asWritten,
            proposed: check.proposed,
            decision: check.decision,
        })), [{
            kind: 'card',
            key: 'mira.png',
            trait: 'relationships',
            asWritten: 'Mira is a lantern-keeper with silver hair who never lies.',
            proposed: 'Mira can become a bonded character in this kamige.',
            decision: 'keep',
        }], 'an invited bond always receives its source-versus-proposal check, even when the model returns none');
        assert.equal(built.interview.characterChecks.filter(check => check.subject.key === 'beau').length, 0, 'a house GM never receives a model-written bond check');
        assert.equal(built.parts.bonds.value.people['npc-gm-avatar'].routeType, 'Secret Admirer', 'uses Beau hand-written house bond');
        const gmRoute = built.parts.routes.value.routes.find(route => route.npc === 'npc-gm-avatar');
        assert.ok(gmRoute, 'routes include the bonded GM');
        assert.ok(built.parts.endings.value.some(ending => ending.when?.route === gmRoute.id), 'endings include the bonded GM route');
        assert.deepEqual(built.brief.kamige.meters, metersBefore, 'model never moves or alters meters');
        const compiled = compileBuild(built, { gm: { id: 'beau', displayName: 'Beau' }, invited: [{ id: miraId, name: 'Mira', role: 'guest' }] });
        assert.deepEqual(compiled.errors, [], 'the house bond compiles without model-written fields');

        const playRes = await call(server, 'POST', '/drafts', { buildId: id });
        assert.equal(playRes.status, 201, JSON.stringify(playRes.data));
        const world = readDraftWorld(server.root, playRes.data.draft.id);
        const avatar = world.sealed.cast.find(person => person.id === 'npc-gm-avatar');
        assert.ok(avatar, 'compiled playable cast includes the bonded GM avatar');
        assert.equal(avatar.name, 'Beau');
        assert.equal(avatar.role, 'Game Master');
        assert.ok(world.sealed.kamige.people['npc-gm-avatar'], 'playable kamige keeps the bonded GM bond sheet');
        assert.equal(world.sealed.cast.find(person => person.id === miraId)?.name, 'Mira', 'Play uses the same invited identity');
        assert.ok(world.sealed.kamige.people[miraId], 'Play keeps Mira\'s drafted bond');

        const draft = playRes.data.draft;
        const beginRes = await call(server, 'POST', `/drafts/${draft.id}/begin`, {
            revision: draft.revision,
            character: { name: 'Pip', archetype: 'scout' },
            accept: true,
            tier: draft.scenario.recommendedTier,
            length: draft.scenario.length,
            gm: 'beau',
            gmInStory: true,
            castSelection: { id: selection.id, revision: selection.revision, manifestHash: selection.manifestHash },
        });
        assert.equal(beginRes.status, 201, JSON.stringify(beginRes.data));
        const campaignId = beginRes.data.campaignId;
        assert.equal((await call(server, 'GET', `/campaigns/${campaignId}`)).status, 200, 'Begin reopens with the same cast');
        const gameDir = campaignDir(server.root, campaignId);
        const reopened = readWorld(gameDir);
        assert.equal(reopened.sealed.cast.find(person => person.id === miraId)?.name, 'Mira');
        assert.equal(reopened.sealed.cast.find(person => person.id === 'npc-gm-avatar')?.name, 'Beau');
        const reopenedMeta = readCampaignMeta(gameDir);
        assert.equal(reopenedMeta.frozen.gm.id, 'beau');
        assert.deepEqual(reopenedMeta.keepsakes.map(item => [item.owner, item.name]), [['Mira', 'Lantern']], 'Begin keeps the invited keepsake with its rightful owner');
    });

    it('supports a bonded custom GM through Play with custom GM character checks and keepsake card safety', async t => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'live' });
        const gmId = 'gm-custom2345';
        const dir = gmDir(server.root, gmId);
        fs.mkdirSync(dir, { recursive: true });
        writeGmPack(server.root, {
            schema: 'bk.gm/1',
            id: gmId,
            kind: 'custom',
            displayName: 'Lady Marigold',
            status: 'ready',
            voiceSheet: {
                summary: 'Dry, warm, watchful.',
                cadence: 'Short measured sentences.',
                greetings: ['Take your seat.'],
                prompts: ['Your move.'],
                reactions: { win: ['Neat work.'], fail: ['Careless.'] },
                avoid: ['No slang.'],
            },
            sprites: {},
            portrait: null,
            createdAt: '2026-12-25T00:00:00.000Z',
            updatedAt: '2026-12-25T00:00:00.000Z',
        });
        const sourcePath = path.join(dir, 'source.json');
        const originalSource = JSON.stringify({
            schema: GM_SOURCE_SCHEMA,
            avatar: 'marigold.png',
            cardHash: 'a'.repeat(64),
            fields: {
                name: 'Lady Marigold',
                description: 'Lady Marigold carries an amber spectacles case and never breaks an oath.',
                personality: 'Composed and exacting.',
                scenario: '',
                first_mes: '',
                mes_example: '',
                creator_notes: 'SaffronWeatherVane note for the author.',
            },
        }, null, 2);
        fs.writeFileSync(sourcePath, originalSource, 'utf8');

        const init = await readBuild(server, id);
        const seeded = await call(server, 'PUT', `/builds/${id}`, {
            revision: init.revision,
            setup: { ...init.setup, gm: gmId, gmInStory: true },
            brief: { ...init.brief, kamige: { ...init.brief.kamige, bonded: ['npc-gm-avatar', 'bryony-sallow'] } },
            parts: { opening: { value: { direction: 'Begin with everybody in the conservatory.', pinned: { text: `${[...init.parts.cast.value.map(person => person.name), 'Lady Marigold'].join(', ')} wait in the conservatory as the rain begins.` } } } },
        });
        assert.equal(seeded.status, 200, JSON.stringify(seeded.data));

        const scenesAnswer = server.model.answers.get('build-scenes');
        server.model.answers.set('build-scenes', async request => {
            const response = await scenesAnswer(request);
            assert.ok(!response.text.includes('amber spectacles case'), 'the scene mock itself stays free of the GM source');
            return response;
        });
        server.model.answers.set('build-keepsakes', () => ({
            text: JSON.stringify({
                value: [
                    { owner: 'player', name: 'Pressed Fern', about: 'Kept inside a pocket notebook.' },
                    { owner: 'npc-gm-avatar', name: 'Amber Spectacles Case', about: 'Always in her coat pocket.' },
                    { owner: 'npc-gm-avatar', name: 'Invented Ruby Dagger', about: 'Not on the custom GM card.' },
                ],
                coverage: 'Keepsakes.',
                questions: [],
                characterChecks: [],
            }),
            model: 'mock',
        }));

        assert.equal((await write(server, id)).status, 'completed');
        const built = await readBuild(server, id);
        const premiseRequests = server.model.requests.filter(request => moduleOf(request) === 'build-premise');
        assert.equal(premiseRequests.length, 1);
        const premisePayload = JSON.stringify(premiseRequests[0].messages);
        assert.ok(premisePayload.includes('amber spectacles case'), 'the bonded kamige relationship check can read the GM source');
        assert.ok(premisePayload.includes('SaffronWeatherVane'), 'the relationship check receives the same complete source');
        for (const request of server.model.requests.filter(request => moduleOf(request) !== 'build-premise')) {
            const payload = JSON.stringify(request.messages);
            assert.ok(!payload.includes('amber spectacles case'), `${request.stepNamespace} leaked the GM description outside its relationship check`);
            assert.ok(!payload.includes('SaffronWeatherVane'), `${request.stepNamespace} leaked GM creator notes outside its relationship check`);
        }
        assert.equal(fs.readFileSync(sourcePath, 'utf8'), originalSource, 'original custom GM source card stays untouched byte-for-byte');
        assert.deepEqual(built.interview.characterChecks.map(check => ({
            kind: check.subject.kind,
            key: check.subject.key,
            trait: check.trait,
            asWritten: check.asWritten,
            proposed: check.proposed,
            decision: check.decision,
        })), [{
            kind: 'gm',
            key: gmId,
            trait: 'relationships',
            asWritten: 'Lady Marigold carries an amber spectacles case and never breaks an oath.',
            proposed: 'Lady Marigold can become a bonded character in this kamige.',
            decision: 'keep',
        }], 'a custom GM bond always receives its source-versus-proposal check, even when the model returns none');
        assert.deepEqual(
            built.parts.keepsakes.value.map(item => [item.owner, item.name]),
            [['player', 'Pressed Fern'], ['npc-gm-avatar', 'Amber Spectacles Case']],
            'the GM keeps her card-backed case and the invented dagger is rejected',
        );

        const playRes = await call(server, 'POST', '/drafts', { buildId: id });
        assert.equal(playRes.status, 201, JSON.stringify(playRes.data));
        const world = readDraftWorld(server.root, playRes.data.draft.id);
        const avatar = world.sealed.cast.find(person => person.id === 'npc-gm-avatar');
        assert.ok(avatar, 'compiled playable cast includes custom GM avatar');
        assert.equal(avatar.name, 'Lady Marigold');

        server.model.answers.set('build-review', request => {
            const text = JSON.stringify(request.messages);
            const keys = [...new Set([...text.matchAll(/- \\"(q\d+)\\": /g)].map(match => match[1]))];
            return { text: JSON.stringify({ answers: Object.fromEntries(keys.map(key => [key, { answer: 'no', why: '', suggestion: '' }])) }), model: 'mock' };
        });
        const beforeReview = await readBuild(server, id);
        const startedReview = await run(server, beforeReview, { action: 'review' });
        assert.equal(startedReview.status, 202, JSON.stringify(startedReview.data));
        const reviewed = await settled(server, startedReview.data.generation.operationId);
        assert.equal(reviewed.status, 'completed', JSON.stringify(reviewed));
        assert.deepEqual(reviewed.result.findings, [], 'Check uses the same playable custom GM identity as Play');
        const broken = structuredClone(built);
        broken.parts.bonds.value.people[GM_AVATAR_ID].likes = ['not-a-real-tag'];
        const invalidFindings = exactFindings(broken, { gm: { id: gmId, name: 'Lady Marigold' } });
        assert.ok(invalidFindings.some(finding => finding.part === 'bonds'), `a genuinely invalid bond still fails the same check: ${JSON.stringify(invalidFindings)}`);

        const draft = playRes.data.draft;
        const beginRes = await call(server, 'POST', `/drafts/${draft.id}/begin`, {
            revision: draft.revision,
            character: { name: 'Pip', archetype: 'scout' },
            accept: true,
            tier: draft.scenario.recommendedTier,
            length: draft.scenario.length,
            gm: gmId,
            gmInStory: true,
        });
        assert.equal(beginRes.status, 201, JSON.stringify(beginRes.data));
        const gameDir = campaignDir(server.root, beginRes.data.campaignId);
        assert.equal((await call(server, 'GET', `/campaigns/${beginRes.data.campaignId}`)).status, 200, 'Begin reopens with the custom GM');
        assert.equal(readWorld(gameDir).sealed.cast.find(person => person.id === 'npc-gm-avatar')?.name, 'Lady Marigold');
        assert.deepEqual(readCampaignMeta(gameDir).keepsakes.map(item => [item.owner, item.name]), [['Pip', 'Pressed Fern'], ['Lady Marigold', 'Amber Spectacles Case']], 'Begin keeps the spectacles case with Lady Marigold');
        assert.equal(fs.readFileSync(sourcePath, 'utf8'), originalSource, 'Begin never writes the original GM card');
        await testing.idle();
    });

    it('routes scenes, testimony, bonds and script to four distinct connection profiles during actual drafting', async t => {
        const { server, id } = await begun(t, { focus: 'both', script: 'ahead' });
        const accountSettingsPath = path.join(server.accountRoot, 'settings.json');
        const accountSettings = JSON.parse(fs.readFileSync(accountSettingsPath, 'utf8'));
        accountSettings.extension_settings.connectionManager.profiles.push(...['prof-scenes', 'prof-testimony', 'prof-routes', 'prof-script']
            .map(profileId => ({ id: profileId, name: profileId, api: 'openai', model: `model-${profileId}` })));
        fs.writeFileSync(accountSettingsPath, JSON.stringify(accountSettings));
        const currentSettings = (await call(server, 'GET', '/settings')).data;
        const settingsRes = await call(server, 'PUT', '/settings', {
            revision: currentSettings.settings?.revision ?? currentSettings.revision ?? 0,
            patch: {
                builder: {
                    mode: 'several',
                    steps: {
                        scenes: { kind: 'profile', profileId: 'prof-scenes' },
                        testimony: { kind: 'profile', profileId: 'prof-testimony' },
                        routes: { kind: 'profile', profileId: 'prof-routes' },
                        script: { kind: 'profile', profileId: 'prof-script' },
                    },
                },
            },
        });
        assert.equal(settingsRes.status, 200, JSON.stringify(settingsRes.data));

        const seenByModule = new Map();
        const prevResolve = server.model.modules.profiles.resolveGenerationProfile;
        server.model.modules.profiles.resolveGenerationProfile = (directories, binding) => {
            const pid = binding?.profileId ?? 'active';
            return { ...prevResolve(directories, binding), profile: { id: pid, api: 'openai', model: `model-${pid}` } };
        };
        const prevRun = server.model.modules.service.runChatProfile;
        server.model.modules.service.runChatProfile = async request => {
            const mod = moduleOf(request);
            if (mod) {
                if (!seenByModule.has(mod)) seenByModule.set(mod, new Set());
                seenByModule.get(mod).add(request.binding?.profileId ?? 'active');
            }
            return prevRun(request);
        };

        assert.equal((await write(server, id)).status, 'completed');
        assert.deepEqual([...(seenByModule.get('build-scenes') ?? [])], ['prof-scenes'], 'scenes routes to prof-scenes');
        assert.deepEqual([...(seenByModule.get('build-testimonies') ?? [])], ['prof-testimony'], 'testimonies routes to prof-testimony');
        assert.deepEqual([...(seenByModule.get('build-bonds') ?? [])], ['prof-routes'], 'bonds routes to prof-routes');
        assert.deepEqual([...(seenByModule.get('build-routes') ?? [])], ['prof-routes'], 'routes routes to prof-routes');
        assert.deepEqual([...(seenByModule.get('build-script') ?? [])], ['prof-script'], 'script routes to prof-script');
    });

    for (const mode of ['ahead', 'live']) {
        it(`passes a pinned opening sample as style guide in ${mode} mode`, async t => {
            const { server, id } = await begun(t, { focus: 'both', script: mode });
            const pinnedText = 'Rain needles the glasshouse roof like fine brass pins while the kettle whistles low.';
            const init = await readBuild(server, id);
            const savedOpening = await call(server, 'PUT', `/builds/${id}`, {
                revision: init.revision,
                parts: { opening: { value: { direction: 'Begin in the glasshouse during rain.', pinned: { text: pinnedText } } } },
            });
            assert.equal(savedOpening.status, 200, JSON.stringify(savedOpening.data));
            assert.equal((await write(server, id)).status, 'completed');

            const promptsOf = mod => server.model.requests
                .filter(req => moduleOf(req) === mod)
                .map(req => req.messages.map(m => m.content).join('\n'));
            assert.ok(promptsOf('build-talks').some(text => text.includes(pinnedText)), `pinned sample guides talks in ${mode} mode`);
            assert.ok(promptsOf('build-testimonies').some(text => text.includes(pinnedText)), `pinned sample guides testimonies in ${mode} mode`);
            if (mode === 'ahead') {
                assert.ok(promptsOf('build-script').some(text => text.includes(pinnedText)), 'pinned sample guides script in ahead mode');
            }
            const after = await readBuild(server, id);
            assert.equal(after.parts.opening.value.pinned?.text, pinnedText, 'pinned sample persists untouched through full draft');
        });
    }
});

describe('Participation, later choices, honest quotes and a missing selection (V11 corrections)', () => {
    const save = async (server, id, body) => {
        let saved = null;
        for (let attempt = 0; attempt < 6; attempt += 1) {
            const { revision } = await readBuild(server, id);
            saved = await call(server, 'PUT', `/builds/${id}`, { revision, ...body });
            if (saved.status !== 409) break;
        }
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        return saved.data;
    };
    const checksOf = build => build.interview.characterChecks.map(check => ({
        kind: check.subject.kind,
        key: check.subject.key,
        trait: check.trait,
        asWritten: check.asWritten,
        proposed: check.proposed,
        decision: check.decision,
    }));
    const seededGm = (server, description = 'Lady Marigold carries an amber spectacles case and never breaks an oath.') => {
        const gmId = 'gm-custom2345';
        const dir = gmDir(server.root, gmId);
        fs.mkdirSync(dir, { recursive: true });
        writeGmPack(server.root, {
            schema: 'bk.gm/1', id: gmId, kind: 'custom', displayName: 'Lady Marigold', status: 'ready',
            voiceSheet: { summary: 'Dry, warm, watchful.', cadence: 'Short measured sentences.', greetings: ['Take your seat.'], prompts: ['Your move.'], reactions: { win: ['Neat work.'], fail: ['Careless.'] }, avoid: ['No slang.'] },
            sprites: {}, portrait: null, createdAt: '2026-12-25T00:00:00.000Z', updatedAt: '2026-12-25T00:00:00.000Z',
        });
        const sourcePath = path.join(dir, 'source.json');
        const originalSource = JSON.stringify({
            schema: GM_SOURCE_SCHEMA, avatar: 'marigold.png', cardHash: 'a'.repeat(64),
            fields: { name: 'Lady Marigold', description, personality: 'Composed and exacting.', scenario: '', first_mes: '', mes_example: '', creator_notes: 'SaffronWeatherVane note for the author.' },
        }, null, 2);
        fs.writeFileSync(sourcePath, originalSource, 'utf8');
        return { gmId, sourcePath, originalSource };
    };
    const invited = server => {
        const selection = createCastSelection(server.root, { items: [{ key: 'mira.png', name: 'Mira', role: 'Invited character' }] });
        return { selection, ref: { id: selection.id, revision: selection.revision, manifestHash: selection.manifestHash } };
    };
    const miraId = castGuestIdForAvatar('mira.png');
    const miraCard = root => path.join(root, 'characters', 'mira.png');
    const privateGm = request => JSON.stringify(request.messages);
    const assertNoPrivateGm = (requests, except = []) => {
        for (const request of requests) {
            if (except.includes(moduleOf(request))) continue;
            assert.ok(!privateGm(request).includes('amber spectacles case') && !privateGm(request).includes('SaffronWeatherVane'), `${request.stepNamespace} received the private Game Master source`);
        }
    };
    const reviewWithNo = async (server, id) => {
        server.model.answers.set('build-review', request => {
            const text = JSON.stringify(request.messages);
            const keys = [...new Set([...text.matchAll(/- \\"(q\d+)\\": /g)].map(match => match[1]))];
            return { text: JSON.stringify({ answers: Object.fromEntries(keys.map(key => [key, { answer: 'no', why: '', suggestion: '' }])) }), model: 'mock' };
        });
        const started = await run(server, await readBuild(server, id), { action: 'review' });
        assert.equal(started.status, 202, JSON.stringify(started.data));
        const reviewed = await settled(server, started.data.generation.operationId);
        assert.equal(reviewed.status, 'completed', JSON.stringify(reviewed));
        return reviewed;
    };

    it('applies a custom Game Master turned out of the story to checks, drafting, Play, Begin and reopen', async t => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'live' });
        const { gmId, sourcePath, originalSource } = seededGm(server);
        const init = await readBuild(server, id);
        const chosen = await save(server, id, {
            setup: { ...init.setup, gm: gmId, gmInStory: true },
            brief: { ...init.brief, kamige: { ...init.brief.kamige, bonded: [GM_AVATAR_ID, 'bryony-sallow'] } },
        });
        assert.ok(chosen.names.people.some(person => person.id === GM_AVATAR_ID && person.name === 'Lady Marigold'), 'the Game Master is offered while taking part');
        const turnedOut = await save(server, id, { setup: { ...chosen.build.setup, gmInStory: false } });
        assert.ok(!turnedOut.names.people.some(person => person.id === GM_AVATAR_ID), 'turned out of the story, the Game Master leaves the picker');
        assert.deepEqual(turnedOut.build.brief.kamige.bonded, [GM_AVATAR_ID, 'bryony-sallow'], 'the earlier choice is kept for when the Game Master takes part again');
        const backIn = await save(server, id, { setup: { ...turnedOut.build.setup, gmInStory: true } });
        assert.ok(backIn.names.people.some(person => person.id === GM_AVATAR_ID), 'taking part again restores the choice without picking again');
        await save(server, id, { setup: { ...backIn.build.setup, gmInStory: false } });
        server.model.answers.set('build-keepsakes', () => ({
            text: JSON.stringify({
                value: [
                    { owner: 'player', name: 'Pressed Fern', about: 'Kept inside a pocket notebook.' },
                    { owner: GM_AVATAR_ID, name: 'Amber Spectacles Case', about: 'Always in her coat pocket.' },
                ],
                coverage: 'Keepsakes.', questions: [], characterChecks: [],
            }),
            model: 'mock',
        }));
        const drafted = await write(server, id);
        assert.equal(drafted.status, 'completed', JSON.stringify(drafted).slice(0, 1500));
        assertNoPrivateGm(server.model.requests);
        const built = await readBuild(server, id);
        assert.deepEqual(checksOf(built), [], 'nobody is checked for a Game Master who is out of the story');
        assert.ok(!built.parts.bonds.value.people[GM_AVATAR_ID], 'no bond is written for the Game Master');
        assert.ok(!built.parts.routes.value.routes.some(route => route.npc === GM_AVATAR_ID), 'no route leads to the Game Master');
        assert.deepEqual(built.parts.keepsakes.value.map(item => [item.owner, item.name]), [['player', 'Pressed Fern']], 'a keepsake owned by the Game Master is not kept');
        const view = await call(server, 'GET', `/builds/${id}`);
        assert.ok(!view.data.names.people.some(person => person.id === GM_AVATAR_ID), 'the picker offers nobody who is out of the story');
        assert.ok(!JSON.stringify(view.data).includes('amber spectacles case') && !JSON.stringify(view.data).includes('SaffronWeatherVane'), 'the browser never receives the private source');
        assert.deepEqual((await reviewWithNo(server, id)).result.findings, [], 'Check judges the cast Play will use');
        const playRes = await call(server, 'POST', '/drafts', { buildId: id });
        assert.equal(playRes.status, 201, JSON.stringify(playRes.data));
        const world = readDraftWorld(server.root, playRes.data.draft.id);
        assert.ok(!world.sealed.cast.some(person => person.id === GM_AVATAR_ID), 'Play leaves the Game Master out');
        assert.equal(world.sealed.kamige.gm, undefined, 'the playable story has no Game Master');
        assert.ok(!world.sealed.kamige.bonded.includes(GM_AVATAR_ID), 'the playable bonds leave the Game Master out');
        const draft = playRes.data.draft;
        const beginRes = await call(server, 'POST', `/drafts/${draft.id}/begin`, {
            revision: draft.revision,
            character: { name: 'Pip', archetype: 'scout' },
            accept: true,
            tier: draft.scenario.recommendedTier,
            length: draft.scenario.length,
            gm: gmId,
            gmInStory: false,
        });
        assert.equal(beginRes.status, 201, JSON.stringify(beginRes.data));
        const campaignId = beginRes.data.campaignId;
        const gameDir = campaignDir(server.root, campaignId);
        const reopened = readWorld(gameDir);
        assert.ok(!reopened.sealed.cast.some(person => person.id === GM_AVATAR_ID), 'Begin leaves the Game Master out of the story');
        assert.equal(reopened.sealed.kamige.gm, undefined);
        assert.ok(!reopened.sealed.kamige.bonded.includes(GM_AVATAR_ID));
        const reopenedMeta = readCampaignMeta(gameDir);
        assert.deepEqual([reopenedMeta.frozen.gm.id, reopenedMeta.frozen.gm.asNpc], [gmId, false], 'the custom Game Master stays the Game Master and nobody in the story');
        assert.deepEqual(reopenedMeta.keepsakes.map(item => [item.owner, item.name]), [['Pip', 'Pressed Fern']], 'no keepsake belongs to the Game Master');
        assert.equal((await call(server, 'GET', `/campaigns/${campaignId}`)).status, 200, 'the campaign reopens');
        assert.equal(fs.readFileSync(sourcePath, 'utf8'), originalSource, 'the original GM card is never written');
        await testing.idle();
    });

    it('drops a Game Master check that lands after the Game Master was turned out of the story', async t => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'live' });
        const { gmId } = seededGm(server);
        const init = await readBuild(server, id);
        await save(server, id, {
            setup: { ...init.setup, gm: gmId, gmInStory: true },
            brief: { ...init.brief, kamige: { ...init.brief.kamige, bonded: [GM_AVATAR_ID, 'bryony-sallow'] } },
        });
        server.model.hold('build-premise');
        const started = await run(server, await readBuild(server, id), { action: 'write' });
        assert.equal(started.status, 202, JSON.stringify(started.data));
        await server.model.waitFor('build-premise');
        const during = await readBuild(server, id);
        await save(server, id, { setup: { ...during.setup, gmInStory: false } });
        server.model.release('build-premise');
        const done = await settled(server, started.data.generation.operationId);
        assert.equal(done.status, 'completed', JSON.stringify(done).slice(0, 1500));
        const built = await readBuild(server, id);
        assert.deepEqual(checksOf(built), [], 'the check that lands is dropped, because the Game Master no longer takes part');
        assert.ok(!built.parts.bonds.value.people[GM_AVATAR_ID], 'no bond is written for the Game Master');
        assertNoPrivateGm(server.model.requests, ['build-premise']);
        await testing.idle();
    });

    it('finishes drafting when the only chosen bond was a Game Master who no longer takes part', async t => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'live' });
        const { gmId } = seededGm(server);
        const init = await readBuild(server, id);
        await save(server, id, {
            setup: { ...init.setup, gm: gmId, gmInStory: true },
            brief: { ...init.brief, kamige: { ...init.brief.kamige, bonded: [GM_AVATAR_ID] } },
        });
        await save(server, id, { setup: { ...(await readBuild(server, id)).setup, gmInStory: false } });
        const drafted = await write(server, id);
        assert.equal(drafted.status, 'completed', JSON.stringify(drafted).slice(0, 1500));
        const built = await readBuild(server, id);
        assert.ok(!built.parts.bonds.value.people[GM_AVATAR_ID], 'no bond is written for the Game Master');
        assert.ok(Object.keys(built.parts.bonds.value.people).length >= 2, 'the Maker chooses who can be bonded, as with an empty choice');
        assert.deepEqual(checksOf(built), []);
        assertNoPrivateGm(server.model.requests);
        assert.equal((await call(server, 'POST', '/drafts', { buildId: id })).status, 201, 'the kamige plays');
        await testing.idle();
    });

    it('raises the relationship check when an invited character or a custom Game Master is chosen after the premise', async t => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'live' });
        const { gmId } = seededGm(server);
        const { ref } = invited(server);
        const init = await readBuild(server, id);
        await save(server, id, {
            setup: { ...init.setup, gm: gmId, gmInStory: true, castSelection: ref },
            brief: { ...init.brief, kamige: { ...init.brief.kamige, bonded: [] } },
        });
        const premise = await run(server, await readBuild(server, id), { action: 'write', parts: ['premise'] });
        assert.equal(premise.status, 202, JSON.stringify(premise.data));
        assert.equal((await settled(server, premise.data.generation.operationId)).status, 'completed');
        assert.deepEqual(checksOf(await readBuild(server, id)), [], 'nobody is checked before anybody is chosen');
        const mira = await save(server, id, {
            brief: { ...init.brief, kamige: { ...init.brief.kamige, bonded: [miraId] } },
        });
        const miraCheck = { kind: 'card', key: 'mira.png', trait: 'relationships', asWritten: 'Mira is a lantern-keeper with silver hair who never lies.', proposed: 'Mira can become a bonded character in this kamige.', decision: 'keep' };
        const gmCheck = { kind: 'gm', key: gmId, trait: 'relationships', asWritten: 'Lady Marigold carries an amber spectacles case and never breaks an oath.', proposed: 'Lady Marigold can become a bonded character in this kamige.', decision: 'keep' };
        assert.deepEqual(checksOf(mira.build), [miraCheck], 'choosing Mira after the premise raises her check, kept as written by default');
        const both = await save(server, id, {
            brief: { ...init.brief, kamige: { ...init.brief.kamige, bonded: [miraId, GM_AVATAR_ID] } },
        });
        assert.deepEqual(checksOf(both.build), [miraCheck, gmCheck], 'choosing the custom Game Master raises a check too');
        assert.equal((await write(server, id)).status, 'completed');
        assert.deepEqual(checksOf(await readBuild(server, id)), [miraCheck, gmCheck], 'drafting neither repeats nor loses the checks');
        assertNoPrivateGm(server.model.requests, ['build-premise']);

        await updateBuild(server.root, id, {}, build => ({ ...build, interview: { ...build.interview, characterChecks: [] } }));
        testing.restart();
        await reviewWithNo(server, id);
        assert.deepEqual(checksOf(await readBuild(server, id)), [miraCheck, gmCheck], 'a check saved by an older build or lost to a reload is raised again before any model runs');

        fs.writeFileSync(miraCard(server.accountRoot), makeCharacterPng({ name: 'Mira', description: MIRA_TEXT, personality: 'Quiet, stubborn and lately promised to the lighthouse keeper.' }));
        await reviewWithNo(server, id);
        const afterCard = checksOf(await readBuild(server, id));
        assert.deepEqual(afterCard, [miraCheck, gmCheck], 'a changed card raises its check again with Keep as written');
        const stored = await requireBuild(server.root, id);
        assert.equal(stored.build.interview.characterChecks[0].subject.cardHash, server.cardHash(), 'the new check quotes the card as it is now');
        await testing.idle();
    });

    it('quotes a betrothed custom Game Master exactly and keeps her keepsake and identity', async t => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'live' });
        const description = 'She is betrothed to Rowan and keeps his silver signet on a chain.';
        const { gmId, sourcePath, originalSource } = seededGm(server, description);
        const init = await readBuild(server, id);
        const seeded = await save(server, id, {
            setup: { ...init.setup, gm: gmId, gmInStory: true },
            brief: { ...init.brief, kamige: { ...init.brief.kamige, bonded: [GM_AVATAR_ID, 'bryony-sallow'] } },
        });
        assert.equal(seeded.names.people.find(person => person.id === GM_AVATAR_ID)?.name, 'Lady Marigold');
        server.model.answers.set('build-keepsakes', () => ({
            text: JSON.stringify({
                value: [
                    { owner: GM_AVATAR_ID, name: 'Silver Signet', about: 'On a chain round her neck.' },
                    { owner: GM_AVATAR_ID, name: 'Invented Ruby Dagger', about: 'Not on her card.' },
                ],
                coverage: 'Keepsakes.', questions: [], characterChecks: [],
            }),
            model: 'mock',
        }));
        assert.equal((await write(server, id)).status, 'completed');
        const built = await readBuild(server, id);
        assert.deepEqual(checksOf(built), [{ kind: 'gm', key: gmId, trait: 'relationships', asWritten: description, proposed: 'Lady Marigold can become a bonded character in this kamige.', decision: 'keep' }], 'the check quotes the betrothal, never a claim that nothing is written');
        assert.deepEqual(built.parts.keepsakes.value.map(item => [item.owner, item.name]), [[GM_AVATAR_ID, 'Silver Signet']], 'her card-backed keepsake stays hers and the dagger is rejected');
        const playRes = await call(server, 'POST', '/drafts', { buildId: id });
        assert.equal(playRes.status, 201, JSON.stringify(playRes.data));
        assert.equal(readDraftWorld(server.root, playRes.data.draft.id).sealed.cast.find(person => person.id === GM_AVATAR_ID)?.name, 'Lady Marigold');
        const draft = playRes.data.draft;
        const beginRes = await call(server, 'POST', `/drafts/${draft.id}/begin`, {
            revision: draft.revision,
            character: { name: 'Pip', archetype: 'scout' },
            accept: true,
            tier: draft.scenario.recommendedTier,
            length: draft.scenario.length,
            gm: gmId,
            gmInStory: true,
        });
        assert.equal(beginRes.status, 201, JSON.stringify(beginRes.data));
        const gameDir = campaignDir(server.root, beginRes.data.campaignId);
        assert.equal(readWorld(gameDir).sealed.cast.find(person => person.id === GM_AVATAR_ID)?.name, 'Lady Marigold');
        assert.deepEqual(readCampaignMeta(gameDir).keepsakes.map(item => [item.owner, item.name]), [['Lady Marigold', 'Silver Signet']]);
        assert.equal(fs.readFileSync(sourcePath, 'utf8'), originalSource, 'the original GM card is never written');
        await testing.idle();
    });

    it('never claims a card is silent about relationships', () => {
        const checkFor = (text, extra = {}) => kamigeRelationshipChecks({ kamige: { bonded: ['c-guest'] }, cards: [{ id: 'c-guest', key: 'guest.png', name: 'Guest', cardHash: 'c'.repeat(64), text }], ...extra });
        assert.deepEqual(checkFor('She keeps the lighthouse logbook.\n\nShe is betrothed to Rowan.').map(check => check.asWritten), ['She is betrothed to Rowan.'], 'an explicit fact is quoted');
        const ambiguous = 'Rowan calls every Friday, and nobody in the village will say why.';
        assert.deepEqual(checkFor(ambiguous).map(check => check.asWritten), [ambiguous], 'an ambiguous card is quoted as written, not called silent');
        const absent = 'Mira is a lantern-keeper with silver hair who never lies.';
        assert.deepEqual(checkFor(absent).map(check => check.asWritten), [absent], 'a card without a word about anyone is quoted, not called silent');
        assert.ok(!JSON.stringify(checkFor(absent)).includes('No relationship preference'), 'the old claim is gone');
        assert.equal(checkFor('').length, 0, 'a card without words raises nothing');
        const gmCheck = kamigeRelationshipChecks({ kamige: { bonded: [GM_AVATAR_ID] }, cards: [], gm: { key: 'gm-x', name: 'Lady', text: 'She is married to Rowan.', cardHash: 'd'.repeat(64) } });
        assert.deepEqual(gmCheck.map(check => [check.subject.kind, check.asWritten]), [['gm', 'She is married to Rowan.']]);
    });

    it('keeps a build whose invited selection was deleted readable, editable and honest about who is missing', async t => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'live' });
        const { ref, selection } = invited(server);
        const init = await readBuild(server, id);
        await save(server, id, {
            setup: { ...init.setup, castSelection: ref },
            brief: { ...init.brief, kamige: { ...init.brief.kamige, bonded: ['bryony-sallow', miraId] } },
        });
        assert.equal((await write(server, id)).status, 'completed');
        const before = await readBuild(server, id);
        assert.ok(before.parts.bonds.value.people[miraId], 'Mira was drafted');
        deleteCastSelection(server.root, selection.id);

        const opened = await call(server, 'GET', `/builds/${id}`);
        assert.equal(opened.status, 200, JSON.stringify(opened.data));
        assert.equal(JSON.stringify(opened.data.build.parts), JSON.stringify(before.parts), 'every word stays');
        assert.deepEqual(opened.data.castMissing, [{ id: miraId, name: 'Mira', role: 'guest' }], 'the missing person is named for replacement');
        assert.equal(opened.data.castMissingNote, 'Mira can no longer be found in your library, so this kamige cannot be written or played until you invite Mira again on the Brief tab, under Bring along.\nNothing you have written has been changed.', 'the maker shows the server\'s words');
        assert.deepEqual(opened.data.build.brief.kamige.bonded, ['bryony-sallow', miraId], 'the stored choice is not quietly rewritten');
        const edited = await save(server, id, { title: 'Supper, revisited' });
        assert.equal(edited.build.title, 'Supper, revisited');
        assert.deepEqual(edited.castMissing, [{ id: miraId, name: 'Mira', role: 'guest' }]);
        const play = await call(server, 'POST', '/drafts', { buildId: id });
        assert.deepEqual([play.status, play.data.error], [409, 'cast_selection_missing']);
        assert.ok(play.data.message.includes('Mira'), play.data.message);
        const job = await run(server, await readBuild(server, id), { action: 'review' });
        assert.deepEqual([job.status, job.data.error], [409, 'cast_selection_missing']);

        await updateBuild(server.root, id, {}, build => ({ ...build, sealed: true }));
        const sealedView = await call(server, 'GET', `/builds/${id}`);
        assert.equal(sealedView.status, 200);
        assert.deepEqual(sealedView.data.castMissing, [{ id: null, name: null, role: null }], 'a sealed build says somebody is missing without naming them');
        assert.equal(sealedView.data.castMissingNote, 'An invited character can no longer be found in your library, so this kamige cannot be written or played until you invite them again on the Brief tab, under Bring along.\nNothing you have written has been changed.', 'and the note for a sealed build names nobody');
        assert.ok(!JSON.stringify(sealedView.data.build.setup).includes('Mira'), 'a sealed build carries no name in its setup');
        await updateBuild(server.root, id, {}, build => ({ ...build, sealed: false }));

        const again = invited(server);
        const repaired = await save(server, id, { setup: { ...(await readBuild(server, id)).setup, castSelection: again.ref } });
        assert.deepEqual(repaired.castMissing, [], 'inviting the same card again repairs the build');
        assert.equal('castMissingNote' in repaired, false, 'and the note goes with it');
        assert.ok(repaired.names.people.some(person => person.id === miraId && person.name === 'Mira'), 'the same identity returns');
        const playRes = await call(server, 'POST', '/drafts', { buildId: id });
        assert.equal(playRes.status, 201, JSON.stringify(playRes.data));
        assert.equal(readDraftWorld(server.root, playRes.data.draft.id).sealed.cast.find(person => person.id === miraId)?.name, 'Mira');
        const draft = playRes.data.draft;
        const beginRes = await call(server, 'POST', `/drafts/${draft.id}/begin`, {
            revision: draft.revision,
            character: { name: 'Pip', archetype: 'scout' },
            accept: true,
            tier: draft.scenario.recommendedTier,
            length: draft.scenario.length,
            gm: 'beau',
            // The three fields the Play screen hands Begin, as views/setup.js sends them.
            castSelection: { id: draft.build.cast.id, revision: draft.build.cast.revision, manifestHash: draft.build.cast.manifestHash },
        });
        assert.equal(beginRes.status, 201, JSON.stringify(beginRes.data));
        assert.equal((await call(server, 'GET', `/campaigns/${beginRes.data.campaignId}`)).status, 200, 'the campaign reopens');
        const reopened = await call(server, 'GET', `/builds/${id}`);
        assert.equal(reopened.status, 200, 'a begun build still opens after Begin takes the draft copy of its selection');
        assert.deepEqual(reopened.data.castMissing, [], 'the build keeps its own selection, so nobody is missing');
        await testing.idle();
    });
});

describe('Sealed privacy, one landing rule, consent that follows the card and exact quotes (V11 cast fixes)', () => {
    const save = async (server, id, body) => {
        let saved = null;
        for (let attempt = 0; attempt < 6; attempt += 1) {
            const { revision } = await readBuild(server, id);
            saved = await call(server, 'PUT', `/builds/${id}`, { revision, ...body });
            if (saved.status !== 409) break;
        }
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        return saved.data;
    };
    /** Kind, key, trait, proposal and decision of each check: what tells one check from another. */
    const brief = build => build.interview.characterChecks.map(check => [check.subject.kind, check.subject.key, check.trait, check.proposed, check.decision]);
    const seededGm = (server) => {
        const gmId = 'gm-custom2345';
        const dir = gmDir(server.root, gmId);
        fs.mkdirSync(dir, { recursive: true });
        writeGmPack(server.root, {
            schema: 'bk.gm/1', id: gmId, kind: 'custom', displayName: 'Lady Marigold', status: 'ready',
            voiceSheet: { summary: 'Dry, warm, watchful.', cadence: 'Short measured sentences.', greetings: ['Take your seat.'], prompts: ['Your move.'], reactions: { win: ['Neat work.'], fail: ['Careless.'] }, avoid: ['No slang.'] },
            sprites: {}, portrait: null, createdAt: '2026-12-25T00:00:00.000Z', updatedAt: '2026-12-25T00:00:00.000Z',
        });
        fs.writeFileSync(path.join(dir, 'source.json'), JSON.stringify({
            schema: GM_SOURCE_SCHEMA, avatar: 'marigold.png', cardHash: 'a'.repeat(64),
            fields: { name: 'Lady Marigold', description: 'Lady Marigold carries an amber spectacles case and never breaks an oath. She is betrothed to Rowan.', personality: 'Composed and exacting.', scenario: '', first_mes: '', mes_example: '', creator_notes: 'SaffronWeatherVane note for the author.' },
        }, null, 2), 'utf8');
        return gmId;
    };
    const invited = (server) => {
        const selection = createCastSelection(server.root, { items: [{ key: 'mira.png', name: 'Mira', role: 'Invited character' }] });
        return { selection, ref: { id: selection.id, revision: selection.revision, manifestHash: selection.manifestHash } };
    };
    const miraId = castGuestIdForAvatar('mira.png');
    const rewriteMira = (server, description) => fs.writeFileSync(path.join(server.accountRoot, 'characters', 'mira.png'), makeCharacterPng({ name: 'Mira', description, personality: 'Quiet and stubborn.' }));
    /** Runs one job on the build and waits for it to settle. */
    const job = async (server, id, body) => {
        const started = await run(server, await readBuild(server, id), body);
        assert.equal(started.status, 202, JSON.stringify(started.data));
        return settled(server, started.data.generation.operationId);
    };
    const decided = (build, decision) => {
        const interview = structuredClone(build.interview);
        for (const check of interview.characterChecks) check.decision = decision;
        return interview;
    };
    const proposal = 'Mira can become a bonded character in this kamige.';
    const allowancesIn = requests => requests.filter(request => JSON.stringify(request.messages).includes('allowed for this kamige only')).map(request => request.stepNamespace);

    it('keeps character checks, the card they name and their quotes out of every sealed answer', async t => {
        const server = await startServer(t);
        const { ref, selection } = invited(server);
        const created = await call(server, 'POST', '/builds', { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: true, brief: { kamige: { focus: 'romance', bonded: [miraId] } } });
        assert.equal(created.status, 201, JSON.stringify(created.data));
        const id = created.data.build.id;
        const secrets = ['mira.png', MIRA_TEXT, server.cardHash()];
        const sealed = (answer, where) => {
            assert.equal(answer.build.sealed, true, where);
            assert.deepEqual(answer.build.interview.characterChecks, [], `${where}: no check is shown`);
            for (const secret of secrets) assert.ok(!JSON.stringify(answer).includes(secret), `${where}: a sealed answer holds "${secret.slice(0, 24)}"`);
        };
        const first = await call(server, 'GET', `/builds/${id}`);
        assert.equal(first.status, 200, JSON.stringify(first.data));
        sealed(first.data, 'the first answer');
        await save(server, id, { setup: { ...first.data.build.setup, castSelection: ref } });
        assert.equal(requireBuild(server.root, id).build.interview.characterChecks.length, 1, 'the check itself is kept in the account');
        sealed((await call(server, 'GET', `/builds/${id}`)).data, 'the sealed reopen');
        // The same build, opened again, shows its check and takes the player's decision as before.
        await updateBuild(server.root, id, {}, build => ({ ...build, sealed: false }));
        const open = await readBuild(server, id);
        assert.deepEqual(open.interview.characterChecks.map(check => [check.subject.key, check.subject.cardHash, check.asWritten, check.decision]), [['mira.png', server.cardHash(), MIRA_TEXT, 'keep']]);
        const allowed = await save(server, id, { interview: decided(open, 'allow') });
        assert.equal(allowed.build.interview.characterChecks[0].decision, 'allow', 'an open build still takes the decision');
        // Sealed again, the decision stays in the account and leaves every answer, before and after the invitation is deleted.
        await updateBuild(server.root, id, {}, build => ({ ...build, sealed: true }));
        sealed(await save(server, id, { interview: { rounds: [], characterChecks: [] } }), 'the sealed save');
        await deleteCastSelection(server.root, selection.id);
        const gone = await call(server, 'GET', `/builds/${id}`);
        assert.equal(gone.status, 200, JSON.stringify(gone.data));
        sealed(gone.data, 'the sealed reopen after the invitation was deleted');
        assert.deepEqual(gone.data.castMissing, [{ id: null, name: null, role: null }]);
        const kept = requireBuild(server.root, id).build.interview.characterChecks;
        assert.deepEqual(kept.map(check => [check.subject.key, check.decision]), [['mira.png', 'allow']], 'the decision is kept inside the account');
    });

    it('lands a model\'s check in place of the mandatory one, once', async t => {
        const gmId = 'gm-custom2345';
        const modelCheck = { subject: 'gm', trait: 'relationships', asWritten: 'She is betrothed to Rowan.', proposed: 'She was once engaged, but is now single.' };
        const own = ['gm', gmId, 'relationships', modelCheck.proposed, 'keep'];
        const mandatory = ['gm', gmId, 'relationships', 'Lady Marigold can become a bonded character in this kamige.'];
        const { server, id, answer } = await begun(t, { focus: 'romance', script: 'live' });
        seededGm(server);
        const init = await readBuild(server, id);
        await save(server, id, { setup: { ...init.setup, gm: gmId, gmInStory: true }, brief: { ...init.brief, kamige: { ...init.brief.kamige, bonded: [GM_AVATAR_ID, 'bryony-sallow'] } } });
        const placeholder = (await readBuild(server, id)).interview.characterChecks[0];
        assert.deepEqual(brief({ interview: { characterChecks: [placeholder] } }), [[...mandatory, 'keep']], 'the mandatory check waits for the player');
        const raising = checks => async (request) => {
            const reply = await answer(request);
            return { ...reply, text: reply.text.replace('"characterChecks":[]', `"characterChecks":${JSON.stringify(checks)}`) };
        };
        server.model.answers.set('build-premise', raising([modelCheck]));
        const drafted = await job(server, id, { action: 'write', parts: ['premise'] });
        assert.equal(drafted.status, 'completed', JSON.stringify(drafted).slice(0, 1500));
        assert.deepEqual(brief(await readBuild(server, id)), [own], 'the model\'s own check takes the mandatory one\'s place');
        // A later step that raises a check for a card follows the same rule: the mandatory one stands down, and the same check is never stored twice.
        const { ref } = invited(server);
        const draftedBuild = await readBuild(server, id);
        await save(server, id, { setup: { ...draftedBuild.setup, castSelection: ref }, brief: { ...draftedBuild.brief, kamige: { ...draftedBuild.brief.kamige, bonded: [GM_AVATAR_ID, miraId, 'bryony-sallow'] } } });
        assert.deepEqual(brief(await readBuild(server, id)), [own, ['card', 'mira.png', 'relationships', proposal, 'keep']], 'choosing Mira raises her check');
        const miraCheck = { subject: 'mira.png', trait: 'relationships', asWritten: MIRA_TEXT, proposed: 'Mira may leave her lantern unlit in this kamige.' };
        server.model.answers.set('build-questions', JSON.stringify({ questions: [{ plain: 'What kind of route suits the lamplighter?', suggestions: ['Slow Burn'] }], characterChecks: [miraCheck] }));
        const asked = await job(server, id, { action: 'questions' });
        assert.equal(asked.status, 'completed', JSON.stringify(asked).slice(0, 1500));
        assert.deepEqual(brief(await readBuild(server, id)), [own, ['card', 'mira.png', 'relationships', miraCheck.proposed, 'keep']], 'the model\'s check for a card takes the mandatory one\'s place too');
        await job(server, id, { action: 'questions' });
        assert.deepEqual(brief(await readBuild(server, id)), [own, ['card', 'mira.png', 'relationships', miraCheck.proposed, 'keep']], 'the same check raised again lands nothing');
    });

    it('keeps a decision the player already made, whoever raises the check later', async t => {
        const gmId = 'gm-custom2345';
        const modelCheck = { subject: 'gm', trait: 'relationships', asWritten: 'She is betrothed to Rowan.', proposed: 'She was once engaged, but is now single.' };
        const mandatory = ['gm', gmId, 'relationships', 'Lady Marigold can become a bonded character in this kamige.'];
        const { server, id, answer } = await begun(t, { focus: 'romance', script: 'live' });
        seededGm(server);
        const init = await readBuild(server, id);
        await save(server, id, { setup: { ...init.setup, gm: gmId, gmInStory: true }, brief: { ...init.brief, kamige: { ...init.brief.kamige, bonded: [GM_AVATAR_ID, 'bryony-sallow'] } } });
        const placeholder = (await readBuild(server, id)).interview.characterChecks[0];
        const raising = checks => async (request) => {
            const reply = await answer(request);
            return { ...reply, text: reply.text.replace('"characterChecks":[]', `"characterChecks":${JSON.stringify(checks)}`) };
        };
        // The player allowed the plan's check first: the model's check for the same person is left out.
        await updateBuild(server.root, id, {}, build => ({ ...build, interview: { ...build.interview, characterChecks: [{ ...placeholder, decision: 'allow' }] } }));
        server.model.answers.set('build-premise', raising([modelCheck]));
        const drafted = await job(server, id, { action: 'write', parts: ['premise'] });
        assert.equal(drafted.status, 'completed', JSON.stringify(drafted).slice(0, 1500));
        const stood = (await readBuild(server, id)).interview.characterChecks;
        assert.deepEqual(brief({ interview: { characterChecks: stood } }), [[...mandatory, 'allow']]);
        assert.equal(stood[0].id, placeholder.id, 'the check the player decided about is the same check');
        // A card's check the player allowed stands the same way.
        const { ref } = invited(server);
        const draftedBuild = await readBuild(server, id);
        await save(server, id, { setup: { ...draftedBuild.setup, castSelection: ref }, brief: { ...draftedBuild.brief, kamige: { ...draftedBuild.brief.kamige, bonded: [GM_AVATAR_ID, miraId, 'bryony-sallow'] } } });
        const withMira = (await readBuild(server, id)).interview.characterChecks;
        assert.equal(withMira.length, 2);
        await updateBuild(server.root, id, {}, build => ({ ...build, interview: { ...build.interview, characterChecks: build.interview.characterChecks.map(check => check.subject.key === 'mira.png' ? { ...check, decision: 'allow' } : check) } }));
        const miraCheck = { subject: 'mira.png', trait: 'relationships', asWritten: MIRA_TEXT, proposed: 'Mira may leave her lantern unlit in this kamige.' };
        server.model.answers.set('build-questions', JSON.stringify({ questions: [{ plain: 'What kind of route suits the lamplighter?', suggestions: ['Slow Burn'] }], characterChecks: [miraCheck] }));
        const asked = await job(server, id, { action: 'questions' });
        assert.equal(asked.status, 'completed', JSON.stringify(asked).slice(0, 1500));
        const allowed = (await readBuild(server, id)).interview.characterChecks;
        assert.deepEqual(brief({ interview: { characterChecks: allowed } }), [[...mandatory, 'allow'], ['card', 'mira.png', 'relationships', proposal, 'allow']], 'both Allows stand and neither model check lands');
        assert.deepEqual(allowed.map(check => check.id), withMira.map(check => check.id), 'under the ids the player decided about');
    });

    it('carries an Allow only while the card it was given on is the card the model is shown', async t => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'live' });
        const { ref } = invited(server);
        const init = await readBuild(server, id);
        await save(server, id, { setup: { ...init.setup, castSelection: ref }, brief: { ...init.brief, kamige: { ...init.brief.kamige, bonded: ['bryony-sallow', miraId] } } });
        const raised = await readBuild(server, id);
        assert.deepEqual(brief(raised), [['card', 'mira.png', 'relationships', proposal, 'keep']], 'choosing Mira raises her check at once');
        await job(server, id, { action: 'write', parts: ['premise'] });
        await save(server, id, { interview: decided(raised, 'allow') });
        /** What the next job's steps are told about allowances. */
        const told = async () => {
            const from = server.model.requests.length;
            const done = await job(server, id, { action: 'questions' });
            assert.equal(done.status, 'completed', JSON.stringify(done).slice(0, 1500));
            return allowancesIn(server.model.requests.slice(from));
        };
        // While the card is as it was, the player's Allow is what the model is told.
        assert.ok((await told()).length > 0, 'the Allow on the unchanged card reaches the model');
        // The card changes under an Allow whose fingerprint was forced away: nothing stale is sent.
        rewriteMira(server, 'She is married to Jonas.');
        await updateBuild(server.root, id, {}, (build) => { const check = build.interview.characterChecks[0]; check.subject.cardHash = null; check.decision = 'allow'; return build; });
        assert.deepEqual(await told(), [], 'no stale permission reaches the model');
        const reset = (await readBuild(server, id)).interview.characterChecks;
        assert.deepEqual(brief({ interview: { characterChecks: reset } }), [['card', 'mira.png', 'relationships', proposal, 'keep']], 'the Allow is back to Keep');
        assert.equal(reset[0].subject.cardHash, server.cardHash(), 'the check now names the card as it is');
        assert.equal(reset[0].asWritten, 'She is married to Jonas.', 'and quotes it as it is');
        assert.notEqual(reset[0].id, raised.interview.characterChecks[0].id, 'under a new id, so a decision kept in the browser is not laid back on it');
        // An Allow given on the card as it is now is carried, until the card changes again.
        await save(server, id, { interview: decided(await readBuild(server, id), 'allow') });
        assert.ok((await told()).length > 0, 'the new Allow reaches the model');
        rewriteMira(server, 'She is widowed now.');
        assert.deepEqual(await told(), [], 'the Allow ended with the card it was given on');
        const ended = (await readBuild(server, id)).interview.characterChecks;
        assert.deepEqual(brief({ interview: { characterChecks: ended } }), [['card', 'mira.png', 'relationships', proposal, 'keep']]);
        assert.deepEqual([ended[0].asWritten, ended[0].subject.cardHash], ['She is widowed now.', server.cardHash()]);
        // An Allow sent back with a fingerprint the card no longer has is reset by the save itself.
        const stale = decided(await readBuild(server, id), 'allow');
        stale.characterChecks[0].subject.cardHash = 'f'.repeat(64);
        const saved = await save(server, id, { interview: stale });
        assert.deepEqual(brief(saved.build), [['card', 'mira.png', 'relationships', proposal, 'keep']], 'the save answers with the check reset');
        assert.equal(saved.build.interview.characterChecks[0].subject.cardHash, server.cardHash());
    });

    it('settles consent against the persona, the Game Master and a card that left', async () => {
        const { reconcileChecks } = await import('../src/boxes-and-kitties/builder/run.js');
        const { readCharacterChecks } = await import('../src/boxes-and-kitties/modules/build-shared.js');
        const hash = letter => letter.repeat(64);
        const quote = 'She is betrothed to Rowan.';
        const stored = [
            { id: 'check-1', subject: { kind: 'persona', key: 'persona-1', cardHash: hash('a') }, trait: 'relationships', asWritten: quote, proposed: 'Ada may end her betrothal in this kamige.', decision: 'allow' },
            { id: 'check-2', subject: { kind: 'card', key: 'mira.png', cardHash: hash('b') }, trait: 'relationships', asWritten: quote, proposed: proposal, decision: 'keep' },
            { id: 'check-3', subject: { kind: 'gm', key: 'gm-1', cardHash: hash('c') }, trait: 'relationships', asWritten: quote, proposed: 'Lady Marigold can become a bonded character in this kamige.', decision: 'keep' },
            { id: 'check-4', subject: { kind: 'card', key: 'mira.png', cardHash: hash('b') }, trait: 'relationships', asWritten: quote, proposed: 'Mira may end her betrothal in this kamige.', decision: 'allow' },
        ];
        const material = {
            kamige: { bonded: ['c-1', GM_AVATAR_ID] },
            cards: [{ id: 'c-1', key: 'mira.png', name: 'Mira', cardHash: hash('b'), text: `Mira keeps a lantern. ${quote}` }],
            gm: { key: 'gm-1', name: 'Lady Marigold', cardHash: hash('c'), text: quote },
            persona: { key: 'persona-1', name: 'Ada', cardHash: hash('a'), text: `Ada keeps the lighthouse. ${quote}` },
        };
        const withChecks = checks => ({ interview: { rounds: [], characterChecks: structuredClone(checks) } });
        /** Id, who, decision and the first character of the fingerprint each check now carries. */
        const shape = build => build.interview.characterChecks.map(check => [check.id, check.subject.kind, check.decision, check.subject.cardHash?.[0] ?? null]);
        const settledAgainst = (checks, against) => shape(reconcileChecks(withChecks(checks), against).build);
        const same = [['check-1', 'persona', 'allow', 'a'], ['check-2', 'card', 'keep', 'b'], ['check-3', 'gm', 'keep', 'c'], ['check-4', 'card', 'allow', 'b']];
        assert.equal(reconcileChecks(withChecks(stored), material).added, false, 'nothing moved, so every decision stays');
        assert.deepEqual(settledAgainst(stored, material), same);
        assert.deepEqual(settledAgainst(stored, { ...material, persona: { ...material.persona, cardHash: hash('d') } }),
            [['check-5', 'persona', 'keep', 'd'], ...same.slice(1)], 'a persona edited since its Allow was given is asked again');
        assert.deepEqual(settledAgainst(stored, { ...material, persona: null }), [['check-5', 'persona', 'keep', 'a'], ...same.slice(1)], 'a persona taken out of the build takes its Allow with it');
        assert.deepEqual(settledAgainst(stored, { ...material, gm: null, kamige: { bonded: ['c-1'] } }), [same[0], same[1], same[3]], 'the Game Master\'s check goes when they leave the story');
        assert.deepEqual(settledAgainst(stored, { ...material, cards: [], kamige: { bonded: [GM_AVATAR_ID] } }),
            [...same.slice(0, 3), ['check-5', 'card', 'keep', 'b']], 'a card that left keeps its waiting check as history and loses its Allow');
        const legacy = structuredClone(stored);
        legacy[3].subject.cardHash = null;
        assert.deepEqual(settledAgainst(legacy, material), [...same.slice(0, 3), ['check-5', 'card', 'keep', 'b']], 'an Allow with no fingerprint is asked again on the card as it is');
        const vanished = structuredClone(stored);
        Object.assign(vanished[3], { asWritten: 'She is married to Jonas.', decision: 'keep' });
        vanished[3].subject.cardHash = hash('e');
        assert.deepEqual(settledAgainst(vanished, material), same.slice(0, 3), 'a check quoting words the card no longer holds is let go');
        const reworded = structuredClone(vanished);
        reworded[3].asWritten = quote;
        assert.deepEqual(settledAgainst(reworded, material), [...same.slice(0, 3), ['check-4', 'card', 'keep', 'b']], 'a check whose words the card still holds stays, on the card as it is');
        // The persona is fingerprinted from its own words, as a card is, so a check on it carries that fingerprint.
        const [check] = readCharacterChecks([{ subject: 'persona', trait: 'relationships', asWritten: quote, proposed: 'Ada may end her betrothal in this kamige.' }], { kamige: material.kamige, persona: { ...material.persona, cardHash: undefined } }, []);
        assert.match(check.subject.cardHash, /^[a-f0-9]{64}$/);
    });

    it('quotes relationship wording as it stands, with the words that qualify it', () => {
        const text = 'She is betrothed to Rowan. She keeps the lighthouse logbook alone. Her brother tends the bar.';
        const quoteOf = (source) => {
            const [check] = kamigeRelationshipChecks({ kamige: { bonded: ['c-guest'] }, cards: [{ id: 'c-guest', key: 'guest.png', name: 'Guest', cardHash: 'c'.repeat(64), text: source }] });
            return check?.asWritten;
        };
        assert.equal(quoteOf('She is betrothed to Rowan. That story is false. She is single.'), 'She is betrothed to Rowan. That story is false. She is single.', 'a qualifier that follows is kept');
        assert.equal(quoteOf('She is betrothed to Rowan.\nOr so the villagers say.'), 'She is betrothed to Rowan.\nOr so the villagers say.', 'across a line break too');
        const apart = quoteOf(text);
        assert.equal(apart, 'She is betrothed to Rowan. [...] Her brother tends the bar.', 'lines that are not next to each other are never shown as one run of words');
        for (const span of apart.split(' [...] ')) assert.ok(text.includes(span), `an exact stretch of the card: ${span}`);
        assert.equal(quoteOf('Mira never lies.\n\nShe is betrothed to Rowan.'), 'She is betrothed to Rowan.', 'a plain sentence before is not context');
        assert.equal(quoteOf(MIRA_TEXT), MIRA_TEXT, 'a card without those words still has its opening line quoted as it stands');
        assert.equal(quoteOf(''), undefined, 'no words, no check');
    });

    it('never reuses a retired check id and rejects stale Allow saves across proposal or card changes', async t => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'live' });
        const quote = 'She is betrothed to Rowan.';
        rewriteMira(server, `Mira keeps the south lantern. ${quote}`);
        const { ref } = invited(server);
        const init = await readBuild(server, id);
        await save(server, id, { setup: { ...init.setup, castSelection: ref }, brief: { ...init.brief, kamige: { ...init.brief.kamige, bonded: [miraId] } } });
        const placeholder = (await readBuild(server, id)).interview.characterChecks[0];
        assert.equal(placeholder.id, 'check-1', 'mandatory check starts as check-1');
        assert.equal(placeholder.decision, 'keep');

        // A model replacement retires check-1; the replacement must receive a fresh id, never check-1.
        const nextProposal = 'Mira breaks off her betrothal to Rowan in this kamige.';
        server.model.answers.set('build-questions', JSON.stringify({
            questions: [{ plain: 'What kind of route suits the lamplighter?', suggestions: ['Slow Burn'] }],
            characterChecks: [{ subject: 'mira.png', trait: 'relationships', asWritten: quote, proposed: nextProposal }],
        }));
        await job(server, id, { action: 'questions' });
        const afterReplace = (await readBuild(server, id)).interview.characterChecks;
        assert.equal(afterReplace.length, 1);
        assert.notEqual(afterReplace[0].id, placeholder.id, 'retiring check-1 must never mint check-1 again');
        assert.equal(afterReplace[0].id, 'check-2');
        assert.equal(afterReplace[0].decision, 'keep');

        // A stale PUT trying to apply Allow meant for retired check-1 must not overwrite check-2 or grant Allow.
        const staleRetired = await save(server, id, {
            interview: { ...(await readBuild(server, id)).interview, characterChecks: [{ ...placeholder, decision: 'allow' }] },
        });
        assert.deepEqual(
            staleRetired.build.interview.characterChecks.map(c => [c.id, c.proposed, c.decision]),
            [['check-2', nextProposal, 'keep']],
            'stale Allow for retired check-1 cannot overwrite or approve check-2',
        );

        // Even targeting check-2's id with an older proposal, quote, trait, or cardHash must not grant Allow.
        const current = await readBuild(server, id);
        const liveCheck = current.interview.characterChecks[0];
        for (const [label, forged] of [
            ['different proposal', { ...liveCheck, proposed: 'Old proposal.', decision: 'allow' }],
            ['different quote', { ...liveCheck, asWritten: 'Mira keeps the south lantern.', decision: 'allow' }],
            ['different trait', { ...liveCheck, trait: 'personality', decision: 'allow' }],
            ['different cardHash', { ...liveCheck, subject: { ...liveCheck.subject, cardHash: '9'.repeat(64) }, decision: 'allow' }],
        ]) {
            const res = await save(server, id, {
                interview: { ...(await readBuild(server, id)).interview, characterChecks: [forged] },
            });
            assert.equal(res.build.interview.characterChecks[0].decision, 'keep', `stale PUT with ${label} must not grant Allow`);
            assert.equal(res.build.interview.characterChecks[0].proposed, nextProposal, `stale PUT with ${label} cannot alter server proposal`);
        }

        // Editing the character card on disk before a pending Allow lands must invalidate that Allow.
        const beforeEdit = await readBuild(server, id);
        const oldCheck = beforeEdit.interview.characterChecks[0];
        rewriteMira(server, `Mira keeps the south lantern. ${quote} She swore an oath at the harbour.`);
        const afterCardEdit = await save(server, id, {
            interview: { ...beforeEdit.interview, characterChecks: [{ ...oldCheck, decision: 'allow' }] },
        });
        assert.equal(afterCardEdit.build.interview.characterChecks.every(c => c.decision === 'keep'), true, 'pending Allow from an earlier card version must not survive a card edit on disk');
        assert.notEqual(afterCardEdit.build.interview.characterChecks[0].subject.cardHash, oldCheck.subject.cardHash, 'reconciled check carries the updated card hash');
    });

    it('keeps qualifying and negating context when a model replacement quotes only part of a card', async t => {
        const { readCharacterChecks } = await import('../src/boxes-and-kitties/modules/build-shared.js');
        const { server, id } = await begun(t, { focus: 'romance', script: 'live' });
        const fullText = 'She is betrothed to Rowan. That story is false. She is single.';
        rewriteMira(server, fullText);
        const cardPath = path.join(server.directories.characters, 'mira.png');
        const rawCardBefore = fs.readFileSync(cardPath);
        const { ref } = invited(server);
        const init = await readBuild(server, id);
        await save(server, id, { setup: { ...init.setup, castSelection: ref }, brief: { ...init.brief, kamige: { ...init.brief.kamige, bonded: [miraId] } } });
        assert.equal((await readBuild(server, id)).interview.characterChecks[0].asWritten, fullText);

        // Model replacement quotes only the first sentence, omitting 'That story is false. She is single.'
        server.model.answers.set('build-questions', JSON.stringify({
            questions: [{ plain: 'What kind of route suits the lamplighter?', suggestions: ['Slow Burn'] }],
            characterChecks: [{
                subject: 'mira.png',
                trait: 'relationships',
                asWritten: 'She is betrothed to Rowan.',
                proposed: 'Mira ends her betrothal to Rowan in this kamige.',
            }],
        }));
        const asked = await job(server, id, { action: 'questions' });
        assert.equal(asked.status, 'completed', JSON.stringify(asked).slice(0, 1500));
        const landed = (await readBuild(server, id)).interview.characterChecks;
        assert.equal(landed.length, 1);
        assert.equal(landed[0].asWritten, fullText, 'a model replacement cannot drop qualifying sentences that negate the quoted claim');
        assert.equal(Buffer.compare(fs.readFileSync(cardPath), rawCardBefore), 0, 'the original character card file is never altered');

        // Direct unit coverage of same-sentence negation, leading clauses, non-adjacent relationship denial, and non-relationship qualifiers.
        const checkWith = (source, asWritten, trait = 'relationships') => {
            const advisories = [];
            const [check] = readCharacterChecks(
                [{ subject: 'guest.png', trait, asWritten, proposed: 'Adjust this trait for the campaign.' }],
                { kamige: { bonded: ['c-guest'] }, cards: [{ id: 'c-guest', key: 'guest.png', name: 'Guest', cardHash: 'c'.repeat(64), text: source }] },
                advisories,
            );
            return check?.asWritten;
        };
        assert.equal(
            checkWith('She is betrothed to Rowan. That story is false. She is single.', 'She is betrothed to Rowan.'),
            'She is betrothed to Rowan. That story is false. She is single.',
            'trailing negation and correction are kept',
        );
        assert.equal(
            checkWith('She never swore to marry Rowan.', 'swore to marry Rowan'),
            'She never swore to marry Rowan.',
            'same-sentence negation before the quoted words is kept',
        );
        assert.equal(
            checkWith('Although everyone says she is betrothed to Rowan, she is single.', 'she is betrothed to Rowan'),
            'Although everyone says she is betrothed to Rowan, she is single.',
            'same-sentence leading and trailing qualifiers are kept',
        );
        assert.equal(
            checkWith('Rumour says:\nShe is betrothed to Rowan. That story is false.', 'She is betrothed to Rowan.'),
            'Rumour says:\nShe is betrothed to Rowan. That story is false.',
            'leading incomplete clause and trailing denial are kept',
        );
        assert.equal(
            checkWith('She is betrothed to Rowan. She keeps a lantern by the gate. That betrothal was a lie.', 'She is betrothed to Rowan.'),
            'She is betrothed to Rowan. [...] That betrothal was a lie.',
            'a later non-adjacent relationship contradiction in the same card is not dropped',
        );
        assert.equal(
            checkWith('She swore an oath to the crown. That oath was later declared void.', 'She swore an oath to the crown.', 'history'),
            'She swore an oath to the crown. That oath was later declared void.',
            'trailing qualifiers are preserved on non-relationship traits too',
        );
        assert.equal(
            checkWith('Mira is a lantern-keeper with silver hair who never lies.', 'never lies', 'personality'),
            'never lies',
            'an unqualified quote keeps its exact words',
        );
        assert.equal(
            checkWith('Mira is loyal. She is betrothed to Rowan.', 'She is betrothed to Rowan.'),
            'She is betrothed to Rowan.',
            'a plain unrelated sentence before a quote is not pulled in',
        );
    });

    it('keeps populated setup, interview rounds, GM text and secrets out of a sealed build view while keeping public choices and answers', async t => {
        const server = await startServer(t);
        const created = await call(server, 'POST', '/builds', { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: true, brief: { kamige: { focus: 'both', script: 'live' } } });
        assert.equal(created.status, 201, JSON.stringify(created.data));
        const id = created.data.build.id;
        const gmId = seededGm(server);
        fs.writeFileSync(
            path.join(gmDir(server.root, gmId), 'source.json'),
            JSON.stringify({
                schema: GM_SOURCE_SCHEMA, avatar: 'marigold.png', cardHash: 'a'.repeat(64),
                fields: { name: 'Lady Marigold', description: 'Lady Marigold keeps an amber spectacles case and PRIVATE-GM-MARKER-66 inside her desk.', personality: 'Composed.', scenario: '', first_mes: '', mes_example: '', creator_notes: '' },
            }, null, 2),
            'utf8',
        );
        fs.writeFileSync(
            path.join(server.accountRoot, 'characters', 'vespera_card_77.png'),
            makeCharacterPng({
                name: 'Isolde Halstead',
                description: 'Born in the flooded clocktower beneath Oakhaven with PRIVATE-CARD-MARKER-88. She is betrothed to Rowan. That story is false. She is single.',
                personality: 'Wary and watchful.',
            }),
        );
        const selection = createCastSelection(server.root, {
            items: [{ key: 'vespera_card_77.png', name: 'Isolde Halstead', role: 'guest' }],
        });
        const selRef = { id: selection.id, revision: selection.revision, manifestHash: selection.manifestHash };

        // Populate a sealed build directly with distinctive markers across setup, checks, parts and interview rounds.
        await updateBuild(server.root, id, { at: '2026-12-26T00:00:00.000Z' }, current => ({
            ...current,
            sealed: true,
            title: 'Lanterns by the Pier',
            brief: {
                ...current.brief,
                idea: 'A quiet winter mystery by the harbour.',
                kamige: { ...current.brief.kamige, bonded: [castGuestIdForAvatar('vespera_card_77.png')] },
            },
            setup: {
                ...current.setup,
                gm: gmId,
                gmInStory: true,
                tier: 'housecat',
                length: 'short',
                lore: { books: ['harbour-lore'], pathfinder: true },
                castSelection: { ...selRef, people: [{ id: castGuestIdForAvatar('vespera_card_77.png'), key: 'vespera_card_77.png', name: 'Isolde Halstead' }] },
                castFit: { 'vespera_card_77.png': 'FIT-NOTE-MARKER-42 Keep her belltower guild debt hidden until Act 3.' },
                invited: [{ name: 'Barnaby Bramwell', role: 'guest', fingerprint: 'fp-secret-99', fit: 'INVITED-FIT-MARKER-55' }],
                chatroom: {
                    enabled: true,
                    style: 'in-world',
                    extraCards: [{ key: 'extra_spy_card.png', name: 'Countess Corvina', cardHash: 'b'.repeat(64) }],
                },
            },
            parts: {
                ...current.parts,
                premise: {
                    ...current.parts.premise,
                    value: {
                        title: 'Lanterns by the Pier',
                        pitch: 'A quiet winter mystery.',
                        genre: 'mystery',
                        length: 'short',
                        threat: 'SPOILER-TWIST-MARKER-71 The harbourmaster forged the register in secret.',
                        objective: 'SPOILER-CULPRIT-MARKER-91 Recover the stolen harbour seal.',
                    },
                },
            },
            interview: {
                rounds: [{
                    id: 'round-1',
                    step: 'questions',
                    at: '2026-12-26T00:00:00.000Z',
                    askedBy: gmId,
                    greeting: 'Take your seat and watch Isolde Halstead from vespera_card_77.png closely.',
                    voiceFailed: false,
                    questions: [
                        {
                            id: 'q1',
                            plain: 'Should the winter mood feel cosy or sharp?',
                            voiced: 'Tell me plainly: should the winter mood feel cosy or sharp?',
                            suggestions: ['Cosy lanterns', 'Sharp tension', 'Ask Isolde Halstead first', 'Use FIT-NOTE-MARKER-42'],
                            answer: 'Cosy lanterns with slow pacing',
                            answerBy: 'player',
                            skipped: false,
                            open: true,
                        },
                        {
                            id: 'q2',
                            plain: 'How long should the opening linger?',
                            voiced: 'Keep PRIVATE-CARD-MARKER-88 in mind when choosing the opening pace.',
                            suggestions: ['Brief opening', 'Remember QUOTE-MARKER-33'],
                            answer: 'Brief opening',
                            answerBy: 'player',
                            skipped: false,
                            open: true,
                        },
                        {
                            id: 'q3',
                            plain: 'Should Barnaby Bramwell appear before midnight?',
                            voiced: 'Should Barnaby Bramwell step out before midnight?',
                            suggestions: ['Yes', 'No'],
                            answer: '',
                            skipped: false,
                        },
                        {
                            id: 'q4',
                            plain: 'Does extra_spy_card.png belong in the parlour scene with Countess Corvina?',
                            voiced: null,
                            suggestions: ['Parlour'],
                            answer: '',
                            skipped: false,
                        },
                        {
                            id: 'q5',
                            plain: 'Should the rumor that She is betrothed to Rowan. That story is false. QUOTE-MARKER-33 come up?',
                            voiced: null,
                            suggestions: ['Keep it quiet'],
                            answer: '',
                            skipped: false,
                        },
                        {
                            id: 'q6',
                            plain: 'How soon should the player learn that the harbourmaster forged the register in secret?',
                            voiced: 'Should SPOILER-TWIST-MARKER-71 land early?',
                            suggestions: ['Early', 'Late'],
                            answer: '',
                            skipped: false,
                        },
                        {
                            id: 'q7',
                            plain: 'Should her belltower guild debt be hinted at in Act 1?',
                            voiced: null,
                            suggestions: ['Hint'],
                            answer: '',
                            skipped: false,
                        },
                        {
                            id: 'q8',
                            plain: 'Should PRIVATE-GM-MARKER-66 appear on her desk?',
                            voiced: null,
                            suggestions: ['On the desk'],
                            answer: '',
                            skipped: false,
                        },
                    ],
                }],
                characterChecks: [{
                    id: 'check-1',
                    subject: { kind: 'card', key: 'vespera_card_77.png', cardHash: 'c'.repeat(64) },
                    trait: 'relationship',
                    asWritten: 'She is betrothed to Rowan. That story is false. QUOTE-MARKER-33',
                    proposed: 'Single and wary of suitors',
                    decision: 'keep',
                }],
            },
        }));

        const fetched = await call(server, 'GET', `/builds/${id}`);
        assert.equal(fetched.status, 200, JSON.stringify(fetched.data));
        const text = JSON.stringify(fetched.data);
        const forbidden = [
            'Isolde', 'Halstead', 'vespera_card_77', 'Barnaby', 'Bramwell',
            'Countess Corvina', 'extra_spy_card', 'FIT-NOTE-MARKER-42',
            'belltower guild debt', 'INVITED-FIT-MARKER-55', 'fp-secret-99',
            'QUOTE-MARKER-33', 'betrothed to Rowan', 'PRIVATE-CARD-MARKER-88',
            'flooded clocktower', 'PRIVATE-GM-MARKER-66', 'amber spectacles case',
            'SPOILER-TWIST-MARKER-71', 'harbourmaster forged', 'SPOILER-CULPRIT-MARKER-91',
        ];
        for (const marker of forbidden) {
            assert.ok(!text.includes(marker), `sealed GET leaked secret marker: ${marker}`);
        }

        // Intended public setup choices and opaque cast selection reference stay intact.
        const view = fetched.data.build;
        assert.equal(view.setup.gm, gmId);
        assert.equal(view.setup.gmInStory, true);
        assert.equal(view.setup.tier, 'housecat');
        assert.equal(view.setup.length, 'short');
        assert.deepEqual(view.setup.lore, { books: ['harbour-lore'], pathfinder: true });
        assert.deepEqual(view.setup.castSelection, selRef, 'opaque selection reference stays visible without people');
        assert.deepEqual(view.setup.castFit, {}, 'fit notes and filenames are cleared in public view');
        assert.deepEqual(view.setup.invited, [], 'invited list is cleared in public view');
        assert.deepEqual(view.setup.chatroom, { enabled: true, style: 'in-world', extraCards: [] }, 'public chatroom choices stay while extraCards are cleared');
        assert.deepEqual(view.interview.characterChecks, []);

        // Clean public questions, clean suggestions, clean GM text and player answers stay intact.
        assert.equal(view.interview.rounds.length, 1);
        assert.equal(view.interview.rounds[0].greeting, '', 'leaking GM greeting is stripped');
        const qIds = view.interview.rounds[0].questions.map(q => q.id);
        assert.deepEqual(qIds, ['q1', 'q2'], 'only clean questions survive');
        const [q1, q2] = view.interview.rounds[0].questions;
        assert.equal(q1.voiced, 'Tell me plainly: should the winter mood feel cosy or sharp?');
        assert.deepEqual(q1.suggestions, ['Cosy lanterns', 'Sharp tension']);
        assert.equal(q1.answer, 'Cosy lanterns with slow pacing');
        assert.equal(q2.voiced, null, 'leaking GM voiced line falls back to clean plain wording');
        assert.deepEqual(q2.suggestions, ['Brief opening']);
        assert.equal(q2.answer, 'Brief opening');

        // Saving public setup choices and an interview answer preserves hidden server-side setup secrets on disk.
        const updated = await save(server, id, {
            setup: { ...view.setup, tier: 'feral' },
            interview: {
                rounds: [{
                    ...view.interview.rounds[0],
                    questions: view.interview.rounds[0].questions.map(q => (q.id === 'q1' ? { ...q, answer: 'Sharp winter tension' } : q)),
                }],
            },
        });
        assert.equal(updated.build.setup.tier, 'feral');
        assert.equal(updated.build.interview.rounds[0].questions[0].answer, 'Sharp winter tension');
        const updatedText = JSON.stringify(updated);
        for (const marker of forbidden) {
            assert.ok(!updatedText.includes(marker), `sealed PUT response leaked secret marker: ${marker}`);
        }
        const stored = requireBuild(server.root, id).build;
        assert.equal(stored.setup.tier, 'feral');
        assert.equal(stored.setup.castSelection.people.length, 1, 'hidden castSelection.people preserved across public setup save');
        assert.equal(stored.setup.castFit['vespera_card_77.png'], 'FIT-NOTE-MARKER-42 Keep her belltower guild debt hidden until Act 3.');
        assert.equal(stored.setup.invited.length, 1, 'hidden invited list preserved across public setup save');
        assert.equal(stored.setup.chatroom.extraCards.length, 1, 'hidden chatroom.extraCards preserved across public setup save');
        assert.equal(stored.interview.characterChecks.length, 1, 'hidden characterChecks preserved on disk');
    });

    it('keeps sealed interview generation prompts and model replies free of hidden cast, card, fit, quote and spoiler markers', async t => {
        const server = await startServer(t);
        const created = await call(server, 'POST', '/builds', { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: true, brief: { kamige: { focus: 'both', script: 'live' } } });
        assert.equal(created.status, 201, JSON.stringify(created.data));
        const id = created.data.build.id;
        const gmId = seededGm(server);
        fs.writeFileSync(
            path.join(gmDir(server.root, gmId), 'source.json'),
            JSON.stringify({
                schema: GM_SOURCE_SCHEMA, avatar: 'marigold.png', cardHash: 'a'.repeat(64),
                fields: { name: 'Lady Marigold', description: 'Lady Marigold hides PRIVATE-GM-MARKER-66 inside her desk.', personality: 'Composed.', scenario: '', first_mes: '', mes_example: '', creator_notes: '' },
            }, null, 2),
            'utf8',
        );
        fs.writeFileSync(
            path.join(server.accountRoot, 'characters', 'vespera_card_77.png'),
            makeCharacterPng({
                name: 'Isolde Halstead',
                description: 'Born in the flooded clocktower beneath Oakhaven with PRIVATE-CARD-MARKER-88. She is betrothed to Rowan. That story is false.',
                personality: 'Wary.',
            }),
        );
        const selection = createCastSelection(server.root, {
            items: [{ key: 'vespera_card_77.png', name: 'Isolde Halstead', role: 'guest' }],
        });
        await updateBuild(server.root, id, { at: '2026-12-26T00:00:00.000Z' }, current => ({
            ...current,
            sealed: true,
            title: 'Lanterns by the Pier',
            brief: {
                ...current.brief,
                idea: 'A quiet winter mystery by the harbour.',
                kamige: { ...current.brief.kamige, bonded: [castGuestIdForAvatar('vespera_card_77.png')] },
            },
            setup: {
                ...current.setup,
                gm: gmId,
                castSelection: { id: selection.id, revision: selection.revision, manifestHash: selection.manifestHash, people: [{ id: castGuestIdForAvatar('vespera_card_77.png'), key: 'vespera_card_77.png', name: 'Isolde Halstead' }] },
                castFit: { 'vespera_card_77.png': 'FIT-NOTE-MARKER-42 Keep her belltower guild debt hidden.' },
                invited: [{ name: 'Barnaby Bramwell', role: 'guest', fingerprint: 'fp-secret-99', fit: 'INVITED-FIT-MARKER-55' }],
            },
            parts: {
                ...current.parts,
                premise: {
                    ...current.parts.premise,
                    value: {
                        title: 'Lanterns by the Pier',
                        pitch: 'A quiet winter mystery.',
                        genre: 'mystery',
                        length: 'short',
                        threat: 'SPOILER-TWIST-MARKER-71 The harbourmaster forged the register.',
                    },
                },
            },
            interview: {
                rounds: [],
                characterChecks: [{
                    id: 'check-1',
                    subject: { kind: 'card', key: 'vespera_card_77.png', cardHash: 'c'.repeat(64) },
                    trait: 'relationship',
                    asWritten: 'She is betrothed to Rowan. That story is false. QUOTE-MARKER-33',
                    proposed: 'Single and wary',
                    decision: 'keep',
                }],
            },
        }));

        const prompts = [];
        server.model.answers.set('build-questions', request => {
            prompts.push({ mod: 'build-questions', text: JSON.stringify(request.messages) });
            return {
                text: JSON.stringify({
                    questions: [
                        { plain: 'What mood do you prefer for the harbour night?', suggestions: ['Warm lantern glow', 'Mention Isolde Halstead'] },
                        { plain: 'Should vespera_card_77.png reveal FIT-NOTE-MARKER-42 early?', suggestions: ['Act 1'] },
                    ],
                    characterChecks: [{
                        subject: { kind: 'card', key: 'vespera_card_77.png' },
                        trait: 'relationship',
                        asWritten: 'She is betrothed to Rowan. That story is false.',
                        proposed: 'Unattached',
                    }],
                }),
                model: 'mock',
            };
        });
        server.model.answers.set('build-ask', request => {
            prompts.push({ mod: 'build-ask', text: JSON.stringify(request.messages) });
            return {
                text: JSON.stringify({
                    greeting: 'Welcome! Mind SPOILER-TWIST-MARKER-71 while you answer.',
                    questions: [{ id: 'q-1', text: 'Tell me what mood you prefer for the harbour night.' }],
                }),
                model: 'mock',
            };
        });

        const started = await run(server, await readBuild(server, id), { action: 'questions' });
        assert.equal(started.status, 202, JSON.stringify(started.data));
        const done = await settled(server, started.data.generation.operationId);
        assert.equal(done.status, 'completed', JSON.stringify(done));

        const forbidden = [
            'Isolde', 'Halstead', 'vespera_card_77', 'Barnaby', 'Bramwell',
            'FIT-NOTE-MARKER-42', 'belltower guild debt', 'INVITED-FIT-MARKER-55',
            'QUOTE-MARKER-33', 'betrothed to Rowan', 'PRIVATE-CARD-MARKER-88',
            'flooded clocktower', 'PRIVATE-GM-MARKER-66', 'SPOILER-TWIST-MARKER-71',
            'harbourmaster forged',
        ];
        assert.ok(prompts.length >= 1, 'build-questions ran');
        for (const prompt of prompts) {
            for (const marker of forbidden) {
                assert.ok(!prompt.text.includes(marker), `${prompt.mod} prompt received sealed secret: ${marker}`);
            }
        }

        const fetched = await call(server, 'GET', `/builds/${id}`);
        assert.equal(fetched.status, 200);
        const text = JSON.stringify(fetched.data);
        for (const marker of forbidden) {
            assert.ok(!text.includes(marker), `sealed GET after questions job leaked secret: ${marker}`);
        }
        const round = fetched.data.build.interview.rounds[0];
        assert.ok(round, 'clean question round was kept');
        assert.equal(round.greeting, '', 'leaking GM greeting was scrubbed');
        assert.equal(round.questions.length, 1, 'leaking question was dropped');
        assert.equal(round.questions[0].plain, 'What mood do you prefer for the harbour night?');
        assert.deepEqual(round.questions[0].suggestions, ['Warm lantern glow']);
        assert.equal(round.questions[0].voiced, 'Tell me what mood you prefer for the harbour night.');
        const stored = requireBuild(server.root, id).build;
        assert.equal(stored.interview.characterChecks.length, 1, 'sealed questions job did not add new characterChecks');
    });

    it('applies one sealed public view across Open, Save, Duplicate, Restore, Import and job reads while keeping authentic player answers', async (t) => {
        const server = await startServer(t);
        const privateSentence = 'PRIVATE-CARD-SENTENCE-99: she hides a brass key under the floorboards.';
        const cardKey = 'vespera_sealed_paths.png';
        fs.writeFileSync(
            path.join(server.accountRoot, 'characters', cardKey),
            makeCharacterPng({ name: 'Isolde Halstead', description: `${privateSentence} She watches the pier.` }),
        );
        const sel = createCastSelection(server.root, { items: [{ key: cardKey, name: 'Isolde Halstead', role: 'Invited character' }] });
        const created = await call(server, 'POST', '/builds', { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: true });
        assert.equal(created.status, 201);
        const id = created.data.build.id;

        await updateBuild(server.root, id, {}, (build) => ({
            ...build,
            setup: {
                ...build.setup,
                castSelection: { id: sel.id, revision: sel.revision, manifestHash: sel.manifestHash, people: [{ id: castGuestIdForAvatar(cardKey), key: cardKey, name: 'Isolde Halstead' }] },
                castFit: { [cardKey]: 'FIT-MARK-SECRET: keep her quiet until act two.' },
                invited: [{ name: 'Bo', role: 'cast', fingerprint: 'FP-BO-88', fit: 'INVITED-SECRET-77: enters at dusk.' }],
            },
            interview: {
                ...build.interview,
                rounds: [{
                    id: 'r-1',
                    step: 'questions',
                    askedBy: 'beau',
                    greeting: 'Welcome back.',
                    voiceFailed: 'INVITED-SECRET-77: raw failure detail',
                    questions: [
                        { id: 'q-safe', plain: 'What pacing feels right for the first evening?', voiced: 'What pacing feels right for the first evening?', suggestions: ['Brisk', 'Mention Isolde Halstead'], answer: '', skipped: false, open: true },
                        { id: 'q-card', plain: `Should we keep ${privateSentence}?`, voiced: null, suggestions: [], answer: 'Yes', skipped: false },
                        { id: 'q-legacy', plain: 'Any extra tone notes?', voiced: null, suggestions: [], answer: 'FIT-MARK-SECRET', skipped: false },
                    ],
                }],
            },
        }), '2026-04-12T10:00:00.000Z');

        const secrets = ['PRIVATE-CARD-SENTENCE-99', 'brass key under the floorboards', 'FIT-MARK-SECRET', 'INVITED-SECRET-77', 'FP-BO-88', cardKey, 'Isolde', 'Halstead'];
        const assertClean = (label, payload) => {
            const raw = JSON.stringify(payload);
            for (const marker of secrets) {
                assert.equal(raw.includes(marker), false, `${label} leaked sealed secret: ${marker}`);
            }
        };

        // Open (GET)
        const opened = await call(server, 'GET', `/builds/${id}`);
        assert.equal(opened.status, 200);
        assertClean('GET', opened.data);
        assert.equal(opened.data.build.interview.rounds[0].voiceFailed, 'checks_failed', 'unsafe arbitrary voiceFailed text is scrubbed to a safe code');
        assert.deepEqual(opened.data.build.interview.rounds[0].questions.map(q => q.id), ['q-safe']);

        // Save (PUT) an authentic player answer on the safe question + attempt to edit hidden question or overwrite plain text.
        const saved = await call(server, 'PUT', `/builds/${id}`, {
            revision: opened.data.build.revision,
            interview: {
                rounds: [{
                    id: 'r-1',
                    questions: [
                        { id: 'q-safe', plain: 'TAMPERED QUESTION', answer: 'Keep the pacing brisk.', skipped: false },
                        { id: 'q-card', answer: 'TAMPERED HIDDEN ANSWER', skipped: true },
                    ],
                }],
            },
        });
        assert.equal(saved.status, 200);
        assertClean('PUT', saved.data);
        assert.equal(saved.data.build.interview.rounds[0].questions[0].plain, 'What pacing feels right for the first evening?');
        assert.equal(saved.data.build.interview.rounds[0].questions[0].answer, 'Keep the pacing brisk.');

        // Hidden records and setup remain privately preserved on disk, and hidden question was not mutated.
        const disk = requireBuild(server.root, id).build;
        assert.equal(disk.setup.castFit[cardKey], 'FIT-MARK-SECRET: keep her quiet until act two.');
        assert.equal(disk.interview.rounds[0].questions.find(q => q.id === 'q-card').answer, 'Yes');
        assert.equal(disk.interview.rounds[0].questions.find(q => q.id === 'q-safe').answerBy, 'player');

        // Reopen (GET) keeps authentic player answer.
        const reopened = await call(server, 'GET', `/builds/${id}`);
        assert.equal(reopened.status, 200);
        assertClean('reopen GET', reopened.data);
        assert.equal(reopened.data.build.interview.rounds[0].questions[0].answer, 'Keep the pacing brisk.');

        // Duplicate (POST /:id/copy) applies the same sealed public view and preserves the player answer.
        const copied = await call(server, 'POST', `/builds/${id}/copy`, {});
        assert.equal(copied.status, 201);
        assertClean('Duplicate', copied.data);
        assert.equal(copied.data.build.interview.rounds[0].questions[0].answer, 'Keep the pacing brisk.');

        // Snapshot a version, change the answer, then Restore (POST /:id/versions/:n/restore).
        const snap = await call(server, 'POST', `/builds/${id}/versions`, {});
        assert.equal(snap.status, 201);
        const changed = await call(server, 'PUT', `/builds/${id}`, {
            revision: reopened.data.build.revision,
            interview: { rounds: [{ id: 'r-1', questions: [{ id: 'q-safe', answer: 'Slow and eerie.', skipped: false }] }] },
        });
        assert.equal(changed.status, 200);
        const restored = await call(server, 'POST', `/builds/${id}/versions/${snap.data.version.n}/restore`, { revision: changed.data.build.revision });
        assert.equal(restored.status, 200);
        assertClean('Restore', restored.data);
        assert.equal(restored.data.build.interview.rounds[0].questions[0].answer, 'Keep the pacing brisk.');

        // Deliberate Export remains readable with its spoiler warning.
        const exported = await call(server, 'GET', `/builds/${id}/export`);
        assert.equal(exported.status, 200);
        assert.equal(exported.data.sealed, true);
        assert.ok(JSON.stringify(exported.data).includes('FIT-MARK-SECRET'), 'deliberate export retains stored build data');

        // Import (POST /import) of a sealed file hides cards/invited/notes/fingerprints beside sanitised setup.
        const imported = await call(server, 'POST', '/builds/import', exported.data);
        assert.equal(imported.status, 201);
        assertClean('Import', imported.data);
        assert.deepEqual(imported.data.cards, [], 'sealed import returns no invited cards list');

        // Job read (GET /:id/job) on a sealed build never leaks secrets.
        const jobRead = await call(server, 'GET', `/builds/${id}/job`);
        assert.equal(jobRead.status, 200);
        assertClean('GET job', jobRead.data);
    });

    it('hides short hidden names Kit and Bo while keeping ordinary everyday phrases and approved GM voice lines visible', async (t) => {
        const server = await startServer(t);
        const gmId = seededGm(server);
        const basePack = JSON.parse(fs.readFileSync(path.join(gmDir(server.root, gmId), 'gm.json'), 'utf8'));
        writeGmPack(server.root, {
            ...basePack,
            displayName: 'Clockwork Host',
            voiceSheet: { ...basePack.voiceSheet, summary: 'Short measured sentences.', cadence: 'Crisp and observant.' },
        });
        fs.writeFileSync(
            path.join(gmDir(server.root, gmId), 'source.json'),
            JSON.stringify({
                schema: GM_SOURCE_SCHEMA,
                avatar: 'clockwork_gm.png',
                fields: { name: 'Clockwork Host', description: 'SaffronWeatherVane note for the author.', personality: 'Measured.' },
            }),
        );
        const created = await call(server, 'POST', '/builds', { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: true });
        assert.equal(created.status, 201);
        const id = created.data.build.id;

        await updateBuild(server.root, id, {}, (build) => ({
            ...build,
            setup: {
                ...build.setup,
                gm: gmId,
                invited: [{ name: 'Bo', role: 'cast', fingerprint: 'fp-bo-1', fit: 'Keeps the lantern.' }],
            },
            interview: {
                ...build.interview,
                rounds: [{
                    id: 'r-1',
                    step: 'questions',
                    askedBy: gmId,
                    greeting: 'Good evening.',
                    voiceFailed: null,
                    questions: [
                        { id: 'q-kit', plain: 'Should Kit arrive before dinner?', voiced: null, suggestions: [], answer: '', skipped: false },
                        { id: 'q-bo', plain: 'Who helps Bo at the harbour?', voiced: null, suggestions: [], answer: '', skipped: false },
                        { id: 'q-gm', plain: 'What is SaffronWeatherVane note for the author?', voiced: null, suggestions: [], answer: '', skipped: false },
                        { id: 'q-level', plain: 'What content level feels comfortable here?', voiced: null, suggestions: ['Gentle'], answer: '', skipped: false, open: true },
                        { id: 'q-do', plain: 'What do you do first when the fog rolls in?', voiced: null, suggestions: ['Watch quietly'], answer: '', skipped: false, open: true },
                        { id: 'q-ok', plain: 'Is it all right if we use short measured sentences?', voiced: null, suggestions: ['All right'], answer: '', skipped: false, open: true },
                    ],
                }],
            },
        }), '2026-04-12T10:05:00.000Z');

        const got = await call(server, 'GET', `/builds/${id}`);
        assert.equal(got.status, 200);
        const ids = got.data.build.interview.rounds[0].questions.map(q => q.id);
        assert.deepEqual(ids, ['q-level', 'q-do', 'q-ok'], 'Kit, Bo and private GM note are hidden while everyday phrases and approved voiceSheet lines survive');

        // The same six, written by the model this time: the check on new questions tells them apart too.
        const fresh = await call(server, 'POST', '/builds', { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: true });
        assert.equal(fresh.status, 201, JSON.stringify(fresh.data));
        const freshId = fresh.data.build.id;
        const { gm, invited: brought } = requireBuild(server.root, id).build.setup;
        await updateBuild(server.root, freshId, {}, build => ({ ...build, setup: { ...build.setup, gm, invited: brought } }), '2026-04-12T10:12:00.000Z');
        const everyday = ['What content level feels comfortable here?', 'What do you do first when the fog rolls in?', 'Is it all right if we use short measured sentences?'];
        server.model.answers.set('build-questions', () => ({
            text: JSON.stringify({
                questions: ['Should Kit arrive before dinner?', 'Who helps Bo at the harbour?', 'What is SaffronWeatherVane note for the author?', ...everyday].map(plain => ({ plain, suggestions: [] })),
                characterChecks: [],
            }),
            model: 'mock',
        }));
        const asked = await job(server, freshId, { action: 'questions' });
        assert.equal(asked.status, 'completed', JSON.stringify(asked));
        assert.deepEqual((await readBuild(server, freshId)).interview.rounds.flatMap(round => round.questions.map(q => q.plain)), everyday);
    });

    it('sends the same safe previous answers to both build-questions and build-ask while hiding custom GM source notes', async (t) => {
        const prompts = [];
        const server = await startServer(t);
        server.model.answers.set('build-questions', (request) => {
            prompts.push({ mod: 'build-questions', text: JSON.stringify(request.messages) });
            return {
                text: JSON.stringify({ questions: [{ plain: 'How tense should the opening feel?', suggestions: ['Quiet tension'] }], characterChecks: [] }),
                model: 'mock',
            };
        });
        server.model.answers.set('build-ask', (request) => {
            prompts.push({ mod: 'build-ask', text: JSON.stringify(request.messages) });
            return {
                text: JSON.stringify({ greeting: 'Good evening.', questions: [{ id: 'q-1', text: 'How tense should the opening feel?' }] }),
                model: 'mock',
            };
        });
        const gmId = seededGm(server);
        const basePack = JSON.parse(fs.readFileSync(path.join(gmDir(server.root, gmId), 'gm.json'), 'utf8'));
        writeGmPack(server.root, {
            ...basePack,
            displayName: 'Clockwork Host',
            voiceSheet: { ...basePack.voiceSheet, sentenceRhythm: 'ApprovedVoiceMarker77: brisk and wry.' },
        });
        fs.writeFileSync(
            path.join(gmDir(server.root, gmId), 'source.json'),
            JSON.stringify({
                schema: GM_SOURCE_SCHEMA,
                avatar: 'clockwork_gm.png',
                fields: { name: 'Clockwork Host', creator_notes: 'SaffronWeatherVane note for the author.', description: 'Keeps hidden registers.' },
            }),
        );
        const created = await call(server, 'POST', '/builds', { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: true });
        assert.equal(created.status, 201);
        const id = created.data.build.id;

        // gmInStory is false: custom GM is only the narrator/interviewer, yet its source.json must still be treated as sealed.
        await updateBuild(server.root, id, {}, (build) => ({
            ...build,
            setup: { ...build.setup, gm: gmId, gmInStory: false },
            interview: {
                ...build.interview,
                rounds: [{
                    id: 'r-1',
                    step: 'questions',
                    askedBy: gmId,
                    greeting: '',
                    voiceFailed: null,
                    questions: [
                        { id: 'q-pub', plain: 'What mood do you prefer?', voiced: 'What mood do you prefer?', suggestions: [], answer: 'Quiet winter fog.', answerBy: 'player', skipped: false, open: true },
                        { id: 'q-secret', plain: 'What is SaffronWeatherVane note for the author?', voiced: null, suggestions: [], answer: 'A small gift.', answerBy: 'player', skipped: false },
                    ],
                }],
            },
        }), '2026-04-12T10:10:00.000Z');

        const done = await job(server, id, { action: 'questions' });
        assert.equal(done.status, 'completed', JSON.stringify(done));
        const planner = prompts.find(p => p.mod === 'build-questions');
        const voice = prompts.find(p => p.mod === 'build-ask');
        assert.ok(planner, 'build-questions ran');
        assert.ok(voice, 'build-ask ran');

        // Hidden answered custom GM note never reaches either prompt.
        for (const entry of [planner, voice]) {
            assert.equal(entry.text.includes('SaffronWeatherVane'), false, `${entry.mod} must not see hidden custom GM source note`);
            assert.equal(entry.text.includes('A small gift.'), false, `${entry.mod} must not see answer to hidden custom GM question`);
            assert.equal(entry.text.includes('Quiet winter fog.'), true, `${entry.mod} receives the safe player answer`);
        }
        // Approved voice sheet and display name still appear in build-ask's GM section (not in build-questions).
        assert.equal(voice.text.includes('Clockwork Host'), true);
        assert.equal(voice.text.includes('ApprovedVoiceMarker77: brisk and wry.'), true);
        assert.equal(planner.text.includes('ApprovedVoiceMarker77'), false);
    });

    it('grounds relationship checks in current card evidence, preserves simultaneous proposals, and blocks stale in-flight Alex checks after card changes to James', async (t) => {
        let releaseFlight = null;
        const enteredFlight = new Promise((resolve) => { releaseFlight = resolve; });
        let finishFlight = null;
        const holdFlight = new Promise((resolve) => { finishFlight = resolve; });
        let mode = 'unrelated';

        const server = await startServer(t);
        server.model.answers.set('build-questions', async () => {
            if (mode === 'unrelated') {
                return {
                    text: JSON.stringify({
                        questions: [{ plain: 'Should supper start early?', suggestions: ['Yes'] }],
                        characterChecks: [
                            { subject: 'Mira', trait: 'relationships', asWritten: 'Mira tends the lamps.', proposed: 'Mira starts courting the player.' },
                            { subject: 'Mira', trait: 'relationships', asWritten: 'She is married to Rowan.', proposed: 'Mira hides her ring during the hearing.' },
                        ],
                    }),
                    model: 'mock',
                };
            }
            releaseFlight();
            await holdFlight;
            return {
                text: JSON.stringify({
                    questions: [{ plain: 'Should the bell ring at dusk?', suggestions: ['Yes'] }],
                    characterChecks: [
                        { subject: 'Mira', trait: 'relationships', asWritten: 'She is married to Alex.', proposed: 'Mira forgets Alex completely.' },
                    ],
                }),
                model: 'mock',
            };
        });
        server.model.answers.set('build-ask', () => ({
            text: JSON.stringify({ greeting: '', questions: [{ id: 'q-1', text: 'Should supper start early?' }] }),
            model: 'mock',
        }));

        const cardPath = path.join(server.accountRoot, 'characters', 'mira.png');
        fs.writeFileSync(cardPath, makeCharacterPng({ name: 'Mira', description: 'Mira tends the lamps. She is married to Rowan.' }));
        const sel = createCastSelection(server.root, { items: [{ key: 'mira.png', name: 'Mira', role: 'Invited character' }] });
        const miraKey = castGuestIdForAvatar('mira.png');
        const created = await call(server, 'POST', '/builds', { kind: 'kamige', title: 'Lantern Oath' });
        assert.equal(created.status, 201);
        const id = created.data.build.id;

        const saved = await call(server, 'PUT', `/builds/${id}`, {
            revision: created.data.build.revision,
            brief: { ...created.data.build.brief, kamige: { ...created.data.build.brief.kamige, focus: 'romance', bonded: [miraKey] } },
            setup: { ...created.data.build.setup, castSelection: { id: sel.id, revision: sel.revision, manifestHash: sel.manifestHash } },
        });
        assert.equal(saved.status, 200);
        const initial = saved.data.build.interview.characterChecks;
        assert.equal(initial.length, 1);
        assert.equal(initial[0].asWritten, 'She is married to Rowan.');

        // 1. Model quoting unrelated 'Mira tends the lamps.' gets grounded to current relationship evidence,
        // and simultaneous proposals on the same card both survive.
        const firstRun = await job(server, id, { action: 'questions' });
        assert.equal(firstRun.status, 'completed');
        const afterFirst = (await call(server, 'GET', `/builds/${id}`)).data.build;
        assert.equal(afterFirst.interview.characterChecks.length, 2, 'both simultaneous proposals survive');
        for (const check of afterFirst.interview.characterChecks) {
            assert.equal(check.asWritten, 'She is married to Rowan.', 'unrelated quote never replaces current relationship evidence');
            assert.equal(check.decision, 'keep');
        }
        const rowanId = afterFirst.interview.characterChecks[0].id;
        const rowanHash = afterFirst.interview.characterChecks[0].subject.cardHash;

        // 2. Card changes from Rowan to Alex on disk; attempting to save Allow on old Rowan check invalidates consent
        // and refreshes evidence to Alex with a fresh Keep id.
        fs.writeFileSync(cardPath, makeCharacterPng({ name: 'Mira', description: 'Mira tends the lamps. She is married to Alex.' }));
        const tryAllow = await call(server, 'PUT', `/builds/${id}`, {
            revision: afterFirst.revision,
            interview: {
                ...afterFirst.interview,
                characterChecks: afterFirst.interview.characterChecks.map(c => ({ ...c, decision: 'allow' })),
            },
        });
        assert.equal(tryAllow.status, 200);
        const afterAlex = tryAllow.data.build.interview.characterChecks;
        assert.equal(afterAlex.length, 1);
        assert.equal(afterAlex[0].asWritten, 'She is married to Alex.');
        assert.equal(afterAlex[0].decision, 'keep');
        assert.notEqual(afterAlex[0].id, rowanId);

        // 3. While build-questions is in flight reading Alex, card changes to James on disk;
        // the outdated Alex check must not land when generation completes.
        mode = 'inflight-alex';
        const started = await run(server, await readBuild(server, id), { action: 'questions' });
        assert.equal(started.status, 202);
        await enteredFlight;
        fs.writeFileSync(cardPath, makeCharacterPng({ name: 'Mira', description: 'Mira tends the lamps. She is married to James.' }));
        finishFlight();
        const secondRun = await settled(server, started.data.generation.operationId);
        assert.equal(secondRun.status, 'completed');

        const afterJames = (await call(server, 'GET', `/builds/${id}`)).data.build.interview.characterChecks;
        assert.equal(afterJames.some(c => c.asWritten.includes('Alex') || c.proposed.includes('Alex')), false, 'outdated Alex check never lands after card changed to James');
        assert.equal(afterJames.some(c => c.asWritten === 'She is married to James.' && c.decision === 'keep'), true, 'current James relationship check is present as Keep');

        // 4. Before-use guard in briefBlocks rejects stale legacy Allow whose cardHash or evidence no longer matches.
        const blocks = briefBlocks({
            cards: [{ key: 'mira.png', name: 'Mira', cardHash: afterJames[0].subject.cardHash, text: 'Mira tends the lamps. She is married to James.' }],
            checks: [
                { subject: { kind: 'card', key: 'mira.png', cardHash: rowanHash }, subjectName: 'Mira', trait: 'relationships', asWritten: 'She is married to Rowan.', proposed: 'Old Rowan waiver', decision: 'allow' },
                { subject: { kind: 'card', key: 'mira.png', cardHash: afterJames[0].subject.cardHash }, subjectName: 'Mira', trait: 'relationships', asWritten: 'Mira tends the lamps.', proposed: 'Unrelated lamp waiver', decision: 'allow' },
            ],
            kamige: true,
        });
        assert.equal(blocks.includes('Old Rowan waiver'), false, 'stale cardHash Allow is never authorised in prompts');
        assert.equal(blocks.includes('Unrelated lamp waiver'), false, 'unrelated relationship evidence Allow is never authorised in prompts');
        assert.equal(blocks.includes('keep as written'), true);
    });

    /** A sealed kamige, and a model that asks `questions` and records every prompt it was sent. */
    const sealedKamige = async (server) => {
        const made = await call(server, 'POST', '/builds', { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: true });
        assert.equal(made.status, 201, JSON.stringify(made.data));
        return made.data.build.id;
    };
    const asking = (server, questions, voice = { greeting: 'Welcome in.', questions: [] }) => {
        const prompts = [];
        server.model.answers.set('build-questions', (request) => {
            prompts.push({ mod: 'build-questions', text: request.messages.map(message => message.content).join('\n') });
            return { text: JSON.stringify({ questions: questions.map(plain => ({ plain, suggestions: [] })), characterChecks: [] }), model: 'mock' };
        });
        server.model.answers.set('build-ask', (request) => {
            prompts.push({ mod: 'build-ask', text: request.messages.map(message => message.content).join('\n') });
            return { text: JSON.stringify(voice), model: 'mock' };
        });
        return prompts;
    };
    const shownQuestions = build => build.interview.rounds.flatMap(round => round.questions);

    it('keeps a short hidden fact and a private card sentence out of the view, both prompts and new questions', async (t) => {
        const server = await startServer(t);
        const gm = await seededGm(server);
        await rewriteMira(server, 'She is single. The heir is dead. She left before dawn.');
        const { ref } = await invited(server);
        const id = await sealedKamige(server);
        await updateBuild(server.root, id, {}, (build) => {
            const next = structuredClone(build);
            (next.parts.facts.value.facts ?? next.parts.facts.value)[0].text = 'The ring is fake.';
            next.setup = { ...next.setup, gm, castSelection: ref };
            next.interview = {
                ...next.interview,
                rounds: [{
                    id: 'round-1', step: 'questions', askedBy: null, greeting: '', voiceFailed: '',
                    questions: [
                        { id: 'q-1', plain: 'What tone?', voiced: null, suggestions: [], answer: 'The ring is fake.', skipped: false },
                        { id: 'q-2', plain: 'Should we explain that the ring is fake?', voiced: null, suggestions: [], answer: 'Later.', skipped: false },
                        { id: 'q-3', plain: 'Where do we start?', voiced: null, suggestions: [], answer: 'The heir is dead.', skipped: false },
                    ],
                }],
            };
            return next;
        }, '2026-04-12T10:10:00.000Z');
        const prompts = asking(server, ['How long is the run?', 'Should we explain that the ring is fake?', 'Do you mind that the heir is dead?']);
        const done = await job(server, id, { action: 'questions' });
        assert.equal(done.status, 'completed', JSON.stringify(done));

        const view = await call(server, 'GET', `/builds/${id}`);
        assert.deepEqual(shownQuestions(view.data.build).map(q => q.plain), ['How long is the run?'], 'the safe question still lands');
        assert.deepEqual([...new Set(prompts.map(prompt => prompt.mod))].sort(), ['build-ask', 'build-questions']);
        for (const [where, text] of [['view', JSON.stringify(view.data)], ['job', JSON.stringify(done)], ...prompts.map(prompt => [prompt.mod, prompt.text])]) {
            assert.doesNotMatch(text, /ring is fake/i, `${where} holds the hidden fact`);
            assert.doesNotMatch(text, /heir is dead/i, `${where} holds the private card sentence`);
        }
        const kept = requireBuild(server.root, id).build.interview.rounds[0].questions.map(q => q.answer);
        assert.deepEqual(kept, ['The ring is fake.', 'Later.', 'The heir is dead.'], 'the old round stays on disk untouched');
    });

    it('gives both question prompts each plain question with the player\'s own words, and keeps them for good', async (t) => {
        const server = await startServer(t);
        const gm = await seededGm(server);
        const id = await sealedKamige(server);
        await updateBuild(server.root, id, {}, build => ({ ...build, setup: { ...build.setup, gm } }), '2026-04-12T10:10:00.000Z');
        asking(server, ['How swift should the opening be?', 'Which hour suits you?']);
        assert.equal((await job(server, id, { action: 'questions' })).status, 'completed');

        const first = await readBuild(server, id);
        const words = 'Make it swift; let "Kit" wait, please.';
        const rounds = structuredClone(first.interview.rounds);
        rounds[0].questions[0].answer = words;
        rounds[0].questions[1].skipped = true;
        await save(server, id, { interview: { ...first.interview, rounds } });

        const prompts = asking(server, ['Where does the first scene open?']);
        assert.equal((await job(server, id, { action: 'questions' })).status, 'completed');
        assert.deepEqual([...new Set(prompts.map(prompt => prompt.mod))].sort(), ['build-ask', 'build-questions']);
        for (const prompt of prompts) {
            assert.ok(prompt.text.includes(`Q: How swift should the opening be?\nA: ${words}`), `${prompt.mod}: ${prompt.text}`);
            assert.doesNotMatch(prompt.text, /Q: *\n/, prompt.mod);
        }

        // The story later says the same thing as the question: an answered question doesn't vanish for it.
        await updateBuild(server.root, id, {}, (build) => {
            const next = structuredClone(build);
            (next.parts.facts.value.facts ?? next.parts.facts.value)[0].text = 'How swift should the opening be';
            return next;
        }, '2026-04-12T10:20:00.000Z');
        const answered = build => shownQuestions(build).find(q => q.plain === 'How swift should the opening be?')?.answer;
        const opened = await readBuild(server, id);
        assert.equal(answered(opened), words, 'Reopen');
        const saved = await save(server, id, { interview: opened.interview });
        assert.equal(answered(saved.build), words, 'Save');
        const copy = await call(server, 'POST', `/builds/${id}/copy`);
        assert.equal(copy.status, 201, JSON.stringify(copy.data));
        assert.equal(answered(copy.data.build), words, 'Duplicate');
        const version = await call(server, 'POST', `/builds/${id}/versions`, {});
        assert.ok(version.status < 300, JSON.stringify(version.data));
        const { revision } = await readBuild(server, id);
        const restored = await call(server, 'POST', `/builds/${id}/versions/${version.data.version.n}/restore`, { revision });
        assert.equal(restored.status, 200, JSON.stringify(restored.data));
        assert.equal(answered(restored.data.build), words, 'Restore');
        assert.doesNotMatch(JSON.stringify(restored.data.build.interview), /"open"|answerBy/, 'the server keeps its own marks to itself');
    });

    it('keeps imported rounds private, out of the way of new questions, and trusts no mark a file carries', async (t) => {
        const server = await startServer(t);
        const id = await sealedKamige(server);
        const plain = 'How long should the first chapter be?';
        asking(server, [plain]);
        assert.equal((await job(server, id, { action: 'questions' })).status, 'completed');
        assert.equal(shownQuestions(await readBuild(server, id)).length, 1);
        const file = await call(server, 'GET', `/builds/${id}/export`);
        assert.equal(file.status, 200);
        assert.doesNotMatch(JSON.stringify(file.data), /"open":true/, 'a file never carries the mark');

        const forged = JSON.parse(JSON.stringify(file.data), (key, value) => (
            value && typeof value === 'object' && value.plain === plain ? { ...value, answer: 'Forged words.', answerBy: 'player', open: true } : value
        ));
        assert.match(JSON.stringify(forged), /Forged words/);
        const back = await call(server, 'POST', '/builds/import', forged);
        assert.equal(back.status, 201, JSON.stringify(back.data));
        const copyId = back.data.build.id;
        assert.deepEqual(back.data.build.interview.rounds, []);
        const disk = () => requireBuild(server.root, copyId).build.interview.rounds;
        assert.equal(disk().length, 1, 'kept on disk');
        assert.equal(disk()[0].questions[0].open, undefined);
        assert.equal(disk()[0].questions[0].answerBy, undefined);

        // As many private rounds as a build may hold: they use up none of the player's own.
        await updateBuild(server.root, copyId, {}, (build) => {
            const [round] = build.interview.rounds;
            const rounds = Array.from({ length: BUILD_COUNTS.rounds }, (_, at) => ({ ...structuredClone(round), id: `round-${at + 1}` }));
            return { ...build, interview: { ...build.interview, rounds } };
        }, '2026-04-12T10:20:00.000Z');
        const prompts = asking(server, [plain]);
        const again = await job(server, copyId, { action: 'questions' });
        assert.equal(again.status, 'completed', JSON.stringify(again));
        assert.deepEqual(shownQuestions(await readBuild(server, copyId)).map(q => [q.plain, q.answer]), [[plain, '']]);
        assert.equal(disk().length, BUILD_COUNTS.rounds + 1, 'the private rounds are all still there');
        assert.doesNotMatch(prompts.map(prompt => prompt.text).join('\n'), /Forged words|How long should the first chapter be/);
    });

    it('shows the plain question when the voiced wording gives something away', async (t) => {
        const server = await startServer(t);
        const gm = await seededGm(server);
        const id = await sealedKamige(server);
        await updateBuild(server.root, id, {}, (build) => {
            const next = structuredClone(build);
            (next.parts.facts.value.facts ?? next.parts.facts.value)[0].text = 'The ring is fake.';
            next.setup = { ...next.setup, gm };
            return next;
        }, '2026-04-12T10:10:00.000Z');
        asking(server, ['How long is the run?'], { greeting: 'Sit down.', questions: [{ id: 'q-1', text: 'The ring is fake. How long is the run?' }] });
        assert.equal((await job(server, id, { action: 'questions' })).status, 'completed');
        const [question] = shownQuestions(await readBuild(server, id));
        assert.equal(question.plain, 'How long is the run?');
        assert.equal(question.voiced ?? null, null);
    });

    it('keeps separated relationship passages apart, so neither proposal is lost', async (t) => {
        const { server, id, answer } = await begun(t, { focus: 'romance', script: 'live' });
        await rewriteMira(server, 'She is betrothed to Rowan. The lamps burn brightly. Her brother lives abroad.');
        const before = server.cardHash();
        const { ref } = await invited(server);
        const opened = await readBuild(server, id);
        await save(server, id, { setup: { ...opened.setup, castSelection: ref }, brief: { ...opened.brief, kamige: { ...opened.brief.kamige, bonded: [miraId] } } });
        server.model.answers.set('build-questions', () => ({
            text: JSON.stringify({
                questions: [],
                characterChecks: ['End the engagement.', 'Start a courtship.'].map(proposed => ({ subject: 'mira.png', trait: 'relationships', asWritten: 'She is betrothed to Rowan.', proposed })),
            }),
            model: 'mock',
        }));
        const done = await job(server, id, { action: 'questions' });
        assert.equal(done.status, 'completed', JSON.stringify(done));
        const checks = requireBuild(server.root, id).build.interview.characterChecks;
        for (const proposed of ['End the engagement.', 'Start a courtship.']) {
            const check = checks.find(item => item.proposed === proposed);
            assert.ok(check, `${proposed} was dropped: ${JSON.stringify(checks)}`);
            assert.equal(check.asWritten, 'She is betrothed to Rowan. [...] Her brother lives abroad.');
            assert.deepEqual(check.passages, ['She is betrothed to Rowan.', 'Her brother lives abroad.']);
            assert.equal(check.decision, 'keep');
        }
        assert.equal(server.cardHash(), before, 'the card file is untouched');
        assert.ok(answer);
    });

    it('quotes a statement with the sentence that takes it back, and asks again about a shortened quote', async (t) => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'live' });
        const whole = 'Her diary says she is married to Rowan. The entry was forged.';
        await rewriteMira(server, whole);
        const { ref } = await invited(server);
        const opened = await readBuild(server, id);
        await save(server, id, { setup: { ...opened.setup, castSelection: ref }, brief: { ...opened.brief, kamige: { ...opened.brief.kamige, bonded: [miraId] } } });
        server.model.answers.set('build-questions', () => ({
            text: JSON.stringify({ questions: [], characterChecks: [{ subject: 'mira.png', trait: 'relationships', asWritten: 'she is married to Rowan.', proposed: 'End the marriage.' }] }),
            model: 'mock',
        }));
        assert.equal((await job(server, id, { action: 'questions' })).status, 'completed');
        const checks = () => requireBuild(server.root, id).build.interview.characterChecks;
        const divorce = () => checks().find(item => item.proposed === 'End the marriage.');
        assert.equal(divorce()?.asWritten, whole);
        assert.equal(divorce().decision, 'keep');

        // An Allow given to the old, shortened quote isn't an Allow for the whole of it.
        const held = { key: 'mira.png', name: 'Mira', cardHash: divorce().subject.cardHash, text: whole };
        const allowed = { ...divorce(), asWritten: 'Her diary says she is married to Rowan.', decision: 'allow' };
        const words = decision => briefBlocks({ cards: [held], checks: [{ ...decision, subjectName: 'Mira' }], kamige: true });
        assert.equal(words({ ...divorce(), decision: 'allow' }).includes('End the marriage.'), true, 'an Allow for the whole quote counts');
        assert.equal(words(allowed).includes('End the marriage.'), false);
        await updateBuild(server.root, id, {}, build => ({
            ...build, interview: { ...build.interview, characterChecks: build.interview.characterChecks.map(item => (item.proposed === 'End the marriage.' ? allowed : item)) },
        }), '2026-04-12T10:30:00.000Z');
        assert.equal((await job(server, id, { action: 'questions' })).status, 'completed');
        assert.equal(divorce()?.asWritten, whole);
        assert.equal(divorce().decision, 'keep', 'asked again');
    });

    it('drops an Allow when any one of its passages changes on the card', async (t) => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'live' });
        await rewriteMira(server, 'She is betrothed to Rowan. The lamps burn brightly. Her brother lives abroad.');
        const { ref } = await invited(server);
        const opened = await readBuild(server, id);
        await save(server, id, { setup: { ...opened.setup, castSelection: ref }, brief: { ...opened.brief, kamige: { ...opened.brief.kamige, bonded: [miraId] } } });
        const asked = await readBuild(server, id);
        assert.ok(asked.interview.characterChecks.length);
        const allowed = await save(server, id, { interview: decided(asked, 'allow') });
        assert.ok(allowed.build.interview.characterChecks.every(item => item.decision === 'allow'));
        await rewriteMira(server, 'She is betrothed to Rowan. The lamps burn brightly. Her brother drowned at sea.');
        server.model.answers.set('build-questions', () => ({ text: JSON.stringify({ questions: [], characterChecks: [] }), model: 'mock' }));
        assert.equal((await job(server, id, { action: 'questions' })).status, 'completed');
        const { characterChecks } = requireBuild(server.root, id).build.interview;
        assert.ok(characterChecks.length);
        assert.ok(characterChecks.every(item => item.decision === 'keep'), JSON.stringify(characterChecks));
        assert.match(characterChecks[0].asWritten, /drowned at sea/);
    });

    it('leaves the questions of an open kamige as they were, with no server mark', async (t) => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'live' });
        asking(server, ['How long is the run?']);
        assert.equal((await job(server, id, { action: 'questions' })).status, 'completed');
        const { rounds } = requireBuild(server.root, id).build.interview;
        assert.ok(rounds.length);
        assert.doesNotMatch(JSON.stringify(rounds), /"open"/);
        assert.ok(shownQuestions(await readBuild(server, id)).some(q => q.plain === 'How long is the run?'));
    });

    it('says why the questions could not be voiced by a code alone in a sealed kamige', async (t) => {
        const { server, id } = await begun(t, { focus: 'romance', script: 'live' });
        const words = 'PROVIDER-WORDS-55 the lamplighter did it';
        asking(server, ['How long is the run?']);
        server.model.answers.set('build-ask', () => { throw new Error(words); });
        const { setup } = await readBuild(server, id);
        await save(server, id, { setup: { ...setup, gm: 'beau' } });
        const open = await job(server, id, { action: 'questions' });
        assert.equal(open.result.voice.reason, 'model_error', JSON.stringify(open));
        assert.ok(open.result.voice.detail.includes(words), 'an open kamige still shows the whole error');

        await updateBuild(server.root, id, {}, build => ({ ...build, sealed: true }));
        const sealed = await job(server, id, { action: 'questions' });
        assert.equal(sealed.result.voice.reason, 'model_error', JSON.stringify(sealed));
        assert.equal('detail' in sealed.result.voice, false);
        assert.doesNotMatch(JSON.stringify([sealed, await readBuild(server, id)]), /PROVIDER-WORDS-55|lamplighter/);
    });
});

describe('Invited characters whose card is missing, replaced, renamed or shared a name (V11 cast recovery)', () => {
    const MIRA = { name: 'Mira', description: 'Mira keeps the harbour Lantern lit. She is married to Rowan.', personality: 'Steady and watchful.' };
    const JADE = { name: 'Jade', description: 'Jade maps the sea caves with a silver Compass. She is single.', personality: 'Restless.' };
    const EVE = { name: 'Eve', description: 'Eve is a stranger who owns a Lantern. She is married to Hart.', personality: 'Sly.' };
    const KEEPSAKES = { 'mira.png': 'Lantern', 'jade.png': 'Compass', 'Mira.png': 'Lantern', 'Jade.png': 'Compass' };
    const miraId = castGuestIdForAvatar('mira.png');
    const jadeId = castGuestIdForAvatar('jade.png');
    const fileOf = (server, key) => path.join(server.directories.characters, key);
    const put = (server, key, card) => {
        const png = makeCharacterPng(card);
        fs.writeFileSync(fileOf(server, key), png);
        return png;
    };
    const refOf = ({ id, revision, manifestHash }) => ({ id, revision, manifestHash });
    const ok = (answer, status = 200) => {
        assert.equal(answer.status, status, JSON.stringify(answer.data).slice(0, 1500));
        return answer.data;
    };
    const refusal = (answer, words) => {
        assert.deepEqual([answer.status, answer.data.error], [409, 'cast_selection_missing'], JSON.stringify(answer.data).slice(0, 1500));
        assert.match(answer.data.message, words);
        return answer.data.message;
    };
    const open = async (server, id) => ok(await call(server, 'GET', `/builds/${id}`));
    const save = async (server, id, body) => ok(await call(server, 'PUT', `/builds/${id}`, { revision: (await readBuild(server, id)).revision, ...body }));
    const invite = async (server, id, selection) => save(server, id, { setup: { ...(await readBuild(server, id)).setup, castSelection: refOf(selection) } });
    /** Changes the invitation as the picker does: by file name and role, never with a name. */
    const pick = async (server, selectionId, op, keys, role = 'guest') => ok(await call(server, 'PUT', `/cast-selections/${selectionId}`, { op, items: keys.map(key => ({ key, role })) }));
    const picked = async (server, keys) => pick(server, ok(await call(server, 'POST', '/cast-selections', {}), 201).id, 'add', keys);
    const play = (server, id) => call(server, 'POST', '/drafts', { buildId: id });
    const begin = (server, draft, extra = {}) => call(server, 'POST', `/drafts/${draft.id}/begin`, {
        revision: draft.revision, character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: draft.scenario.recommendedTier, length: draft.scenario.length,
        gm: 'beau', gmInStory: true, castSelection: refOf(draft.build.cast), ...extra,
    });
    const review = async (server, id) => run(server, await readBuild(server, id), { action: 'review' });
    const checksOf = build => build.interview.characterChecks.map(check => [check.subject.key, check.decision]);
    const allow = async (server, id) => {
        const { interview } = await readBuild(server, id);
        return save(server, id, { interview: { ...interview, characterChecks: interview.characterChecks.map(check => ({ ...check, decision: 'allow' })) } });
    };

    /** A whole kamige written around invited main characters, each with a bond and a keepsake off their own card. */
    async function written(t, cards = { 'mira.png': MIRA }) {
        const { server, id } = await begun(t, { focus: 'romance', script: 'live' });
        for (const [key, card] of Object.entries(cards)) put(server, key, card);
        const keys = Object.keys(cards);
        const selection = createCastSelection(server.root, { items: keys.map(key => ({ key, name: cards[key].name, role: 'starter' })) });
        const init = await readBuild(server, id);
        await save(server, id, {
            setup: { ...init.setup, gm: 'beau', gmInStory: true, castSelection: refOf(selection) },
            brief: { ...init.brief, kamige: { ...init.brief.kamige, bonded: keys.map(castGuestIdForAvatar) } },
        });
        server.model.answers.set('build-keepsakes', () => ({
            text: JSON.stringify({ value: keys.map(key => ({ owner: key, name: KEEPSAKES[key], about: 'As always.' })), questions: [], characterChecks: [], coverage: 'Keepsakes.' }), model: 'mock',
        }));
        const done = await write(server, id);
        assert.equal(done.status, 'completed', JSON.stringify(done).slice(0, 1500));
        const build = await readBuild(server, id);
        assert.deepEqual(build.parts.keepsakes.value.map(item => item.name).sort(), keys.map(key => KEEPSAKES[key]).sort());
        assert.deepEqual(checksOf(build).map(([key]) => key).sort(), [...keys].sort(), 'each of them is asked about');
        return { server, id, selection };
    }

    /** Plays and begins the build, reopens the game, and says who is in it and what they carry. */
    async function game(server, id) {
        const { draft } = ok(await play(server, id), 201);
        assert.equal(JSON.stringify(draft.build).includes('needed'), false, 'what Begin checks against stays on the server');
        const { campaignId } = ok(await begin(server, draft), 201);
        ok(await call(server, 'GET', `/campaigns/${campaignId}`));
        const dir = campaignDir(server.root, campaignId);
        const { members } = JSON.parse(fs.readFileSync(path.join(dir, 'cast.json'), 'utf8'));
        const world = readWorld(dir);
        for (const member of members) {
            assert.equal(world.sealed.cast.find(person => person.id === member.id)?.name, member.name, `${member.name} is the person the story means`);
            assert.ok(world.sealed.kamige.people[member.id], `${member.name} keeps their bond`);
        }
        const { frozen, keepsakes } = readCampaignMeta(dir);
        assert.equal(frozen.cast.count, members.length);
        await testing.idle();
        return {
            people: members.map(member => [member.id, member.key, member.name, member.role]).sort(),
            carried: keepsakes.map(item => [item.owner, item.name]).sort(),
        };
    }

    it('names who pays now by name, also when they are taken out in the same save that changes the meters', async (t) => {
        const DREAD = { id: 'dread', name: 'Dread', icon: 'eye' };
        for (const [who, key, leave] of [
            ['Mira', miraId, async (server, build) => ({ castSelection: refOf(await pick(server, build.setup.castSelection.id, 'remove', ['mira.png'])) })],
            ['Mira', miraId, async () => ({ castSelection: null })],
            ['Beau', GM_AVATAR_ID, async () => ({ gm: null })],
        ]) {
            const { server, id } = await begun(t, { focus: 'both', script: 'live' });
            put(server, 'mira.png', MIRA);
            const selection = createCastSelection(server.root, { items: [{ key: 'mira.png', name: 'Mira', role: 'starter' }] });
            const init = await readBuild(server, id);
            const { meters } = kamigeSettings(init);
            await save(server, id, {
                setup: { ...init.setup, gm: 'beau', gmInStory: true, castSelection: refOf(selection) },
                brief: { ...init.brief, kamige: { ...init.brief.kamige, bonded: [key], meters: [...meters, DREAD] } },
            });
            assert.equal((await write(server, id)).status, 'completed');
            await updateBuild(server.root, id, {}, build => {
                const [hearing] = build.parts.testimonies.value.testimonies;
                hearing.npc = namesOf(build).people.find(person => ![miraId, GM_AVATAR_ID].includes(person.id)).id;
                hearing.routes.costly.effects = [{ type: 'meter.add', meter: 'dread', amount: 1 }];
                return build;
            });
            const build = await readBuild(server, id);
            const { notices = [] } = await save(server, id, {
                setup: { ...build.setup, ...await leave(server, build) },
                brief: { ...build.brief, kamige: { ...build.brief.kamige, meters } },
            });
            const said = notices.filter(notice => notice.startsWith('The costly way in '));
            for (const notice of said) {
                assert.ok(notice.includes(` from ${who}, because`), notice);
                assert.ok(!notice.includes(key), notice);
            }
            if (who === 'Mira') assert.ok(said.length > 0, 'somebody else pays now, and that is said');
        }
    });

    it('blocks missing or replaced invited cards and deleted Play copies while allowing genuine same-card edits', async (t) => {
        const { server, id } = await written(t);
        const original = fs.readFileSync(fileOf(server, 'mira.png'));
        const consent = checksOf((await allow(server, id)).build);
        assert.deepEqual(consent, [['mira.png', 'allow']]);

        // 1a. The setup's own list is gone: Begin says so and can be tried again after Play.
        const first = ok(await play(server, id), 201).draft;
        assert.notEqual(first.build.cast.id, (await readBuild(server, id)).setup.castSelection.id, 'Play made a list of its own');
        ok(await call(server, 'DELETE', `/cast-selections/${first.build.cast.id}`));
        refusal(await begin(server, first), /press Play again/);
        const before = ok(await play(server, id), 201).draft;
        assert.equal(before.id, first.id, 'Play again mends the same setup');

        // 1b. The card is gone while the invitation stays.
        fs.unlinkSync(fileOf(server, 'mira.png'));
        const missing = [{ id: miraId, name: 'Mira', role: 'starter', reason: 'card' }];
        const opened = await open(server, id);
        assert.deepEqual(opened.castMissing, missing);
        assert.match(opened.castMissingNote, /^Mira's card is no longer in your library, so this kamige cannot be written or played until you put it back \(mira\.png\)/);
        const parts = JSON.stringify(opened.build.parts);
        const saved = await save(server, id, { title: 'Lanterns Missing Mira' });
        assert.deepEqual([saved.build.title, saved.castMissing], ['Lanterns Missing Mira', missing], 'the build can still be saved');
        assert.equal(JSON.stringify(saved.build.parts), parts);
        assert.deepEqual(checksOf(saved.build), consent, 'and her Allow waits for her card');
        refusal(await play(server, id), /^Mira's card is no longer/);
        refusal(await begin(server, before), /^Mira's card is no longer .*cannot begin/);
        refusal(await review(server, id), /^Mira's card is no longer/);
        refusal(await call(server, 'POST', `/builds/${id}/estimate`, { action: 'write' }), /^Mira's card is no longer/);

        // The very same card put back brings everything back, her Allow with it.
        fs.writeFileSync(fileOf(server, 'mira.png'), original);
        const back = await save(server, id, { title: 'Lanterns' });
        assert.deepEqual([back.castMissing, 'castMissingNote' in back, checksOf(back.build)], [[], false, consent]);

        // 1c. Somebody else under her file name inherits nothing, not even after a save.
        put(server, 'mira.png', EVE);
        const replaced = await save(server, id, { title: 'Lanterns Replaced' });
        assert.deepEqual(replaced.castMissing, [{ ...missing[0], reason: 'replaced' }]);
        assert.match(replaced.castMissingNote, /^Mira's card \(mira\.png\) now holds a different character/);
        assert.doesNotMatch(JSON.stringify(replaced), /\bEve\b/, 'the stranger is not brought into the build');
        assert.equal(replaced.build.setup.castSelection.people[0].name, 'Mira', 'a save does not overwrite Mira with Eve');
        assert.deepEqual(checksOf(replaced.build), consent);
        refusal(await play(server, id), /different character/);
        refusal(await begin(server, before), /different character/);
        refusal(await review(server, id), /different character/);

        // A sealed kamige says that somebody is missing, never who.
        const whole = requireBuild(server.root, id).build;
        for (const [card, words] of [[EVE, /now holds a different character/], [null, /no longer in your library/]]) {
            if (card) put(server, 'mira.png', card);
            else fs.unlinkSync(fileOf(server, 'mira.png'));
            await updateBuild(server.root, id, {}, build => ({ ...build, sealed: true }));
            const sealed = await open(server, id);
            assert.deepEqual(sealed.castMissing, [{ id: null, name: null, role: null }]);
            assert.match(sealed.castMissingNote, words);
            const refused = refusal(await play(server, id), words);
            for (const secret of [/\bMira\b/, /\bEve\b/, /mira\.png/, new RegExp(miraId)]) assert.doesNotMatch(JSON.stringify([sealed, refused]), secret);
            await updateBuild(server.root, id, {}, build => ({ ...build, sealed: false }));
        }
        assert.deepEqual(requireBuild(server.root, id).build.setup.castSelection, whole.setup.castSelection);

        // 1d. Mira's own card, edited: she plays on, and is asked about again.
        const edited = put(server, 'mira.png', { ...MIRA, description: 'Mira keeps the harbour Lantern lit. She is married to Alex.' });
        const again = await save(server, id, { title: 'Lanterns Again' });
        assert.deepEqual(again.castMissing, []);
        assert.equal('castMissingNote' in again, false);
        assert.deepEqual([checksOf(again.build), again.build.interview.characterChecks[0].asWritten.includes('Alex')], [[['mira.png', 'keep']], true], 'an Allow is never carried over to other words');
        assert.deepEqual(await game(server, id), { people: [[miraId, 'mira.png', 'Mira', 'starter']], carried: [['Mira', 'Lantern']] });
        assert.equal(Buffer.compare(fs.readFileSync(fileOf(server, 'mira.png')), edited), 0, 'her card is exactly as it was written');
    });

    it('keeps remaining warnings on partial multi-bond re-invite and restores exact names, roles and keepsakes for both', async (t) => {
        const { server, id, selection } = await written(t, { 'mira.png': MIRA, 'jade.png': JADE });
        await allow(server, id);
        const person = (guest, name) => ({ id: guest, name, role: 'starter' });
        deleteCastSelection(server.root, selection.id);
        const both = await open(server, id);
        assert.deepEqual(both.castMissing, [person(miraId, 'Mira'), person(jadeId, 'Jade')]);
        assert.match(both.castMissingNote, /^These invited characters can no longer be found .*: Mira, Jade\.$/m);

        // One of them back, then only the other: the warning always names whoever is still missing.
        for (const [key, still] of [['jade.png', person(miraId, 'Mira')], ['mira.png', person(jadeId, 'Jade')]]) {
            const one = await invite(server, id, await picked(server, [key]));
            assert.deepEqual(one.castMissing, [still]);
            refusal(await play(server, id), new RegExp(`^${still.name} can no longer be found`));
            refusal(await review(server, id), new RegExp(`^${still.name} can no longer be found`));
        }

        // Picked again by file name alone, both come back as the main characters they were.
        const restored = await invite(server, id, await picked(server, ['mira.png', 'jade.png']));
        assert.deepEqual([restored.castMissing, 'castMissingNote' in restored], [[], false]);
        assert.deepEqual(checksOf(restored.build).sort(), [['jade.png', 'allow'], ['mira.png', 'allow']], 'on the same cards, both decisions stand');
        const { items } = ok(await call(server, 'GET', `/cast-selections/${restored.build.setup.castSelection.id}`));
        assert.deepEqual(items.map(item => [item.name, item.role]).sort(), [['Jade', 'starter'], ['Mira', 'starter']], 'the picker shows the same');
        assert.deepEqual(await game(server, id), {
            people: [[jadeId, 'jade.png', 'Jade', 'starter'], [miraId, 'mira.png', 'Mira', 'starter']].sort(),
            carried: [['Jade', 'Compass'], ['Mira', 'Lantern']],
        });
    });

    it('names each problem when several invited cards are wrong in different ways', async (t) => {
        const { server, id } = await written(t, { 'mira.png': MIRA, 'jade.png': JADE });
        put(server, 'mira.png', EVE);
        fs.unlinkSync(fileOf(server, 'jade.png'));
        const opened = await open(server, id);
        assert.deepEqual(opened.castMissing.map(person => [person.name, person.reason]).sort(), [['Jade', 'card'], ['Mira', 'replaced']]);
        assert.match(opened.castMissingNote, /^Jade's card is no longer in your library, so this kamige .*\nMira's card \(mira\.png\) now holds a different character, so this kamige/);
        put(server, 'jade.png', JADE);
        assert.deepEqual((await open(server, id)).castMissing.map(person => person.name), ['Mira'], 'one put right leaves the other');
        put(server, 'mira.png', MIRA);
        assert.deepEqual((await game(server, id)).carried, [['Jade', 'Compass'], ['Mira', 'Lantern']]);
    });

    it('recovers knowable identity on legacy builds without a people snapshot and fails safely when unknowable', async (t) => {
        const { server, id, selection } = await written(t);
        const original = fs.readFileSync(fileOf(server, 'mira.png'));
        const forget = castSelection => updateBuild(server.root, id, {}, build => ({ ...build, setup: { ...build.setup, castSelection } }));
        await forget(refOf(selection));
        assert.equal(requireBuild(server.root, id).build.setup.castSelection.people, undefined, 'as a build from before anybody was written down');
        deleteCastSelection(server.root, selection.id);

        // 3a. The card her character check was made on still says who she is. Nothing says what part she had.
        const known = await open(server, id);
        assert.deepEqual(known.castMissing, [{ id: miraId, name: 'Mira', role: null }]);
        assert.match(known.castMissingNote, /^Mira can no longer be found.*invite Mira again.*does not say who was a main character/s);

        // 3b. With another card there, or none, she is not named after it, and it cannot be picked as her.
        put(server, 'mira.png', EVE);
        const unknown = await open(server, id);
        assert.deepEqual(unknown.castMissing, [{ id: miraId, name: null, role: null }]);
        assert.match(unknown.castMissingNote, /^The character from mira\.png can no longer be found/);
        refusal(await play(server, id), /The character from mira\.png/);
        const stranger = await invite(server, id, await picked(server, ['mira.png']));
        assert.deepEqual(stranger.castMissing.map(person => [person.id, person.reason]), [[miraId, 'unsure']]);
        refusal(await play(server, id), /may not be the character you first invited/);
        fs.unlinkSync(fileOf(server, 'mira.png'));
        refusal(await play(server, id), /no longer in your library/);

        // 3c. Her own card back, she is Mira again, with the part the player gives her now.
        fs.writeFileSync(fileOf(server, 'mira.png'), original);
        const { castSelection } = (await readBuild(server, id)).setup;
        const back = await invite(server, id, await pick(server, castSelection.id, 'roles', ['mira.png'], 'starter'));
        assert.deepEqual(back.castMissing, []);
        assert.deepEqual(back.build.setup.castSelection.people.map(({ id: guest, name, role }) => [guest, name, role]), [[miraId, 'Mira', 'starter']]);
        assert.deepEqual(await game(server, id), { people: [[miraId, 'mira.png', 'Mira', 'starter']], carried: [['Mira', 'Lantern']] });
    });

    for (const [name, card, decision] of [['imported again unchanged', MIRA, 'allow'], ['renamed and back, with new words', { ...MIRA, personality: 'Steady, and tired.' }, 'keep']]) {
        it(`knows a character whose card is now in another file: ${name}`, async (t) => {
            const { server, id } = await written(t);
            await allow(server, id);
            const { castSelection } = (await readBuild(server, id)).setup;
            const words = JSON.stringify((await readBuild(server, id)).parts.scenes);

            // Renaming a character gives the card a new file as well as a new name.
            fs.unlinkSync(fileOf(server, 'mira.png'));
            put(server, 'Mirabel.png', { ...card, name: 'Mirabel' });
            await pick(server, castSelection.id, 'remove', ['mira.png']);
            const wrongName = await invite(server, id, await pick(server, castSelection.id, 'add', ['Mirabel.png']));
            assert.deepEqual(wrongName.castMissing, [{ id: miraId, name: 'Mira', role: 'starter' }], 'nothing says that Mirabel is Mira');
            await invite(server, id, await pick(server, castSelection.id, 'remove', ['Mirabel.png']));
            fs.unlinkSync(fileOf(server, 'Mirabel.png'));

            const png = put(server, 'Mira1.png', card);
            const back = await invite(server, id, await pick(server, castSelection.id, 'add', ['Mira1.png']));
            assert.deepEqual([back.castMissing, 'castMissingNote' in back], [[], false]);
            assert.deepEqual(back.build.setup.castSelection.people.map(person => [person.id, person.key, person.name, person.role]), [[miraId, 'Mira1.png', 'Mira', 'starter']]);
            assert.deepEqual(checksOf(back.build), [['Mira1.png', decision]], 'her check follows her, and is asked again only for other words');
            assert.deepEqual(back.build.parts.keepsakes.value.map(item => [item.owner, item.name]), [['Mira1.png', 'Lantern']]);
            assert.equal(JSON.stringify(back.build.parts.scenes), words, 'the story itself is not touched');

            // A stranger put in her old file is somebody of their own.
            put(server, 'mira.png', EVE);
            const beside = await invite(server, id, await pick(server, castSelection.id, 'add', ['mira.png']));
            assert.deepEqual(beside.castMissing, []);
            const { people } = beside.build.setup.castSelection;
            assert.deepEqual(people.map(person => [person.key, person.name]).sort(), [['Mira1.png', 'Mira'], ['mira.png', 'Eve']]);
            assert.equal(new Set(people.map(person => person.id)).size, 2);
            await invite(server, id, await pick(server, castSelection.id, 'remove', ['mira.png']));

            assert.deepEqual(await game(server, id), { people: [[miraId, 'Mira1.png', 'Mira', 'starter']], carried: [['Mira', 'Lantern']] });
            assert.equal(Buffer.compare(fs.readFileSync(fileOf(server, 'Mira1.png')), png), 0);
        });
    }

    it('never guesses between two cards that could be the same person', async (t) => {
        const { server, id } = await written(t);
        const { castSelection } = (await readBuild(server, id)).setup;

        // A namesake invited beside her is somebody new, whatever becomes of the invitation.
        put(server, 'other-mira.png', { ...MIRA, description: 'This Mira sells fish and a broken Lantern.' });
        const beside = await invite(server, id, await pick(server, castSelection.id, 'add', ['other-mira.png']));
        assert.deepEqual([beside.castMissing, beside.build.setup.castSelection.people.map(person => person.id).includes(miraId)], [[], true]);
        const alone = await invite(server, id, await pick(server, castSelection.id, 'remove', ['mira.png']));
        assert.equal(alone.build.setup.castSelection.people.find(person => person.key === 'other-mira.png').id === miraId, false, 'she does not step into the other one\'s place');
        await invite(server, id, await pick(server, castSelection.id, 'remove', ['other-mira.png']));
        await invite(server, id, await pick(server, castSelection.id, 'add', ['mira.png'], 'starter'));
        await invite(server, id, await pick(server, castSelection.id, 'roles', ['mira.png'], 'starter'));

        // Her card gone, two new ones carry her name.
        fs.unlinkSync(fileOf(server, 'mira.png'));
        fs.unlinkSync(fileOf(server, 'other-mira.png'));
        await pick(server, castSelection.id, 'remove', ['mira.png']);
        put(server, 'Mira.png', { ...MIRA, personality: 'Steady, and tired.' });
        put(server, 'Mira1.png', { ...MIRA, description: 'This Mira sells fish and a broken Lantern.' });
        const unclear = await invite(server, id, await pick(server, castSelection.id, 'add', ['Mira.png', 'Mira1.png']));
        assert.deepEqual(unclear.castMissing, [{ id: miraId, name: 'Mira', role: 'starter', reason: 'several' }]);
        assert.match(unclear.castMissingNote, /^More than one invited card could be Mira, .*keep only the right one under Bring along/);
        assert.equal((await save(server, id, { title: 'Two Miras' })).castMissing.length, 1, 'saving again decides nothing');
        refusal(await play(server, id), /More than one invited card could be Mira/);

        // The player keeps one, and that one is her.
        const chosen = await invite(server, id, await pick(server, castSelection.id, 'remove', ['Mira1.png']));
        assert.deepEqual(chosen.castMissing, []);
        assert.deepEqual(await game(server, id), { people: [[miraId, 'Mira.png', 'Mira', 'starter']], carried: [['Mira', 'Lantern']] });
    });

    it('takes a deliberate change of part or guest list as it is made', async (t) => {
        const { server, id } = await written(t);
        const { castSelection } = (await readBuild(server, id)).setup;
        const demoted = await invite(server, id, await pick(server, castSelection.id, 'roles', ['mira.png'], 'guest'));
        assert.deepEqual(demoted.build.setup.castSelection.people.map(person => person.role), ['guest'], 'nobody is put back as a main character against the player\'s word');

        // Somebody the story needs cannot be left out at Setup, and an unneeded guest can.
        put(server, 'jade.png', JADE);
        await invite(server, id, await pick(server, castSelection.id, 'add', ['jade.png']));
        const { draft } = ok(await play(server, id), 201);
        refusal(await begin(server, draft, { castSelection: undefined }), /^Mira is part of this story but is not in this setup/);
        const without = await pick(server, draft.build.cast.id, 'remove', ['mira.png']);
        refusal(await begin(server, draft, { castSelection: refOf(without) }), /^Mira is part of this story/);
        const onlyMira = await picked(server, ['mira.png']);
        const { campaignId } = ok(await begin(server, draft, { castSelection: refOf(onlyMira) }), 201);
        const { members } = JSON.parse(fs.readFileSync(path.join(campaignDir(server.root, campaignId), 'cast.json'), 'utf8'));
        assert.deepEqual(members.map(member => [member.id, member.name, member.role]), [[miraId, 'Mira', 'guest']]);
        await testing.idle();
    });

    it('says who is missing in a copy, and keeps the copy\'s guest list its own', async (t) => {
        const { server, id, selection } = await written(t);
        const copy = ok(await call(server, 'POST', `/builds/${id}/copy`, {}), 201);
        assert.deepEqual(copy.castMissing, []);
        assert.notEqual(copy.build.setup.castSelection.id, selection.id);
        assert.deepEqual(copy.build.setup.castSelection.people.map(person => [person.id, person.name, person.role]), [[miraId, 'Mira', 'starter']]);
        deleteCastSelection(server.root, selection.id);
        const missing = [{ id: miraId, name: 'Mira', role: 'starter' }];
        assert.deepEqual((await open(server, id)).castMissing, missing);
        assert.deepEqual((await open(server, copy.build.id)).castMissing, []);
        assert.deepEqual(ok(await call(server, 'POST', `/builds/${id}/copy`, {}), 201).castMissing, missing);
        const file = ok(await call(server, 'GET', `/builds/${copy.build.id}/export`));
        const { cardHash } = copy.build.setup.castSelection.people[0];
        assert.deepEqual([file.setup.castSelection, file.setup.people], [undefined, undefined]);
        assert.equal(JSON.stringify(file.setup).includes(cardHash), false, 'what the server remembers of a card stays out of a file\'s setup');
        assert.deepEqual((await game(server, copy.build.id)).carried, [['Mira', 'Lantern']]);
    });

    it('leaves a campaign with a missing card or guest list as it was', async (t) => {
        const server = await startServer(t);
        const parts = Object.fromEntries(Object.entries(completeBuild().parts).filter(([, record]) => record.status !== 'empty').map(([part, record]) => [part, { value: record.value, status: 'drafted' }]));
        const { id } = await makeBuild(server, { withCard: true, parts });
        fs.unlinkSync(fileOf(server, 'mira.png'));
        const saved = await save(server, id, { title: 'Thorn court, again' });
        assert.deepEqual(Object.keys(saved.build.setup.castSelection).sort(), ['id', 'manifestHash', 'revision'], 'a campaign writes nobody down');
        assert.equal('castMissing' in saved, false);
        const { draft } = ok(await play(server, id), 201);
        assert.equal(draft.build.cast.count, 1, 'the list is copied as it is');
        ok(await call(server, 'DELETE', `/cast-selections/${draft.build.cast.id}`));
        const gone = await begin(server, draft, { gm: 'beau', gmInStory: false });
        assert.deepEqual([gone.status, gone.data.error], [404, 'unknown_cast_selection']);
        const again = ok(await play(server, id), 201).draft;
        const { campaignId } = ok(await begin(server, again, { gmInStory: false }), 201);
        assert.equal(readCampaignMeta(campaignDir(server.root, campaignId)).frozen.cast, undefined, 'somebody without a card is left out, as before');
        await testing.idle();
    });

    /** How many times card files are read whole while this runs. Only the count is kept, never a picture. */
    async function cardReads(work) {
        const real = fs.readFileSync;
        let count = 0;
        fs.readFileSync = function (file, ...rest) {
            if (typeof file === 'string' && file.endsWith('.png')) count++;
            return real.call(this, file, ...rest);
        };
        try {
            await work();
        } finally {
            fs.readFileSync = real;
        }
        return count;
    }
    const settledDisk = () => new Promise(resolve => setTimeout(resolve, 40));

    it('reads a card again only when its file changed, and notices every change at once', async (t) => {
        const { server, id } = await written(t, { 'mira.png': MIRA, 'jade.png': JADE });
        const file = fileOf(server, 'mira.png');
        const reasons = async () => (await open(server, id)).castMissing.map(person => [person.name, person.reason]);
        await settledDisk();
        await open(server, id);
        assert.equal(await cardReads(() => open(server, id)), 0, 'a second open reads no card');
        await save(server, id, { title: 'Once' });
        assert.equal(await cardReads(() => save(server, id, { title: 'Twice' })), 0, 'nor does a second save');

        // The same size, with its modified time put back.
        const original = fs.readFileSync(file);
        const mtime = new Date(1_700_000_000_000);
        fs.utimesSync(file, mtime, mtime);
        await settledDisk();
        await open(server, id);
        assert.equal(await cardReads(reasons), 0);
        const other = makeCharacterPng({ ...MIRA, name: 'Evie' });
        assert.equal(other.length, original.length);
        fs.writeFileSync(file, other);
        fs.utimesSync(file, mtime, mtime);
        assert.equal(fs.statSync(file).mtimeMs, mtime.getTime());
        assert.deepEqual(await reasons(), [['Mira', 'replaced']]);

        fs.unlinkSync(file);
        assert.deepEqual(await reasons(), [['Mira', 'card']]);
        assert.deepEqual(await reasons(), [['Mira', 'card']]);
        fs.writeFileSync(file, 'not a picture');
        await settledDisk();
        assert.deepEqual(await reasons(), [['Mira', 'unreadable']]);
        assert.equal(await cardReads(reasons), 1, 'a read that failed is tried again');
        fs.writeFileSync(file, original);
        assert.deepEqual(await reasons(), []);
        await settledDisk();
        await open(server, id);
        assert.equal(await cardReads(reasons), 0);
    });

    it('never shares what it read between two accounts with the same file name', async (t) => {
        const one = await written(t);
        await settledDisk();
        await open(one.server, one.id);
        const { build } = requireBuild(one.server.root, one.id);
        const characters = fs.mkdtempSync(path.join(one.server.directories.characters, '..', 'other-'));
        fs.writeFileSync(path.join(characters, 'mira.png'), makeCharacterPng(EVE));
        await settledDisk();
        const reasonsIn = async directories => (await verifyInvitedCast(one.server.root, build, directories)).problems.map(person => person.reason);
        for (let turn = 0; turn < 2; turn++) {
            assert.deepEqual(await reasonsIn({ ...one.server.directories, characters }), ['replaced']);
            assert.deepEqual(await reasonsIn(one.server.directories), []);
        }
    });

    it('reads only the new card for itself when the guest list changes, beside the one look the character checks take', async (t) => {
        const { server, id } = await written(t);
        const { castSelection } = (await readBuild(server, id)).setup;
        put(server, 'jade.png', JADE);
        await settledDisk();
        const more = await pick(server, castSelection.id, 'add', ['jade.png']);
        assert.equal(await cardReads(() => invite(server, id, more)), 3, 'both for the checks, and Jade once to know her');
    });

    const change = async (server, id, op, ...keys) => invite(server, id, await pick(server, (await readBuild(server, id)).setup.castSelection.id, op, keys, 'starter'));
    const swapFiles = server => {
        const [mira, jade] = ['mira.png', 'jade.png'].map(key => fs.readFileSync(fileOf(server, key)));
        fs.writeFileSync(fileOf(server, 'mira.png'), jade);
        fs.writeFileSync(fileOf(server, 'jade.png'), mira);
    };
    const TWO = { 'mira.png': MIRA, 'jade.png': JADE };
    const CARRIED = [['Jade', 'Compass'], ['Mira', 'Lantern']];
    const AT_HOME = { people: [[jadeId, 'jade.png', 'Jade', 'starter'], [miraId, 'mira.png', 'Mira', 'starter']].sort(), carried: CARRIED };
    const SWAPPED = { people: [[jadeId, 'mira.png', 'Jade', 'starter'], [miraId, 'jade.png', 'Mira', 'starter']].sort(), carried: CARRIED };
    /** Mira's words are allowed and Jade's are not, so a decision that changed hands would show. */
    const allowMira = async (server, id) => {
        const { interview } = await readBuild(server, id);
        return save(server, id, { interview: { ...interview, characterChecks: interview.characterChecks.map(check => (check.subject.key === 'mira.png' ? { ...check, decision: 'allow' } : check)) } });
    };

    const WAYS = {
        'taking both out, then inviting both': async (server, id) => {
            await change(server, id, 'remove', 'mira.png', 'jade.png');
            await change(server, id, 'add', 'mira.png', 'jade.png');
        },
        'both in one save': async (server, id) => {
            const selection = (await readBuild(server, id)).setup.castSelection.id;
            await pick(server, selection, 'remove', ['mira.png', 'jade.png'], 'starter');
            await change(server, id, 'add', 'jade.png', 'mira.png');
        },
        'a fresh invitation list': async (server, id) => invite(server, id, await picked(server, ['mira.png', 'jade.png'])),
        'one after the other': async (server, id) => {
            await change(server, id, 'remove', 'mira.png', 'jade.png');
            await change(server, id, 'add', 'jade.png');
            refusal(await play(server, id), /^Jade can no longer be found/);
            await change(server, id, 'add', 'mira.png');
        },
    };
    for (const [way, act] of Object.entries(WAYS)) {
        it(`gives two people whose card files were swapped their own card back: ${way}`, async (t) => {
            const { server, id } = await written(t, TWO);
            await allowMira(server, id);
            const before = checksOf(await readBuild(server, id));
            const miras = before.filter(([, decision]) => decision === 'allow').length;
            assert.equal(miras, 1);
            swapFiles(server);
            refusal(await play(server, id), /now hold different characters.*Mira \(mira\.png\), Jade \(jade\.png\)|now hold different characters.*Jade \(jade\.png\), Mira \(mira\.png\)/);
            await act(server, id);
            const { build, castMissing } = await open(server, id);
            assert.deepEqual(castMissing, []);
            assert.deepEqual(checksOf(build).filter(([, decision]) => decision === 'allow'), [['jade.png', 'allow']], 'Mira stays allowed, on the file that holds her now, and Jade does not');
            assert.deepEqual(await game(server, id), SWAPPED);
        });
    }

    it('keeps two people as they were when their swapped files are put back', async (t) => {
        const { server, id } = await written(t, TWO);
        await allowMira(server, id);
        const before = checksOf(await readBuild(server, id));
        swapFiles(server);
        refusal(await play(server, id), /put the original cards back/);
        swapFiles(server);
        assert.deepEqual(checksOf((await open(server, id)).build), before);
        assert.deepEqual(await game(server, id), AT_HOME);

        // Also when they had been taken out and invited again in between.
        swapFiles(server);
        await WAYS['taking both out, then inviting both'](server, id);
        swapFiles(server);
        refusal(await play(server, id), /now hold different characters/);
        await WAYS['taking both out, then inviting both'](server, id);
        assert.deepEqual(checksOf((await open(server, id)).build).sort(), [...before].sort());
        assert.deepEqual(await game(server, id), AT_HOME);
    });

    it('asks again about a swapped card whose words changed, and guesses nothing when two could be her', async (t) => {
        const { server, id } = await written(t, TWO);
        await allow(server, id);
        put(server, 'mira.png', JADE);
        put(server, 'jade.png', { ...MIRA, description: 'Mira keeps the harbour Lantern lit. She is engaged to Rowan.' });
        put(server, 'mira2.png', { ...MIRA, description: 'Mira sells Lantern oil. She is divorced.' });
        await change(server, id, 'remove', 'mira.png', 'jade.png');
        await change(server, id, 'add', 'mira.png', 'jade.png', 'mira2.png');
        refusal(await play(server, id), /^More than one invited card could be Mira/);
        await change(server, id, 'remove', 'mira2.png');
        const { build } = await open(server, id);
        assert.equal(checksOf(build).some(([key, decision]) => key === 'jade.png' && decision === 'allow'), false, 'her words changed, so her old answer does not count');
        assert.deepEqual(await game(server, id), SWAPPED);
    });

    it('looks for the invited people again when a version is restored', async (t) => {
        const { server, id } = await written(t);
        await allow(server, id);
        const { version } = ok(await call(server, 'POST', `/builds/${id}/versions`, { name: 'Before' }), 201);
        const restore = async () => ok(await call(server, 'POST', `/builds/${id}/versions/${version.n}/restore`, { revision: (await readBuild(server, id)).revision }));
        fs.renameSync(fileOf(server, 'mira.png'), fileOf(server, 'mira2.png'));
        await change(server, id, 'remove', 'mira.png');
        // Not invited again yet: a plain reason with what to do, straight after the restore.
        const lost = await restore();
        assert.deepEqual(lost.castMissing.map(person => person.name), ['Mira']);
        refusal(await play(server, id), /^Mira can no longer be found .* invite Mira again on the Brief tab/);

        await change(server, id, 'add', 'mira2.png');
        const { build, castMissing } = await restore();
        assert.deepEqual([castMissing, checksOf(build)], [[], [['mira2.png', 'allow']]]);
        assert.deepEqual(await game(server, id), { people: [[miraId, 'mira2.png', 'Mira', 'starter']], carried: [['Mira', 'Lantern']] });
    });

    for (const order of [['add', 'remove'], ['remove', 'add']]) {
        for (const stranger of [false, true]) {
            it(`knows a renamed and edited card in either order: ${order.join(' first, then ')}${stranger ? ', with a stranger in the old file' : ''}`, async (t) => {
                const { server, id } = await written(t);
                await allow(server, id);
                fs.rmSync(fileOf(server, 'mira.png'));
                put(server, 'mira2.png', { ...MIRA, description: 'Mira keeps the harbour Lantern lit. She is engaged to Rowan.' });
                if (stranger) put(server, 'mira.png', EVE);
                for (const op of order) await change(server, id, op, op === 'add' ? 'mira2.png' : 'mira.png');
                const { build, castMissing } = await open(server, id);
                assert.deepEqual([castMissing, checksOf(build)], [[], [['mira2.png', 'keep']]], 'the new words are asked about');
                assert.deepEqual(await game(server, id), { people: [[miraId, 'mira2.png', 'Mira', 'starter']], carried: [['Mira', 'Lantern']] });
            });
        }
    }

    it('says who the story still needs when somebody it is about was taken out', async (t) => {
        const { server, id } = await written(t, TWO);
        const { id: selection } = (await readBuild(server, id)).setup.castSelection;
        const removed = await pick(server, selection, 'remove', ['mira.png'], 'starter');
        const words = /^Mira is part of this story but is no longer invited, so this kamige cannot be played until you invite Mira again on the Brief tab, under Bring along\.$/m;
        refusal(await play(server, id), words);
        await invite(server, id, removed);
        refusal(await play(server, id), words);

        await updateBuild(server.root, id, {}, build => ({ ...build, sealed: true }));
        const sealed = refusal(await play(server, id), /^An invited character is part of this story but is no longer invited/);
        assert.doesNotMatch(sealed, /Mira|mira\.png|Jade/);
        await updateBuild(server.root, id, {}, build => ({ ...build, sealed: false }));

        await change(server, id, 'add', 'mira.png');
        assert.deepEqual(await game(server, id), AT_HOME);
    });

    it('says whose card cannot be read when the story begins, and what to do', async (t) => {
        const { server, id } = await written(t);
        const png = fs.readFileSync(fileOf(server, 'mira.png'));
        const { draft } = ok(await play(server, id), 201);
        fs.writeFileSync(fileOf(server, 'mira.png'), 'not a picture');
        refusal(await begin(server, draft), /^Mira's card \(mira\.png\) cannot be read, so this kamige cannot begin until you put a working copy back\.\nThen press Begin again\.$/);
        fs.writeFileSync(fileOf(server, 'mira.png'), png);
        ok(await begin(server, draft), 201);
        await testing.idle();
    });

    it('tells two faults in a sealed kamige apart without naming anybody', async (t) => {
        const { server, id } = await written(t, TWO);
        await updateBuild(server.root, id, {}, build => ({ ...build, sealed: true }));
        fs.rmSync(fileOf(server, 'mira.png'));
        put(server, 'jade.png', EVE);
        const message = refusal(await play(server, id), /^More than one invited character needs putting right, and each point here is about a different one\.\n/);
        assert.match(message, /^An invited character's card is no longer in your library, .*put it back/m);
        assert.match(message, /^An invited character's card now holds a different character, .*put the original card back/m);
        assert.doesNotMatch(message, /Mira|Jade|Eve|\.png|c-[0-9a-f]{20}/);
    });

    it('has room for everybody invited, beside a bonded Game Master too', async (t) => {
        const { server, id } = await written(t, TWO);
        put(server, 'eve.png', EVE);
        const selection = (await readBuild(server, id)).setup.castSelection.id;
        await invite(server, id, await pick(server, selection, 'add', ['eve.png']));
        for (const sealed of [false, true]) {
            await updateBuild(server.root, id, {}, build => ({ ...build, sealed }));
            ok(await play(server, id), 201);
        }
        const { build } = requireBuild(server.root, id);
        build.brief.kamige.bonded.push(GM_AVATAR_ID);
        const people = [{ id: miraId, name: 'Mira', role: 'starter' }, { id: jadeId, name: 'Jade', role: 'starter' }, ...Array.from({ length: 10 }, (_, n) => ({ id: castGuestIdForAvatar(`guest-${n}.png`), name: `Guest ${n}`, role: 'guest' }))];
        const { errors } = compileBuild(build, { gm: { id: 'beau', name: 'Beau' }, invited: people });
        assert.deepEqual(errors.filter(error => error.code === 'cast:count'), []);
    });

    /** Somebody else who happens to be called Mira. */
    const OTHER = { name: 'Mira', description: 'Mira sells kites on the pier. She is widowed.', personality: 'Loud.' };
    const MOVED = { people: [[miraId, 'mira2.png', 'Mira', 'starter']], carried: [['Mira', 'Lantern']] };
    /** Her own card is under another file name now, and the other Mira is in the old one. */
    const namesake = server => {
        fs.renameSync(fileOf(server, 'mira.png'), fileOf(server, 'mira2.png'));
        put(server, 'mira.png', OTHER);
    };
    const several = /^More than one invited card could be Mira, .*keep only the right one under Bring along\./;
    const settledAs = async (server, id, checks, end) => {
        const { build, castMissing } = await open(server, id);
        assert.deepEqual([castMissing, checksOf(build)], [[], checks]);
        assert.deepEqual(await game(server, id), end);
    };

    for (const order of [['add', 'remove'], ['remove', 'add']]) {
        for (const between of [false, true]) {
            it(`knows Mira from another Mira in her old file: ${order.join(' first, then ')}${between ? ', with a save between every step' : ''}`, async (t) => {
                const { server, id } = await written(t);
                await allow(server, id);
                namesake(server);
                const pause = async n => { if (between) await save(server, id, { title: `Supper ${n}` }); };
                await pause(1);
                for (const [n, op] of order.entries()) {
                    await change(server, id, op, op === 'add' ? 'mira2.png' : 'mira.png');
                    await pause(n + 2);
                    if (n === 0 && op === 'add') refusal(await play(server, id), several);
                }
                await settledAs(server, id, [['mira2.png', 'allow']], MOVED);
            });
        }
    }

    it('knows Mira from another Mira with a fresh invitation list, in a copy and after a restore', async (t) => {
        const { server, id } = await written(t);
        await allow(server, id);
        const { version } = ok(await call(server, 'POST', `/builds/${id}/versions`, { name: 'Before' }), 201);
        namesake(server);
        const copy = ok(await call(server, 'POST', `/builds/${id}/copy`, {}), 201).build.id;
        await change(server, copy, 'add', 'mira2.png');
        refusal(await play(server, copy), several);
        await change(server, copy, 'remove', 'mira.png');
        await settledAs(server, copy, [['mira2.png', 'allow']], MOVED);

        await save(server, id, { title: 'Supper again' });
        await invite(server, id, await picked(server, ['mira2.png']));
        await settledAs(server, id, [['mira2.png', 'allow']], MOVED);
        ok(await call(server, 'POST', `/builds/${id}/versions/${version.n}/restore`, { revision: (await readBuild(server, id)).revision }));
        await settledAs(server, id, [['mira2.png', 'allow']], MOVED);
    });

    it('sorts out two Miras in a sealed kamige without naming anybody', async (t) => {
        const { server, id } = await written(t);
        await allow(server, id);
        await updateBuild(server.root, id, {}, build => ({ ...build, sealed: true }));
        namesake(server);
        await change(server, id, 'add', 'mira2.png');
        const answer = await open(server, id);
        const message = refusal(await play(server, id), /^More than one invited card could be an invited character, /);
        for (const shown of [message, answer.castMissingNote, JSON.stringify(answer.castMissing)]) assert.doesNotMatch(shown, /Mira|mira2?\.png|c-[0-9a-f]{20}/);
        await change(server, id, 'remove', 'mira.png');
        assert.deepEqual((await open(server, id)).castMissing, []);
        await updateBuild(server.root, id, {}, build => ({ ...build, sealed: false }));
        await settledAs(server, id, [['mira2.png', 'allow']], MOVED);
    });

    for (const [kept, out, decision] of [['mira.png', 'old.png', 'keep'], ['old.png', 'mira.png', 'allow']]) {
        it(`asks which is right when an edited card stands beside its old copy, and ${kept} leads to Play`, async (t) => {
            const { server, id } = await written(t);
            await allow(server, id);
            fs.copyFileSync(fileOf(server, 'mira.png'), fileOf(server, 'old.png'));
            put(server, 'mira.png', { ...MIRA, description: 'Mira keeps the harbour Lantern lit. She is engaged to Rowan.' });
            await save(server, id, { title: 'Edited' });
            await change(server, id, 'add', 'old.png');
            refusal(await play(server, id), several);
            await change(server, id, 'remove', out);
            await settledAs(server, id, [[kept, decision]], { people: [[miraId, kept, 'Mira', 'starter']], carried: [['Mira', 'Lantern']] });
        });
    }

    const TWINS = { 'mira.png': MIRA, 'jade.png': { ...JADE, name: 'Mira' } };
    const twins = (mira, jade) => ({
        people: [[miraId, mira, 'Mira', 'starter'], [jadeId, jade, 'Mira', 'starter']].sort(),
        carried: [['Mira', 'Compass'], ['Mira', 'Lantern']],
    });
    const differ = /^The cards of these invited characters now hold different characters, .*Mira \((mira|jade)\.png\), Mira \((mira|jade)\.png\)\./;

    it('says so when two people of one name have each other\'s files, and loses nothing when they are put back', async (t) => {
        const { server, id } = await written(t, TWINS);
        await allowMira(server, id);
        const before = checksOf(await readBuild(server, id));
        swapFiles(server);
        assert.equal((await open(server, id)).castMissing.length, 2);
        refusal(await play(server, id), differ);
        await save(server, id, { title: 'Twins' });
        refusal(await play(server, id), differ);
        assert.deepEqual(checksOf(await readBuild(server, id)), before, 'no answer changes hands');
        swapFiles(server);
        await settledAs(server, id, before, twins('mira.png', 'jade.png'));
    });

    for (const [way, act] of Object.entries(WAYS).filter(([way]) => way !== 'one after the other')) {
        it(`gives two people of one name their own card back: ${way}`, async (t) => {
            const { server, id } = await written(t, TWINS);
            await allowMira(server, id);
            swapFiles(server);
            await save(server, id, { title: 'Twins' });
            refusal(await play(server, id), differ);
            await act(server, id);
            const { build, castMissing } = await open(server, id);
            assert.deepEqual([castMissing, checksOf(build).filter(([, decision]) => decision === 'allow')], [[], [['jade.png', 'allow']]]);
            assert.deepEqual(await game(server, id), twins('jade.png', 'mira.png'));
        });
    }

    it('does not begin with two people of one name in each other\'s place', async (t) => {
        const { server, id } = await written(t, TWINS);
        const { draft } = ok(await play(server, id), 201);
        swapFiles(server);
        refusal(await begin(server, draft), /^The cards of these invited characters now hold different characters, so this kamige cannot begin/);
        swapFiles(server);
        ok(await begin(server, draft), 201);
        await testing.idle();
    });

    /** Takes everybody out as the picker does: once nobody is left in it, it names no selection at all. */
    const takeAllOut = async (server, id, keys) => {
        const { setup } = await readBuild(server, id);
        await pick(server, setup.castSelection.id, 'remove', keys);
        await save(server, id, { setup: { ...setup, castSelection: null } });
        return setup.castSelection.id;
    };

    it('remembers the only invited character once nobody is left in the picker', async (t) => {
        const { server, id } = await written(t);
        fs.renameSync(fileOf(server, 'mira.png'), fileOf(server, 'mira2.png'));
        const selection = await takeAllOut(server, id, ['mira.png']);
        await save(server, id, { title: 'Supper for nobody' });
        await invite(server, id, await pick(server, selection, 'add', ['mira2.png']));
        assert.deepEqual((await open(server, id)).castMissing, []);
        assert.deepEqual(await game(server, id), MOVED);
    });

    it('gives two swapped characters their own card back once nobody was left in the picker', async (t) => {
        const { server, id } = await written(t, { 'mira.png': MIRA, 'jade.png': JADE });
        swapFiles(server);
        const selection = await takeAllOut(server, id, ['mira.png', 'jade.png']);
        for (const key of ['mira.png', 'jade.png']) await invite(server, id, await pick(server, selection, 'add', [key]));
        assert.deepEqual((await open(server, id)).castMissing, []);
        assert.deepEqual(await game(server, id), {
            people: [[jadeId, 'mira.png', 'Jade', 'starter'], [miraId, 'jade.png', 'Mira', 'starter']].sort(),
            carried: [['Jade', 'Compass'], ['Mira', 'Lantern']],
        });
    });

    /** Her card is under another file name and edited as well, so nothing but her name says who she is. */
    const EDITED = { ...MIRA, description: 'Mira keeps the harbour Lantern lit. She is engaged to Rowan.' };
    const movedAndEdited = server => {
        namesake(server);
        put(server, 'mira2.png', EDITED);
    };
    const saveVersion = async (server, id) => ok(await call(server, 'POST', `/builds/${id}/versions`, { name: 'Before' }), 201).version.n;
    const restoreVersion = async (server, id, n) => ok(await call(server, 'POST', `/builds/${id}/versions/${n}/restore`, { revision: (await readBuild(server, id)).revision }));

    for (const order of [['remove', 'add'], ['add', 'remove']]) {
        it(`takes the one Mira the player invited, moved and edited, over another Mira in her old file: ${order.join(' first, then ')}`, async (t) => {
            const { server, id } = await written(t);
            await allow(server, id);
            movedAndEdited(server);
            for (const [n, op] of order.entries()) {
                await change(server, id, op, op === 'add' ? 'mira2.png' : 'mira.png');
                if (n === 0 && op === 'add') refusal(await play(server, id), several);
            }
            await settledAs(server, id, [['mira2.png', 'keep']], MOVED);
        });
    }

    it('takes the one Mira the player invited with a fresh list, and after a restore', async (t) => {
        const { server, id } = await written(t);
        await allow(server, id);
        const before = await saveVersion(server, id);
        namesake(server);
        await change(server, id, 'remove', 'mira.png');
        await change(server, id, 'add', 'mira2.png');
        put(server, 'mira2.png', EDITED);
        await save(server, id, { title: 'Edited' });
        await restoreVersion(server, id, before);
        await settledAs(server, id, [['mira2.png', 'keep']], MOVED);
        await invite(server, id, await picked(server, ['mira2.png']));
        await settledAs(server, id, [['mira2.png', 'keep']], { ...MOVED, people: [[miraId, 'mira2.png', 'Mira', 'starter']] });
        await restoreVersion(server, id, before);
        await settledAs(server, id, [['mira2.png', 'keep']], MOVED);
    });

    it('takes the one Mira the player invited when her old card cannot be read', async (t) => {
        const { server, id } = await written(t);
        fs.renameSync(fileOf(server, 'mira.png'), fileOf(server, 'mira2.png'));
        fs.writeFileSync(fileOf(server, 'mira.png'), 'not a picture');
        await change(server, id, 'remove', 'mira.png');
        put(server, 'mira2.png', EDITED);
        await change(server, id, 'add', 'mira2.png');
        await settledAs(server, id, [['mira2.png', 'keep']], MOVED);
    });

    it('never chooses between two Miras invited after she was taken out', async (t) => {
        const { server, id } = await written(t);
        movedAndEdited(server);
        put(server, 'mira3.png', { ...OTHER, personality: 'Quiet.' });
        await change(server, id, 'remove', 'mira.png');
        await change(server, id, 'add', 'mira2.png', 'mira3.png');
        refusal(await play(server, id), several);
        await change(server, id, 'remove', 'mira3.png');
        await settledAs(server, id, [['mira2.png', 'keep']], MOVED);
    });

    it('says which Mira to invite while her own card is still in its place', async (t) => {
        const { server, id } = await written(t);
        await allow(server, id);
        put(server, 'other-mira.png', OTHER);
        await change(server, id, 'remove', 'mira.png');
        await change(server, id, 'add', 'other-mira.png');
        refusal(await play(server, id), /^Mira is part of this story but is no longer invited, .* until you invite Mira \(mira\.png\) again on the Brief tab/);
        await change(server, id, 'add', 'mira.png');
        await change(server, id, 'remove', 'other-mira.png');
        await settledAs(server, id, [['mira.png', 'allow']], { people: [[miraId, 'mira.png', 'Mira', 'starter']], carried: [['Mira', 'Lantern']] });
    });

    it('gives an allowed card its permission back after a restore and a new invitation', async (t) => {
        const { server, id } = await written(t, TWO);
        await allow(server, id);
        const before = await saveVersion(server, id);
        await change(server, id, 'remove', 'jade.png');
        await restoreVersion(server, id, before);
        await change(server, id, 'add', 'jade.png');
        assert.deepEqual(checksOf(await readBuild(server, id)).sort(), [['jade.png', 'allow'], ['mira.png', 'allow']]);
        assert.deepEqual(await game(server, id), AT_HOME);

        // Only for that very card: other words are asked about.
        await change(server, id, 'remove', 'jade.png');
        put(server, 'jade.png', { ...JADE, description: 'Jade maps the sea caves with a silver Compass. She is divorced.' });
        await change(server, id, 'add', 'jade.png');
        assert.deepEqual(checksOf(await readBuild(server, id)).sort(), [['jade.png', 'keep'], ['mira.png', 'allow']]);
    });

    it('keeps the permission on one card while another cannot be read', async (t) => {
        const { server, id } = await written(t, TWO);
        await allow(server, id);
        const jade = fs.readFileSync(fileOf(server, 'jade.png'));
        fs.writeFileSync(fileOf(server, 'jade.png'), 'not a picture');
        await change(server, id, 'roles', 'mira.png');
        await pick(server, (await readBuild(server, id)).setup.castSelection.id, 'remove', ['mira.png']);
        await change(server, id, 'add', 'mira.png');
        fs.writeFileSync(fileOf(server, 'jade.png'), jade);
        await save(server, id, { title: 'Both again' });
        assert.deepEqual(checksOf(await readBuild(server, id)).sort(), [['jade.png', 'allow'], ['mira.png', 'allow']]);
        assert.deepEqual(await game(server, id), AT_HOME);
    });

    it('brings somebody who moved to another file back to their first one with all that is theirs', async (t) => {
        const { server, id } = await written(t);
        const own = fs.readFileSync(fileOf(server, 'mira.png'));
        fs.renameSync(fileOf(server, 'mira.png'), fileOf(server, 'mira2.png'));
        await change(server, id, 'remove', 'mira.png');
        await change(server, id, 'add', 'mira2.png');
        fs.rmSync(fileOf(server, 'mira2.png'));
        await change(server, id, 'remove', 'mira2.png');
        fs.writeFileSync(fileOf(server, 'mira.png'), own);
        await change(server, id, 'add', 'mira.png');
        assert.deepEqual((await open(server, id)).castMissing, []);
        assert.deepEqual(await game(server, id), { people: [[miraId, 'mira.png', 'Mira', 'starter']], carried: [['Mira', 'Lantern']] });
    });

    it('does not take another Mira in the first file for one who moved and still has her card', async (t) => {
        const { server, id } = await written(t);
        fs.renameSync(fileOf(server, 'mira.png'), fileOf(server, 'mira2.png'));
        await change(server, id, 'remove', 'mira.png');
        await change(server, id, 'add', 'mira2.png');
        await put(server, 'mira.png', OTHER);
        await change(server, id, 'remove', 'mira2.png');
        await change(server, id, 'add', 'mira.png');
        refusal(await play(server, id), /invite Mira \(mira2\.png\) again/);
        await change(server, id, 'add', 'mira2.png');
        await change(server, id, 'remove', 'mira.png');
        assert.deepEqual(await game(server, id), MOVED);
    });

    /**
     * One player at random: a few steps with the cards, the invitation and the saves, then Play, and whatever Play says
     * to do until a game begins. The walk knows which card is really whose; the player and the build do not.
     */
    async function walk(server, id, base, random) {
        const under = limit => Math.floor(random() * limit);
        const oneOf = list => list[under(list.length)];
        const cards = { mira: MIRA, jade: JADE, other: OTHER };
        const [ids, trace, versions] = [{ mira: miraId, jade: jadeId }, [], []];
        let made = 0;
        const files = new Map(base.map(who => [`${who}.png`, { who, v: 0, png: fs.readFileSync(fileOf(server, `${who}.png`)) }]));
        const first = new Map([...files.values()].map(card => [card.who, card]));
        const lay = (key, card) => {
            fs.writeFileSync(fileOf(server, key), card.png);
            files.set(key, card);
        };
        const again = who => ({ who, v: ++made, png: makeCharacterPng({ ...cards[who], personality: `Changed ${made} times.` }) });
        const lift = key => {
            fs.rmSync(fileOf(server, key));
            files.delete(key);
        };
        const selectionOf = async () => (await readBuild(server, id)).setup.castSelection;
        const invited = async () => {
            const selection = await selectionOf();
            return selection ? getCastSelection(server.root, selection.id).items.map(item => item.key) : [];
        };
        const change = async (op, keys) => {
            trace.push(`${op} ${keys}`);
            const { setup } = await readBuild(server, id);
            // An imported kamige has no invitation list yet.
            const chosen = setup.castSelection ? await pick(server, setup.castSelection.id, op, keys, 'starter') : await picked(server, keys);
            await save(server, id, { setup: { ...setup, castSelection: chosen.items.length ? refOf(chosen) : null } });
        };
        const called = (key, who) => files.get(key)?.png && cards[files.get(key).who].name === cards[who].name;
        const free = () => ['mira.png', 'mira2.png', 'mira3.png'].filter(key => !files.has(key));

        const steps = {
            save: () => save(server, id, { title: `Supper ${++made}` }),
            invite: async () => {
                const here = await invited();
                const out = [...files.keys()].filter(key => files.get(key).png && !here.includes(key));
                return out.length && change('add', [oneOf(out)]);
            },
            'take out': async () => {
                const here = await invited();
                return here.length && change('remove', [oneOf(here)]);
            },
            'take out and invite in one save': async () => {
                const here = (await invited()).filter(key => files.get(key)?.png);
                if (!here.length) return null;
                const key = oneOf(here);
                await pick(server, (await selectionOf()).id, 'remove', [key], 'starter');
                return change('add', [key]);
            },
            'fresh list': async () => {
                const keys = [...files.keys()].filter(key => files.get(key).png);
                return keys.length && invite(server, id, await picked(server, [oneOf(keys)]));
            },
            rename: () => {
                const [from, to] = [oneOf([...files.keys()]), oneOf(free())];
                if (!from || !to) return;
                const card = files.get(from);
                fs.renameSync(fileOf(server, from), fileOf(server, to));
                files.delete(from);
                files.set(to, card);
                trace.push(`  ${from} is ${to}`);
            },
            edit: () => {
                const key = oneOf([...files.keys()]);
                if (key) lay(key, again(files.get(key).who));
                trace.push(`  ${key}`);
            },
            namesake: () => {
                const key = free()[0];
                if (key) lay(key, again('other'));
                trace.push(`  ${key}`);
            },
            delete: () => {
                const key = oneOf([...files.keys()]);
                if (key) lift(key);
                trace.push(`  ${key}`);
            },
            spoil: () => {
                const key = oneOf([...files.keys()]);
                if (!key) return;
                fs.writeFileSync(fileOf(server, key), 'not a picture');
                files.set(key, { ...files.get(key), png: null });
                trace.push(`  ${key}`);
            },
            version: async () => versions.push({ saved: await saveVersion(server, id), then: [...held] }),
            restore: () => {
                if (!versions.length) return null;
                const { saved, then } = oneOf(versions);
                for (const [who, was] of then) held.set(who, was);
                return restoreVersion(server, id, saved);
            },
            'export and import': async () => {
                const file = ok(await call(server, 'GET', `/builds/${id}/export`));
                for (const who of base) {
                    const entry = file.cards.find(card => card.id === ids[who]);
                    assert.ok(entry, `${who} is in the file | ${show()}`);
                    const was = held.get(who);
                    const card = prints.get(entry.fingerprint) ?? was.card;
                    if (card.who !== who && !taken.has(who)) {
                        assert.ok(card.who === 'other' && files.get(was.key) === card, `${who} leaves as ${card.who}${card.v} | ${show()}`);
                        taken.set(who, 'saved over');
                    }
                    // The file knows one card of hers. When that is not the first one, the first one is no longer certain.
                    if (card.who !== who || card.v) changed.add(who);
                    held.set(who, { key: null, card });
                }
                id = ok(await call(server, 'POST', '/builds/import', file), 201).build.id;
                versions.length = 0;
                imported = true;
            },
        };
        let imported = false;
        const changed = new Set();
        /** The file and the card the build has noted for each person, and who has become somebody else of their name. */
        const held = new Map(base.map(who => [who, { key: `${who}.png`, card: first.get(who) }]));
        const taken = new Map();
        const show = () => `${trace.join('; ')} | library ${[...files].map(([key, card]) => `${key}=${card.who}${card.v}${card.png ? '' : '!'}`)}`;

        /** The step a refusal asks for, done as it says. Where it leaves a choice, either one is taken. */
        const obey = async message => {
            const whom = [...message.matchAll(/\b(Mira|Jade)\b(?:'s card)?(?: \(([^)]+\.png)\))?/g)].map(([, name, key]) => ({ who: name.toLowerCase(), key }));
            const here = await invited();
            assert.ok(whom.length, `nobody is named in: ${message} | ${show()}`);
            const [{ who }] = whom;
            const file = whom.find(item => item.who === who && item.key)?.key;
            const likely = () => [...files.keys()].filter(key => called(key, who));
            /** Somebody of that name out of the library, or her own card put back into it when nobody is. */
            const ask = async () => {
                const there = likely();
                const out = there.filter(key => !here.includes(key));
                if (!there.length) {
                    const key = [`${who}.png`, ...free()].find(name => !files.has(name) || !files.get(name).png);
                    trace.push(`  ${key} is put back`);
                    lay(key, first.get(who));
                    return key;
                }
                const ticked = there.filter(key => here.includes(key));
                if (ticked.length) await change('remove', [oneOf(ticked)]);
                return ticked.length ? /^remove (.*)/.exec(trace.at(-1))[1] : oneOf(out);
            };
            if (/^More than one invited card could be/.test(message)) {
                const same = here.filter(key => called(key, who));
                const kept = oneOf(same);
                return change('remove', same.filter(key => key !== kept));
            }
            if (/cannot be read/.test(message)) return lay(file, again(files.get(file).who));
            const lost = /no longer in your library/.test(message);
            if (lost || /different characters?,/.test(message)) {
                const key = file ?? /\(([^)]+\.png)\)/.exec(message)[1];
                if (random() < 0.5) {
                    const aside = free()[0];
                    if (files.has(key) && !aside) lift(key);
                    else if (files.has(key)) {
                        const card = files.get(key);
                        lift(key);
                        lay(aside, card);
                    }
                    trace.push(`  ${key} holds the original again`);
                    const people = (await selectionOf())?.people ?? [];
                    const then = people.find(person => person.key === key);
                    return lay(key, seen.get(then?.cardHash) ?? first.get(who));
                }
                await change('remove', [key]);
                const beside = likely();
                return beside.some(name => here.includes(name) && name !== key) ? null : change('add', [beside.length ? oneOf(beside) : await ask()]);
            }
            if (/ again on the Brief tab, under Bring along/.test(message)) {
                if (!file) return change('add', [await ask()]);
                if (here.includes(file)) await change('remove', [file]);
                return change('add', [file]);
            }
            throw new Error(`no step in: ${message}`);
        };

        /** Every card by its fingerprint, for putting the very card back that a file held. */
        const seen = { get: hash => (hash ? prints.get(hash) : null) };
        const prints = new Map();
        const note = async () => {
            for (const [key, card] of files) {
                if (!card.png || card.noted) continue;
                card.noted = true;
                prints.set((await readCard(server.directories, key)).cardHash, card);
            }
        };

        /**
         * Whose card each person has now. Another character of their name may only take their place in two ways: their
         * noted file held that card when the build was saved, which looks like an edit, or the noted card had left that
         * file and nobody else of their name was invited, which is the player's own choice.
         */
        const watch = async () => {
            await note();
            const people = (await selectionOf())?.people ?? [];
            for (const who of base) {
                const person = people.find(item => item.id === ids[who]);
                const card = prints.get(person?.cardHash);
                if (!card) continue;
                const was = held.get(who);
                held.set(who, { key: person.key, card });
                if (card.who === who) {
                    taken.delete(who);
                    continue;
                }
                assert.equal(card.who, 'other', `${who} has become ${card.who} | ${show()}`);
                if (taken.has(who)) continue;
                if (person.key !== was.key) {
                    assert.notEqual(files.get(was.key), was.card, `${who} was given away while her card is in ${was.key} | ${show()}`);
                    const hers = (await invited()).filter(key => files.get(key)?.png && files.get(key).who === who);
                    assert.deepEqual(hers, [], `${who} was given away while her own card is invited | ${show()}`);
                }
                taken.set(who, person.key === was.key ? 'saved over' : 'chosen');
            }
        };

        const count = 2 + under(6);
        for (let n = 0; n < count; n++) {
            const step = oneOf(Object.keys(steps));
            trace.push(step);
            await note();
            await steps[step]();
            await watch();
        }
        for (let asked = 0; ; asked++) {
            await note();
            const played = await play(server, id);
            if (played.status === 201) {
                const begun = await begin(server, played.data.draft);
                assert.equal(begun.status, 201, `${JSON.stringify(begun.data).slice(0, 300)} | ${show()}`);
                const { members } = JSON.parse(fs.readFileSync(path.join(campaignDir(server.root, begun.data.campaignId), 'cast.json'), 'utf8'));
                await testing.idle();
                const build = await readBuild(server, id);
                let kept = 0;
                // A permission stands only for the very card it was given on; one for an older card is asked again before it is used.
                const permits = [];
                for (const { subject, decision } of build.interview.characterChecks) {
                    if (decision === 'allow' && files.get(subject.key)?.png && (await readCard(server.directories, subject.key)).cardHash === subject.cardHash) permits.push(subject.key);
                }
                for (const who of base) {
                    const member = members.find(item => item.id === ids[who]);
                    assert.ok(member, `${who} is in the game | ${show()}`);
                    // Two files can hold the very same card; then either of them is hers.
                    const same = members.filter(item => files.get(item.key) === first.get(who) || (files.get(item.key).who === who && files.get(item.key).v === 0));
                    const exact = same.includes(member) ? member : same[0];
                    assert.ok(!exact || exact === member || changed.has(who), `${who} is ${member.key} while her own card is ${exact?.key} | ${show()}`);
                    assert.equal(build.parts.keepsakes.value.find(item => item.name === KEEPSAKES[`${who}.png`]).owner, member.key, `${who}'s keepsake | ${show()}`);
                    const allowed = permits.includes(member.key);
                    assert.ok(!allowed || exact === member, `${who} keeps a permission given for another card | ${show()}`);
                    // A file carries no permission, so after an import it is asked again.
                    if (exact && !allowed && !imported) kept++;
                    const card = files.get(member.key);
                    if (card.who === who) taken.delete(who);
                    else if (card.who === 'other' && member.key === held.get(who).key) taken.set(who, taken.get(who) ?? 'saved over');
                    assert.ok(card.who === who || (card.who === 'other' && taken.has(who)), `${who} is in the game as ${card.who}${card.v} | ${show()}`);
                }
                for (const key of permits) assert.equal(files.get(key).v, 0, `${key} has a permission of somebody else | ${show()}`);
                return { asked, kept, taken: [...taken.values()], trace: show() };
            }
            assert.equal(played.data.error, 'cast_selection_missing', `${JSON.stringify(played.data).slice(0, 400)} | ${show()}`);
            const [message] = played.data.message.split('\n');
            trace.push(`PLAY: ${message.slice(0, 110)}`);
            assert.ok(asked < 6, `doing what Play says does not lead to a game | ${show()}`);
            await obey(message);
            await watch();
        }
    }

    for (const base of [['mira'], ['mira', 'jade']]) {
        it(`always leads to a game when Play's advice is followed: ${base.length === 1 ? 'one' : 'two'} invited`, async (t) => {
            // A wide search sets these; what is kept here is a short walk with a fixed seed.
            const [walks, seed, from] = [Number(process.env.BK_CAST_WALKS ?? 8), Number(process.env.BK_CAST_SEED ?? 1), Number(process.env.BK_CAST_FROM ?? 0)];
            const { server, id } = await written(t, Object.fromEntries(base.map(who => [`${who}.png`, TWO[`${who}.png`]])));
            await allow(server, id);
            const start = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-cast-walk-'));
            t.after(() => fs.rmSync(start, { recursive: true, force: true }));
            const places = [[server.root, path.join(start, 'root')], [server.directories.characters, path.join(start, 'cards')]];
            for (const [from, to] of places) fs.cpSync(from, to, { recursive: true });
            const failed = [];
            let [longest, kept] = [0, 0];
            const taken = { 'saved over': 0, chosen: 0 };
            for (let n = from; n < from + walks; n++) {
                for (const [to, copy] of places) {
                    fs.rmSync(to, { recursive: true, force: true });
                    fs.cpSync(copy, to, { recursive: true });
                }
                // mulberry32: the same walks on every machine.
                let state = (seed * 100_003 + n) >>> 0;
                const random = () => {
                    state = (state + 0x6D2B79F5) >>> 0;
                    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
                    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
                    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
                };
                try {
                    const done = await walk(server, id, base, random);
                    longest = Math.max(longest, done.asked);
                    kept += done.kept;
                    for (const how of done.taken) taken[how]++;
                    if (done.kept && process.env.BK_CAST_WALKS) console.log('WALK asked again', n, done.trace);
                } catch (error) {
                    failed.push(`${n}: ${error.message}`);
                    if (process.env.BK_CAST_WALKS) console.log('WALK failed', n, (error.code === 'ERR_ASSERTION' ? error.message : error.stack).slice(0, 1800));
                }
            }
            if (process.env.BK_CAST_WALKS) console.log(`WALK ${base}: seed ${seed}, ${walks} walks from ${from}, ${failed.length} failed, at most ${longest} refusals before a game, ${kept} permissions asked again, another of the name: ${taken['saved over']} saved over, ${taken.chosen} chosen`);
            assert.deepEqual(failed, []);
        });
    }

    describe('in an exported and imported kamige', () => {
        const AN_ID = /c-[0-9a-f]{20}/;
        const EDITED = { ...MIRA, personality: 'Steady, and fond of tea.' };
        const OTHER = { name: 'Mira', description: 'A different Mira who sells kites.', personality: 'Loud.' };
        const exported = async (server, id) => ok(await call(server, 'GET', `/builds/${id}/export`));
        const imported = async (server, file) => ok(await call(server, 'POST', '/builds/import', file), 201).build.id;
        /** Sends the build through a file, as another library would get it. */
        const carry = async (server, id, change = file => file) => imported(server, change(await exported(server, id)));
        /** Invites a card as somebody does who knows nothing of the build: as a guest. */
        const add = async (server, id, ...keys) => {
            const { setup } = await readBuild(server, id);
            const list = setup.castSelection?.id ?? ok(await call(server, 'POST', '/cast-selections', {}), 201).id;
            return invite(server, id, await pick(server, list, 'add', keys));
        };
        const takeOut = async (server, id, ...keys) => invite(server, id, await pick(server, (await readBuild(server, id)).setup.castSelection.id, 'remove', keys));
        const refused = async (server, id, words) => {
            const message = refusal(await play(server, id), words);
            assert.doesNotMatch(message, AN_ID);
            const { castMissingNote } = await open(server, id);
            assert.match(castMissingNote, words);
            assert.doesNotMatch(castMissingNote, AN_ID);
            return message;
        };
        const missesMira = /^Mira can no longer be found in your library.*invite Mira again on the Brief tab, under Bring along\./;
        const asMira = (key, role = 'starter') => ({ people: [[miraId, key, 'Mira', role]], carried: [['Mira', 'Lantern']] });
        const noPermission = async (server, id) => assert.equal(checksOf(await readBuild(server, id)).some(([, decision]) => decision === 'allow'), false);

        for (const [what, key, card] of [
            ['the same file name', 'mira.png', MIRA],
            ['another file name', 'mira2.png', MIRA],
            ['another file name after an edit', 'mira2.png', EDITED],
            ['the same file name after an edit', 'mira.png', EDITED],
        ]) {
            it(`asks for Mira by name and knows her under ${what}`, async (t) => {
                const { server, id } = await written(t);
                await allow(server, id);
                const file = await exported(server, id);
                assert.deepEqual(file.cards.map(entry => [entry.id, entry.name, entry.role]), [[miraId, 'Mira', 'main']]);
                assert.deepEqual(Object.keys(file.cards[0]).filter(entry => !['id', 'name', 'role', 'fingerprint', 'fit'].includes(entry)), []);
                assert.doesNotMatch(JSON.stringify(file), /mira\.png|watchful/);
                fs.unlinkSync(fileOf(server, 'mira.png'));
                const next = await imported(server, file);
                await refused(server, next, missesMira);
                put(server, key, card);
                await add(server, next, key);
                assert.deepEqual((await open(server, next)).castMissing, []);
                await noPermission(server, next);
                assert.deepEqual(await game(server, next), asMira(key));
            });
        }

        it('says whom to invite when it is sealed, and nothing else about its story', async (t) => {
            const { server, id } = await written(t, TWO);
            await allow(server, id);
            await updateBuild(server.root, id, {}, build => ({ ...build, sealed: true }));
            const file = await exported(server, id);
            for (const key of Object.keys(TWO)) fs.unlinkSync(fileOf(server, key));
            const next = await imported(server, file);
            const both = /^These invited characters can no longer be found in your library, .*on the Brief tab, under Bring along: (?:Mira, Jade|Jade, Mira)\./;
            const message = await refused(server, next, both);
            assert.doesNotMatch(message, /Lantern|Compass|main character|\.png/);
            const { castMissing } = await open(server, next);
            assert.deepEqual(castMissing.map(person => [person.id, person.name, person.role]).sort((a, b) => a[1].localeCompare(b[1])), [[null, 'Jade', null], [null, 'Mira', null]]);
            const writing = await call(server, 'POST', `/builds/${next}/run`, { revision: (await readBuild(server, next)).revision, action: 'write', finish: true });
            assert.doesNotMatch(JSON.stringify(writing.data), /Lantern|Compass|\.png/);

            // The one made here was never sent to anybody, so it still names nobody.
            assert.doesNotMatch(refusal(await play(server, id), /^An invited character's card is no longer in your library/), /Mira|Jade/);

            put(server, 'one.png', MIRA);
            await add(server, next, 'one.png');
            assert.doesNotMatch(await refused(server, next, /^Jade can no longer be found/), /Mira/);
            put(server, 'two.png', JADE);
            await add(server, next, 'two.png');
            assert.deepEqual((await open(server, next)).castMissing, []);
            assert.equal((await play(server, next)).status, 201);
        });

        it('keeps two people apart, a main character and a guest, each under a new file name', async (t) => {
            const { server, id } = await written(t, { 'mira.png': MIRA, 'jade.png': JADE });
            const next = await carry(server, id, file => ({ ...file, cards: file.cards.map(card => (card.name === 'Jade' ? { ...card, role: 'guest' } : card)) }));
            fs.renameSync(fileOf(server, 'mira.png'), fileOf(server, 'one.png'));
            fs.renameSync(fileOf(server, 'jade.png'), fileOf(server, 'two.png'));
            await refused(server, next, /Mira, Jade|Jade, Mira/);
            await add(server, next, 'two.png');
            await refused(server, next, missesMira);
            await add(server, next, 'one.png');
            assert.deepEqual(await game(server, next), {
                people: [[miraId, 'one.png', 'Mira', 'starter'], [jadeId, 'two.png', 'Jade', 'guest']].sort(),
                carried: [['Jade', 'Compass'], ['Mira', 'Lantern']],
            });
        });

        it('keeps two people of one name apart by their very cards', async (t) => {
            const { server, id } = await written(t, { 'mira.png': MIRA, 'jade.png': { ...JADE, name: 'Mira' } });
            const next = await carry(server, id);
            fs.renameSync(fileOf(server, 'mira.png'), fileOf(server, 'one.png'));
            fs.renameSync(fileOf(server, 'jade.png'), fileOf(server, 'two.png'));
            await refused(server, next, /Mira/);
            await add(server, next, 'one.png', 'two.png');
            assert.deepEqual((await readBuild(server, next)).parts.keepsakes.value.map(item => [item.owner, item.name]).sort(), [['one.png', 'Lantern'], ['two.png', 'Compass']]);
            assert.deepEqual(await game(server, next), {
                people: [[miraId, 'one.png', 'Mira', 'starter'], [jadeId, 'two.png', 'Mira', 'starter']].sort(),
                carried: [['Mira', 'Compass'], ['Mira', 'Lantern']],
            });
        });

        it('knows her very card beside another Mira, and never chooses between two others', async (t) => {
            const { server, id } = await written(t);
            const file = await exported(server, id);
            fs.renameSync(fileOf(server, 'mira.png'), fileOf(server, 'mira2.png'));
            put(server, 'mira.png', OTHER);
            const exact = await imported(server, file);
            await add(server, exact, 'mira.png', 'mira2.png');
            assert.equal((await readBuild(server, exact)).setup.castSelection.people.find(person => person.key === 'mira2.png').id, miraId);
            await takeOut(server, exact, 'mira.png');
            assert.deepEqual(await game(server, exact), asMira('mira2.png'));

            put(server, 'mira2.png', EDITED);
            const unsure = await imported(server, file);
            await add(server, unsure, 'mira.png', 'mira2.png');
            await refused(server, unsure, /More than one invited card could be Mira/);
            await takeOut(server, unsure, 'mira.png');
            assert.deepEqual(await game(server, unsure), asMira('mira2.png'));
        });

        it('never takes somebody else for her, whatever their file is called', async (t) => {
            const { server, id } = await written(t);
            const next = await carry(server, id);
            fs.renameSync(fileOf(server, 'mira.png'), fileOf(server, 'mira2.png'));
            put(server, 'mira.png', EVE);
            await add(server, next, 'mira.png');
            await refused(server, next, missesMira);
            assert.equal((await readBuild(server, next)).setup.castSelection.people.find(person => person.key === 'mira.png').id === miraId, false);
            await add(server, next, 'mira2.png');
            await takeOut(server, next, 'mira.png');
            assert.deepEqual(await game(server, next), asMira('mira2.png'));
        });

        it('can be exported again before and after she is invited, copied, and brought back to a saved version', async (t) => {
            const { server, id } = await written(t);
            const first = await carry(server, id);
            fs.renameSync(fileOf(server, 'mira.png'), fileOf(server, 'mira2.png'));
            const second = await carry(server, first);
            await refused(server, second, missesMira);
            const { version } = ok(await call(server, 'POST', `/builds/${second}/versions`, { name: 'As it came' }), 201);
            const copy = ok(await call(server, 'POST', `/builds/${second}/copy`, {}), 201).build.id;
            await add(server, second, 'mira2.png');
            const file = await exported(server, second);
            assert.deepEqual(file.cards.map(card => [card.id, card.name, card.role]), [[miraId, 'Mira', 'main']], 'nobody stands in the file twice');
            assert.deepEqual(await game(server, second), asMira('mira2.png'));
            const { revision } = await readBuild(server, second);
            ok(await call(server, 'POST', `/builds/${second}/versions/${version.n}/restore`, { revision }));
            const third = await imported(server, file);
            for (const later of [second, copy, third]) {
                await refused(server, later, missesMira);
                await add(server, later, 'mira2.png');
                assert.deepEqual(await game(server, later), asMira('mira2.png'));
            }
        });

        it('misses somebody only a keepsake names, and gives it back to them', async (t) => {
            const { server, id } = await begun(t, { focus: 'romance', script: 'live' });
            assert.equal((await write(server, id)).status, 'completed');
            put(server, 'mira.png', MIRA);
            await add(server, id, 'mira.png');
            await save(server, id, { parts: { keepsakes: { value: [{ owner: 'mira.png', name: 'Lantern', about: 'As always.' }] } } });
            const next = await carry(server, id);
            fs.renameSync(fileOf(server, 'mira.png'), fileOf(server, 'mira2.png'));
            await refused(server, next, missesMira);
            await add(server, next, 'mira2.png');
            assert.deepEqual((await readBuild(server, next)).parts.keepsakes.value.map(item => item.owner), ['mira2.png']);
            ok(await play(server, next), 201);
        });

        it('misses somebody only a scene names', async (t) => {
            const { server, id } = await begun(t, { focus: 'mystery', script: 'live' });
            assert.equal((await write(server, id)).status, 'completed');
            put(server, 'mira.png', MIRA);
            await add(server, id, 'mira.png');
            const { parts } = await readBuild(server, id);
            const scenes = structuredClone(parts.scenes.value);
            scenes.scenes.find(scene => scene.present.length < 8).present.push(miraId);
            await save(server, id, { parts: { scenes: { value: scenes } } });
            assert.ok(JSON.stringify((await readBuild(server, id)).parts.scenes.value).includes(miraId), 'the scene names her');
            const next = await carry(server, id);
            fs.renameSync(fileOf(server, 'mira.png'), fileOf(server, 'mira2.png'));
            await refused(server, next, missesMira);
            await add(server, next, 'mira2.png');
            const { draft } = ok(await play(server, next), 201);
            assert.ok(ok(await begin(server, draft), 201).campaignId);
        });

        const old = file => ({ ...file, cards: file.cards.map(({ id: _id, ...card }) => card) });
        const unsaid = /^The file this kamige came from does not say which of its invited characters is which/;

        for (const [who, keys] of [['Jade, whom it lists', ['jade.png']], ['Mira herself', ['mira.png']], ['both', ['mira.png', 'jade.png']]]) {
            it(`never gives Mira's part away when a file without ids lists only Jade: inviting ${who}`, async (t) => {
                const { server, id } = await written(t);
                await takeOut(server, id, 'mira.png');
                put(server, 'jade.png', JADE);
                await add(server, id, 'jade.png');
                const next = await carry(server, id, file => old({ ...file, cards: file.cards.filter(card => card.name === 'Jade') }));
                await refused(server, next, unsaid);
                await add(server, next, ...keys);
                await refused(server, next, unsaid);
                const { people } = (await readBuild(server, next)).setup.castSelection;
                assert.equal(people.some(person => person.id === miraId), false, 'nobody has taken her part');
                // Jade's very card under Mira's file name is still Jade.
                fs.copyFileSync(fileOf(server, 'jade.png'), fileOf(server, 'mira.png'));
                await takeOut(server, next, ...keys);
                await add(server, next, 'mira.png');
                await refused(server, next, unsaid);

                put(server, 'mira.png', MIRA);
                const again = await carry(server, id);
                await refused(server, again, missesMira);
                await add(server, again, 'mira.png');
                assert.deepEqual(await game(server, again), asMira('mira.png'));
            });
        }

        it('reads a file made before it carried ids only where a card proves who it is, and says so where none does', async (t) => {
            const one = await written(t);
            const single = await carry(one.server, one.id, old);
            await refused(one.server, single, unsaid);
            await add(one.server, single, 'mira.png');
            await refused(one.server, single, unsaid);
            const nobody = await carry(one.server, one.id, file => ({ ...file, cards: [] }));
            await refused(one.server, nobody, unsaid);

            const two = await written(t, { 'Mira.png': MIRA, 'Jade.png': JADE });
            const named = await carry(two.server, two.id, old);
            fs.renameSync(fileOf(two.server, 'Mira.png'), fileOf(two.server, 'one.png'));
            fs.renameSync(fileOf(two.server, 'Jade.png'), fileOf(two.server, 'two.png'));
            await add(two.server, named, 'one.png', 'two.png');
            assert.deepEqual((await game(two.server, named)).people, [
                [castGuestIdForAvatar('Mira.png'), 'one.png', 'Mira', 'starter'], [castGuestIdForAvatar('Jade.png'), 'two.png', 'Jade', 'starter'],
            ].sort());

            const lost = await written(t, { 'mira.png': { ...MIRA, name: 'Ada' }, 'jade.png': { ...JADE, name: 'Una' } });
            const unknown = await carry(lost.server, lost.id, old);
            await refused(lost.server, unknown, unsaid);
            const mira = fs.readFileSync(fileOf(lost.server, 'mira.png'));
            put(lost.server, 'mira.png', EVE);
            await add(lost.server, unknown, 'mira.png');
            await refused(lost.server, unknown, unsaid);
            await takeOut(lost.server, unknown, 'mira.png');
            await add(lost.server, unknown, 'mira.png');
            await refused(lost.server, unknown, unsaid);
            await takeOut(lost.server, unknown, 'mira.png');
            fs.writeFileSync(fileOf(lost.server, 'mira.png'), mira);
            await settledDisk();
            await add(lost.server, unknown, 'mira.png', 'jade.png');
            await refused(lost.server, unknown, unsaid);
        });

        it('cleans what a file says about its people', async (t) => {
            const { server, id } = await written(t);
            const next = await carry(server, id, file => ({
                ...file,
                cards: [...file.cards, { ...file.cards[0], name: 'Twice' }, { id: '../mira.png', name: 'Bad id', role: 'king', fingerprint: 'x', key: 'mira.png', was: [{}] }, 'nobody'],
            }));
            const { invited } = (await readBuild(server, next)).setup;
            assert.deepEqual(invited.map(card => [card.id, card.name, card.role]), [[miraId, 'Mira', 'main'], [undefined, 'Bad id', 'guest']]);
            assert.deepEqual(Object.keys(invited[1]).sort(), ['fingerprint', 'fit', 'name', 'role']);
            await refused(server, next, missesMira);
            await add(server, next, 'mira.png');
            assert.deepEqual(await game(server, next), asMira('mira.png'));
        });
    });

    it('drops words an edited card no longer holds, and leaves what the player was never shown on disk', () => {
        const before = { literals: ['the drowned bell'] };
        const after = { literals: [] };
        const asked = { open: true, plain: 'What brings you here?', voiced: 'Did the drowned bell call you?', suggestions: ['The drowned bell', 'A letter'] };
        const secret = { ...asked, plain: 'Who rang the drowned bell?' };
        const hidden = { ...secret, open: false };
        const imported = { imported: true, greeting: 'The drowned bell rings.', questions: [secret] };
        const { rounds } = withoutRetiredWords({ rounds: [{ greeting: 'The drowned bell rings.', questions: [asked, secret, { ...secret, answerBy: 'player' }, hidden] }, imported] }, before, after);
        assert.equal(rounds[0].greeting, '');
        assert.deepEqual(rounds[0].questions, [
            { ...asked, voiced: null, suggestions: ['A letter'] },
            { ...secret, answerBy: 'player', voiced: null, suggestions: ['A letter'] },
            hidden,
        ]);
        assert.deepEqual(rounds[1], imported);
    });
});
