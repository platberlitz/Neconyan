import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { write as writeCard } from '../src/character-card-parser.js';
import { keepKamigeSurprise } from '../src/boxes-and-kitties/builder/commands.js';
import { requiredParts } from '../src/boxes-and-kitties/builder/model.js';
import { GM_AVATAR_ID } from '../src/boxes-and-kitties/rules/gm-avatar.js';
import { createCastSelection } from '../src/boxes-and-kitties/store/cast.js';
import { buildDir } from '../src/boxes-and-kitties/store/paths.js';
import { buildLockKey, requireBuild, updateBuild } from '../src/boxes-and-kitties/store/builds.js';
import { isLocked, withLock } from '../src/boxes-and-kitties/store/lock.js';
import { call, makeBuild, PART_VALUES, settled, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { ok } from './boxes-and-kitties-kamige-server.js';
import { beginBuild, finishWriting, withoutParts, writeAnything, writtenCampaign } from './boxes-and-kitties-kamige-writer.js';

const file = (server, id) => path.join(buildDir(server.root, id), 'build.json');
const bytes = (server, id) => fs.readFileSync(file(server, id), 'utf8');
const stored = (server, id) => requireBuild(server.root, id).build;
const convert = (server, id) => ok(server, 'POST', `/builds/${id}/copy`, { as: 'kamige' });
const play = (server, buildId) => call(server, 'POST', '/drafts', { buildId });
const versions = async (server, id) => (await ok(server, 'GET', `/builds/${id}/versions`)).versions;
const run = (server, id) => call(server, 'POST', `/builds/${id}/run`, { revision: stored(server, id).revision, action: 'write', finish: true }, { 'X-BK-Submission': `finish-${Math.random().toString(36).slice(2)}-kamige` });
const sentences = places => places.map(place => place.actions.map(action => action?.text ?? action));
const people = count => Array.from({ length: count }, (_, index) => PART_VALUES.cast[index] ?? { ...PART_VALUES.cast[0], name: ['Osric Vane', 'Lady Teasel'][index - 6], disposition: 'friendly' });

/** Mira and Jade, both invited. */
function two(server) {
    const mira = path.join(server.directories.characters, 'mira.png');
    fs.writeFileSync(path.join(server.directories.characters, 'jade.png'), writeCard(fs.readFileSync(mira), JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: 'Jade', data: { name: 'Jade', description: 'Jade mends clocks.' } })));
    const { id, revision, manifestHash } = createCastSelection(server.root, { items: [{ key: 'mira.png', name: 'Mira', role: 'starter' }, { key: 'jade.png', name: 'Jade', role: 'guest' }] });
    return { id, revision, manifestHash };
}

const { premise, places, core, cast, bible } = PART_VALUES;
const uneven = [
    { about: 'A cold hill.', actions: ['', 'Climb the wall', 'Climb the wall again', 'Hide', 'Mend it', 'Shout for help', 'Sit down', 'Go home'] },
    { about: '', actions: ['Ask the innkeeper'] },
    { about: 'Nothing to do here yet.', actions: [] },
];

/** The Jobs panel's 'Try again' in a server that has only just started: nothing else of the mode was asked for before it. */
function tryAgainAfterRestart(server, id) {
    const script = `
        import express from 'express';
        import { setConfigFilePath } from './src/util.js';
        setConfigFilePath('./default/config.yaml');
        const { router } = await import('./src/endpoints/jobs.js');
        const app = express().use(express.json(), (request, _response, next) => {
            request.user = { profile: { handle: 'default-user' }, directories: ${JSON.stringify(server.directories)} };
            next();
        }, router);
        const listening = app.listen(0, '127.0.0.1', async () => {
            const answer = await fetch('http://127.0.0.1:' + listening.address().port + '/${id}/retry', { method: 'POST' });
            console.log('ANSWER' + JSON.stringify({ status: answer.status, data: await answer.json() }));
            process.exit(0);
        });
    `;
    const { stdout, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: new URL('..', import.meta.url), encoding: 'utf8', timeout: 60000 });
    const said = stdout.split('\n').find(line => line.startsWith('ANSWER'));
    assert.ok(said, stderr.slice(-1500));
    return JSON.parse(said.slice('ANSWER'.length));
}

describe('A kamige made from a campaign', () => {
    for (const [name, { parts, lock = [], setup = {}, invited = false, withCard = false, bonded = false }] of Object.entries({
        'nothing written': { parts: {} },
        'only its places written': { parts: { places } },
        'its story, people and places written': { parts: { premise, core, cast, places, bible } },
        'every part written': { parts: PART_VALUES },
        'six people written and two invited': { parts: PART_VALUES, invited: true },
        'one invited, and its Game Master to bond with': { parts: PART_VALUES, setup: { gm: 'beau', gmInStory: true }, withCard: true, bonded: true },
        'its parts locked': { parts: PART_VALUES, lock: ['premise', 'core', 'cast', 'places', 'bible', 'loot'] },
        'its Game Master in the story': { parts: PART_VALUES, setup: { gm: 'beau', gmInStory: true } },
    })) {
        it(`can be finished and played: ${name}`, async t => {
            const server = await startServer(t);
            writeAnything(server);
            for (const sealed of [false, true]) {
                const { id } = await writtenCampaign(server, { parts, sealed, withCard, setup: invited ? { castSelection: two(server) } : setup });
                await updateBuild(server.root, id, {}, build => {
                    for (const part of lock) build.parts[part].locked = true;
                    return build;
                });
                const before = bytes(server, id);
                const made = await convert(server, id);
                const kamige = stored(server, made.build.id);
                assert.equal(kamige.sealed, sealed);
                const written = stored(server, id).parts.places.value ?? [];
                assert.deepEqual(sentences(kamige.parts.places.value ?? []), sentences(written), 'every sentence as it was');

                if (bonded) {
                    await updateBuild(server.root, made.build.id, {}, build => {
                        build.brief.kamige.bonded = [GM_AVATAR_ID];
                        return build;
                    });
                }
                const { started, done } = await finishWriting(server, made.build.id);
                assert.equal(started.status, 202, JSON.stringify(started.data));
                assert.deepEqual([done.status, done.result?.failed], ['completed', []], JSON.stringify(done).slice(0, 600));
                assert.deepEqual(sentences(stored(server, made.build.id).parts.places.value).slice(0, written.length), sentences(written));
                await beginBuild(server, made.build.id);
                const told = (made.notices ?? []).join(' ');
                if (!sealed && written.length) assert.match(told, /World tab/);
                else assert.doesNotMatch(told, /World tab/);
                for (const place of kamige.parts.places.value ?? []) for (const action of place.actions) assert.ok(action.skill, 'each action names its skill');
                assert.equal(bytes(server, id), before, 'the campaign build is only read');
            }
        });
    }

    it('gives each action the skill the campaign itself tests for it', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const { id } = await writtenCampaign(server);
        const { build } = await convert(server, id);
        const shown = (await ok(server, 'GET', `/builds/${build.id}`)).build.parts.places.value;
        const skills = shown.map(place => place.actions.map(action => action.skill));
        assert.deepEqual(skills[0], ['notice', 'athletics', 'deceive', 'survival', 'tinker']);

        const campaign = await beginBuild(server, id);
        const world = JSON.parse(fs.readFileSync(path.join(server.root, 'campaigns', campaign, 'world.json'), 'utf8'));
        const played = world.sealed.locations.map(place => Object.fromEntries(place.affordances.map(action => [action.text, action.skill])));
        shown.forEach((place, index) => place.actions.forEach(action => assert.equal(action.skill, played[index][action.text], action.text)));
    });
});

describe('Play before it writes', () => {
    /** Play's refusal, the run's refusal, and proof that neither wrote or sent a thing. */
    async function refused(server, id) {
        const sent = server.model.requests.length;
        const [before, kept] = [bytes(server, id), (await versions(server, id)).length];
        const [asked, ran] = [await play(server, id), await run(server, id)];
        assert.deepEqual([asked.status, ran.status], [409, 409], JSON.stringify([asked.data, ran.data]));
        assert.equal(asked.data.unfinished, undefined, 'it does not offer to write the rest');
        assert.equal(ran.data.message, asked.data.message);
        assert.equal(server.model.requests.length, sent);
        assert.equal(bytes(server, id), before);
        assert.equal((await versions(server, id)).length, kept);
        return asked.data.message;
    }

    /** Changes the stored file, as a build from an older app or another hand would be. */
    function change(server, id, edit) {
        const data = JSON.parse(bytes(server, id));
        edit(data);
        fs.writeFileSync(file(server, id), JSON.stringify(data));
    }

    it('refuses a kamige with too many people, and says what can be done', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const { id } = await writtenCampaign(server, { withCard: true, parts: { ...PART_VALUES, cast: people(8) } });
        const { build, notices } = await convert(server, id);
        assert.match(notices.join(' '), /fewer people/);
        assert.match(await refused(server, build.id), /^A kamige has room for eight people/);

        const alone = (await convert(server, (await writtenCampaign(server, { parts: { ...PART_VALUES, cast: people(8) }, setup: { gm: 'beau', gmInStory: true } })).id)).build.id;
        await updateBuild(server.root, alone, {}, whole => {
            whole.brief.kamige.bonded = [GM_AVATAR_ID];
            return whole;
        });
        assert.match(await refused(server, alone), /^A kamige has room for eight people/);
        await updateBuild(server.root, alone, {}, whole => ({ ...whole, sealed: true }));
        assert.match(await refused(server, alone), /'Build it with me'/);
        const { build: open } = await ok(server, 'POST', `/builds/${alone}/copy`, { open: true });
        assert.equal(open.sealed, false, 'the step it names can be taken');
    });

    it('refuses a fault in what is written, and never a part that is only missing', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const { build } = await convert(server, (await writtenCampaign(server)).id);
        const plain = data => { data.parts.places.value[0].actions[0] = 'Look around'; };
        change(server, build.id, plain);
        assert.match(await refused(server, build.id), /needs to name its skill/);

        const sealed = (await convert(server, (await writtenCampaign(server, { sealed: true })).id)).build.id;
        change(server, sealed, plain);
        const message = await refused(server, sealed);
        assert.match(message, /'Build it with me'/);
        assert.doesNotMatch(message, /Look around|Thornguard/);

        const { id } = (await ok(server, 'POST', '/builds', { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: false })).build;
        await withoutParts(server, id, ['finale']);
        change(server, id, data => { data.parts.endings.value[0].when = { all: [{ fact: 'nobody-knows-this', op: 'known' }] }; });
        await refused(server, id);

        for (const part of requiredParts(stored(server, build.id))) {
            const whole = (await ok(server, 'POST', '/builds', { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: false })).build.id;
            await withoutParts(server, whole, [part]);
            const answer = await play(server, whole);
            if (part !== 'premise' || answer.status !== 201) assert.equal(answer.data.unfinished ?? answer.status === 201, true, `${part}: ${JSON.stringify(answer.data).slice(0, 300)}`);
        }
    });

    for (const [name, parts] of Object.entries({
        'places with blank, few and many actions': { premise, places: uneven },
        'eight people of its own': { ...PART_VALUES, cast: people(8) },
    })) {
        it(`refuses what the campaign could not be played with either: ${name}`, async t => {
            const server = await startServer(t);
            writeAnything(server);
            const { id } = await writtenCampaign(server, { parts });
            assert.equal((await play(server, id)).data.error, 'build_invalid', 'the campaign itself');
            const { build } = await convert(server, id);
            await refused(server, build.id);
            await updateBuild(server.root, build.id, {}, whole => ({ ...whole, sealed: true }));
            assert.match(await refused(server, build.id), /'Build it with me'/);
        });
    }

    it('asks again before it carries on with writing that was stopped', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const { id } = (await ok(server, 'POST', '/builds', { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: false })).build;
        await withoutParts(server, id, ['finale', 'loot']);
        server.model.hold('build-loot');
        const { data } = await run(server, id);
        await server.model.waitFor('build-loot');
        await ok(server, 'POST', `/generations/${data.generation.operationId}/stop`, {});
        server.model.releaseAll();
        await settled(server, data.generation.operationId);
        const places = structuredClone(stored(server, id).parts.places);
        change(server, id, build => {
            build.parts.places.value[0].actions[0] = 'Look behind the curtain';
        });
        const before = { sent: server.model.requests.length, kept: (await versions(server, id)).length, bytes: bytes(server, id) };
        const played = await play(server, id);
        assert.equal(played.status, 409);
        const refusedAgain = await call(server, 'POST', `/generations/${data.generation.operationId}/retry`, {});
        assert.equal(refusedAgain.status, 409, JSON.stringify(refusedAgain.data).slice(0, 300));
        assert.equal(refusedAgain.data.message, played.data.message);
        assert.deepEqual({ sent: server.model.requests.length, kept: (await versions(server, id)).length, bytes: bytes(server, id) }, before);

        change(server, id, build => {
            build.parts.places = places;
        });
        const again = await call(server, 'POST', `/generations/${data.generation.operationId}/retry`, {});
        assert.equal(again.status, 202, JSON.stringify(again.data).slice(0, 300));
        const done = await settled(server, again.data.generation.operationId);
        assert.equal(done.status, 'completed');
        await beginBuild(server, id);
    });

    describe('when no line is left', () => {
        /** A whole kamige in the plain layout, open, and then without its lines. */
        async function plain(server) {
            writeAnything(server);
            const { build } = await ok(server, 'POST', '/builds', { kind: 'kamige', origin: 'surprise', sealed: true, brief: { genres: ['cosy-mystery'], kamige: { focus: 'both', script: 'live' } }, setup: { length: 'short' } });
            await finishWriting(server, build.id);
            const { id } = (await ok(server, 'POST', `/builds/${build.id}/copy`, { open: true })).build;
            await withoutParts(server, id, ['talks']);
            return id;
        }
        const values = build => Object.fromEntries(Object.entries(build.parts).filter(([part]) => part !== 'talks').map(([part, held]) => [part, held.value]));

        it('has the lines written again, and nothing else', async t => {
            const server = await startServer(t);
            const id = await plain(server);
            const before = values(stored(server, id));
            const played = await play(server, id);
            assert.equal(played.data.error, 'build_unfinished', played.data.message);
            assert.match(played.data.message, /the lines/);
            const { started, done } = await finishWriting(server, id);
            assert.equal(started.status, 202, JSON.stringify(started.data).slice(0, 300));
            assert.deepEqual([done.status, done.result.failed], ['completed', []]);
            assert.deepEqual(values(stored(server, id)), before);
            assert.notEqual(stored(server, id).parts.talks.status, 'empty');
            await beginBuild(server, id);
        });

        it('still refuses a scene that does not work, before a model is asked', async t => {
            const server = await startServer(t);
            const id = await plain(server);
            change(server, id, build => {
                build.parts.scenes.value.scenes[1].present.push('nobody-at-all');
            });
            await refused(server, id);
        });

        it('leaves lines of chapters laid out by hand to the player', async t => {
            const server = await startServer(t);
            writeAnything(server);
            const { id } = (await ok(server, 'POST', '/builds', { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: false })).build;
            await withoutParts(server, id, ['talks']);
            const before = bytes(server, id);
            const played = await play(server, id);
            assert.equal(played.data.error, 'build_unfinished', played.data.message);
            const answer = await run(server, id);
            assert.deepEqual([answer.status, answer.data.error], [409, 'laid_out_by_hand']);
            assert.equal(server.model.requests.length, 0);
            assert.deepEqual(await versions(server, id), []);
            assert.equal(bytes(server, id), before);
        });

        it('asks to unlock them when they are locked', async t => {
            const server = await startServer(t);
            const id = await plain(server);
            change(server, id, build => {
                build.parts.talks.locked = true;
            });
            const sent = server.model.requests.length;
            const answer = await run(server, id);
            assert.deepEqual([answer.status, answer.data.error], [409, 'part_locked']);
            assert.equal(server.model.requests.length, sent);
        });
    });

    it('looks for the invited characters again when writing is tried again after a restart', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const { id } = (await convert(server, (await writtenCampaign(server, { withCard: true })).id)).build;
        server.model.hold('build-loot');
        const { data } = await run(server, id);
        const { operationId } = data.generation;
        await call(server, 'POST', `/generations/${operationId}/stop`, {});
        server.model.releaseAll();
        await settled(server, operationId);
        fs.unlinkSync(path.join(server.directories.characters, 'mira.png'));
        const before = bytes(server, id);
        const refused = tryAgainAfterRestart(server, operationId);
        assert.deepEqual([refused.status, refused.data.code], [409, 'cast_selection_missing'], JSON.stringify(refused));
        assert.match(refused.data.error, /Mira/);
        assert.equal(bytes(server, id), before);
    });

    it('names Play when no version can be saved before it writes', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const { id } = (await ok(server, 'POST', '/builds', { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: false })).build;
        for (let index = 0; index < 20; index++) await ok(server, 'POST', `/builds/${id}/versions`, { name: `Version ${index}` });
        await withoutParts(server, id, ['finale']);
        const answer = await run(server, id);
        assert.equal(answer.status, 409, JSON.stringify(answer.data));
        assert.match(answer.data.message, /press Play again\.$/);
        assert.equal(server.model.requests.length, 0);
    });
});

describe('A surprise that is drawn again', () => {
    const draw = (server, body = {}) => call(server, 'POST', '/builds', { kind: 'kamige', origin: 'surprise', sealed: true, brief: { kamige: { focus: 'both', script: 'live' } }, setup: { length: 'short' }, ...body });
    const kamige = async server => (await ok(server, 'GET', '/builds?kind=kamige')).builds.map(build => build.id).sort();

    it('leaves no setup behind that could begin without its build', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const one = (await draw(server)).data.build.id;
        await finishWriting(server, one);
        const { draft } = (await play(server, one)).data;
        assert.equal(draft.build.id, one);
        const two = (await draw(server)).data.build.id;
        assert.deepEqual(await kamige(server), [two]);
        assert.equal((await call(server, 'GET', `/drafts/${draft.id}`)).status, 404);
        assert.equal((await call(server, 'POST', `/drafts/${draft.id}/world`, { revision: draft.revision })).status, 404);
    });

    it('keeps the build of a story that begins at the same moment', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const one = (await draw(server)).data.build.id;
        await finishWriting(server, one);
        const [begun, drawn] = await Promise.allSettled([beginBuild(server, one), draw(server)]);
        assert.equal(drawn.value.status, 201);
        const left = await kamige(server);
        assert.equal(left.includes(one), begun.status === 'fulfilled', 'a story that began has its build, and one that lost it never began');
        assert.ok(left.includes(drawn.value.data.build.id));
    });

    /** Holds the lock of one build, so that whatever wants to write to it waits in the order it came. */
    function holdBuild(server, id) {
        let open;
        const held = withLock(buildLockKey(server.root, id), () => new Promise(resolve => {
            open = resolve;
        }));
        return () => {
            open();
            return held;
        };
    }
    const until = async (what, check) => {
        for (let tries = 0; tries < 400; tries++) {
            if (await check()) return;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.fail(`never happened: ${what}`);
    };

    it('keeps the build of a game that has started and is not noted on it yet', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const one = (await draw(server)).data.build.id;
        await finishWriting(server, one);
        const { draft } = (await play(server, one)).data;
        const open = holdBuild(server, one);
        const begun = beginBuild(server, one);
        await until('the setup is used up', async () => (await call(server, 'GET', `/drafts/${draft.id}`)).status === 404);
        assert.deepEqual(stored(server, one).plays, [], 'the game is there, and its build does not know yet');
        const drawn = draw(server);
        const left = await Promise.race([drawn.then(() => true), new Promise(resolve => setTimeout(resolve, 2000, false))]);
        await open();
        const [campaign, two] = [await begun, (await drawn).data.build.id];
        assert.deepEqual(await kamige(server), [one, two].sort());
        assert.deepEqual(stored(server, one).plays.map(entry => entry.campaignId), [campaign]);
        assert.ok(left, 'the new surprise never asks for the build of a game that is starting');
    });

    it('keeps one that is being kept, with its setup and its writing', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const one = (await draw(server)).data.build.id;
        await finishWriting(server, one);
        const { draft } = (await play(server, one)).data;
        await withoutParts(server, one, ['finale']);
        server.model.hold('build-finale');
        assert.equal((await run(server, one)).status, 202);
        await server.model.waitFor('build-finale');
        const open = holdBuild(server, one);
        const kept = keepKamigeSurprise(server.root, one);
        const drawn = draw(server);
        await until('the new surprise waits to clear the old one away', async () => (await kamige(server)).length === 2 && isLocked(`${server.root}:bk-drafts`));
        await open();
        assert.equal((await kept).build.id, one);
        const two = (await drawn).data.build.id;
        assert.deepEqual(await kamige(server), [one, two].sort());
        assert.equal(stored(server, one).origin.kept, true);
        assert.ok((await ok(server, 'GET', `/builds/${one}/job`)).job, 'its writing goes on');
        assert.equal((await call(server, 'GET', `/drafts/${draft.id}`)).status, 200);
        server.model.releaseAll();
    });

    it('leaves setup and build as they were when a game cannot begin', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const one = (await draw(server)).data.build.id;
        await finishWriting(server, one);
        const { draft } = (await play(server, one)).data;
        const before = bytes(server, one);
        const failed = await call(server, 'POST', `/drafts/${draft.id}/begin`, { revision: draft.revision, character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: draft.scenario.recommendedTier, length: draft.scenario.length, castSelection: { id: 'abcdefghijklmnopqrst', revision: 1, manifestHash: 'a'.repeat(64) } });
        assert.ok(failed.status >= 400 && failed.data.error !== 'invalid_request', JSON.stringify(failed));
        assert.equal((await call(server, 'GET', `/drafts/${draft.id}`)).status, 200);
        assert.equal(bytes(server, one), before);
        const campaign = await beginBuild(server, one);
        assert.deepEqual(stored(server, one).plays.map(entry => entry.campaignId), [campaign]);
    });

    for (const lent of ['powersDraftId', 'sheetDraftId']) {
        it(`keeps one whose setup is lent to another game that begins: ${lent}`, async t => {
            const server = await startServer(t);
            writeAnything(server);
            const one = (await draw(server)).data.build.id;
            await finishWriting(server, one);
            const loan = (await play(server, one)).data.draft;
            const other = (await ok(server, 'POST', '/builds', { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: false })).build.id;
            const { draft } = (await play(server, other)).data;
            const { scenario } = draft;

            // The Begin comes first in the line for the setups, the new surprise right behind it.
            let open;
            const held = withLock(`${server.root}:bk-drafts`, () => new Promise(resolve => {
                open = resolve;
            }));
            const begun = call(server, 'POST', `/drafts/${draft.id}/begin`, {
                revision: draft.revision, character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: scenario.recommendedTier, length: scenario.length, [lent]: loan.id,
            });
            await new Promise(resolve => setTimeout(resolve, 150));
            const drawn = draw(server);
            await until('the new surprise is there', async () => (await kamige(server)).length === 3);
            await new Promise(resolve => setTimeout(resolve, 150));
            open();
            await held;
            const [game, next] = await Promise.all([begun, drawn]);
            assert.equal(next.status, 201);
            assert.equal(game.status, 201, JSON.stringify(game.data).slice(0, 300));
            assert.ok((await kamige(server)).includes(one), 'the surprise is still there');

            const last = (await draw(server)).data.build.id;
            assert.deepEqual(await kamige(server), [other, last].sort(), 'once the game has begun, the next surprise replaces it');
        });
    }

    it('leaves the old one writing when the new one cannot be made', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const one = (await draw(server)).data.build.id;
        server.model.hold('build-premise');
        assert.equal((await run(server, one)).status, 202);
        await server.model.waitFor('build-premise');
        const failed = await draw(server, { brief: { text: 'A wish far too long. '.repeat(1000) } });
        assert.ok(failed.status >= 400, JSON.stringify(failed.data).slice(0, 300));
        assert.deepEqual(await kamige(server), [one]);
        assert.ok((await ok(server, 'GET', `/builds/${one}/job`)).job, 'its writing goes on');
        server.model.releaseAll();
    });

    it('still works with forty builds, because the old one makes room', async t => {
        const server = await startServer(t);
        const one = (await draw(server)).data.build.id;
        for (let index = 0; index < 39; index++) await makeBuild(server);
        const two = await draw(server);
        assert.equal(two.status, 201, JSON.stringify(two.data).slice(0, 300));
        assert.deepEqual(await kamige(server), [two.data.build.id]);
        assert.notEqual(two.data.build.id, one);
        assert.equal((await call(server, 'POST', '/builds', { kind: 'kamige' })).status, 409);
    });
});
