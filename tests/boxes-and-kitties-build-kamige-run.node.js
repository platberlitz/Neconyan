// Drafting a whole kamige as one build job (milestone V11), against a scripted connection.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { buildSkeleton } from '../src/boxes-and-kitties/builder/compile.js';
import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { KAMIGE_WORD_PARTS, slotsFor } from '../src/boxes-and-kitties/modules/build-kamige.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { PART_VALUES, call, moduleOf, readBuild, run, settled, startServer, ticket } from './boxes-and-kitties-build-run-fixture.js';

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

const contextOf = build => ({ build, skeleton: buildSkeleton(build), material: null, cards: [], people: [], genres: null, secondaryGenres: null });
const partOf = request => moduleOf(request).slice('build-'.length);
function stepOf(request) {
    const label = String(request.stepNamespace).split(':').at(String(request.stepNamespace).split(':').findIndex(piece => piece.startsWith('build-')) - 1);
    if (partOf(request) === 'talks') return Number(label);
    if (partOf(request) === 'script') return label === 'early' ? label : label.split('-');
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
async function begun(t, kamige) {
    const server = await startServer(t);
    const made = await call(server, 'POST', '/builds', {
        kind: 'kamige', title: 'Supper', brief: { text: 'A supper for twelve in a house nobody leaves.', genres: ['gothic-horror'], mode: 'auto', kamige },
    });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const { id } = made.data.build;
    const answer = async request => {
        const part = partOf(request);
        const value = KAMIGE_WORD_PARTS.includes(part) ? replyTo(slotsFor(part, contextOf(await readBuild(server, id)), stepOf(request))) : valueOf(part);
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
                const { server, id } = await begun(t, { ...kamige, script });
                const done = await write(server, id);
                assert.equal(done.status, 'completed', JSON.stringify(done).slice(0, 1500));
                const names = server.model.requests.map(request => request.stepNamespace);
                assert.deepEqual(names.filter((entry, at) => names.indexOf(entry) !== at), [], 'every step has a name of its own');
                t.diagnostic(`${names.length} steps`);
                const begins = await call(server, 'POST', '/drafts', { buildId: id });
                assert.equal(begins.status, 201, JSON.stringify(begins.data).slice(0, 1500));
            });
        }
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

    it('writes nothing into parts somebody has written or locked before', async t => {
        const { server, id } = await begun(t, { focus: 'mystery' });
        const loot = ['A brass key', 'A torn menu', 'A silver bell'];
        await save(server, id, { parts: { loot: { value: loot } } });
        await start(server, id).then(operation => settled(server, operation));
        assert.deepEqual((await readBuild(server, id)).parts.loot.value, loot);
        assert.ok(!server.model.calls.includes('build-loot'));
    });
});
