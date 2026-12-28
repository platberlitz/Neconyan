// Playing, drawing and copying kamige builds (milestone V12), through the real server with a scripted connection.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { requiredParts } from '../src/boxes-and-kitties/builder/model.js';
import { buildDir } from '../src/boxes-and-kitties/store/paths.js';
import { requireBuild, updateBuild } from '../src/boxes-and-kitties/store/builds.js';
import { kamigeSurprise } from '../src/boxes-and-kitties/surprise.js';
import { call, PART_VALUES, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { ok } from './boxes-and-kitties-kamige-server.js';
import { openRun } from './boxes-and-kitties-kamige-stored.js';
import { finish } from './boxes-and-kitties-kamige-tellings.js';
import { beginBuild, finishWriting, withoutParts, writeAnything, writtenCampaign } from './boxes-and-kitties-kamige-writer.js';

const BAKERY = bundledKamige().entries['kneading-you'];
const make = async (server, scenarioId) => (await ok(server, 'POST', '/builds', { kind: 'kamige', scenarioId, sealed: false })).build;
const surprise = (server, brief) => ok(server, 'POST', '/builds', { kind: 'kamige', origin: 'surprise', sealed: true, ...(brief ? { brief } : {}) });
const stored = (server, id) => requireBuild(server.root, id).build;
const bytes = (server, id) => fs.readFileSync(path.join(buildDir(server.root, id), 'build.json'), 'utf8');
const listed = async (server, kind) => (await ok(server, 'GET', `/builds?kind=${kind}`)).builds;
const versions = async (server, id) => (await ok(server, 'GET', `/builds/${id}/versions`)).versions;

describe('Playing a kamige build', () => {
    it('is not used up: two plays leave the build as it was, and the second remembers the first', async t => {
        const server = await startServer(t);
        const { id } = await make(server, 'kneading-you');
        const { plays: none, ...before } = stored(server, id);
        const first = await beginBuild(server, id);
        finish(server.root, first, BAKERY, 'both-names-on-the-door');
        const second = await beginBuild(server, id);
        assert.notEqual(second, first);
        const { plays, ...after } = stored(server, id);
        assert.deepEqual(after, before, 'nothing but the list of plays has changed');
        assert.deepEqual([none, plays.map(play => play.campaignId)], [[], [second, first].sort((one, other) => plays.findIndex(play => play.campaignId === one) - plays.findIndex(play => play.campaignId === other))]);
        const { carried } = openRun(server, second).state.kamige;
        assert.deepEqual([carried.telling, carried.routes], [2, ['toby']]);
        const { kamige } = await ok(server, 'GET', '/kamige/album');
        assert.deepEqual(kamige.filter(entry => entry.id === id).map(entry => entry.endings.length), [1], 'one Album for both plays');
        assert.equal(server.model.requests.filter(request => String(request.stepNamespace).includes('bk-build')).length, 0, 'a finished build asks the model for nothing');
    });

    it('has its missing parts written first, into the build, after a version is saved', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const { id } = await make(server, 'twelve-for-supper');
        await withoutParts(server, id, ['finale', 'loot']);
        const before = stored(server, id);
        const refused = await call(server, 'POST', '/drafts', { buildId: id });
        assert.deepEqual([refused.status, refused.data.error, refused.data.problems.map(problem => problem.part).sort()], [409, 'build_unfinished', ['finale', 'loot']]);
        assert.deepEqual(await versions(server, id), [], 'being refused saves and writes nothing');

        const { started, done } = await finishWriting(server, id);
        assert.deepEqual([started.status, started.data.plan.parts.toSorted()], [202, ['finale', 'loot']]);
        assert.equal(done.status, 'completed', JSON.stringify(done));
        const after = stored(server, id);
        for (const part of Object.keys(before.parts)) {
            if (['finale', 'loot'].includes(part)) assert.notDeepEqual(after.parts[part].value, before.parts[part].value, part);
            else assert.equal(JSON.stringify(after.parts[part].value), JSON.stringify(before.parts[part].value), `${part} is word for word as it was`);
        }
        const [version, ...more] = await versions(server, id);
        assert.deepEqual([version.name, more], ['Before Play wrote the missing parts', []]);

        await beginBuild(server, id);
        const asked = server.model.requests.filter(request => String(request.stepNamespace).includes('bk-build')).length;
        await beginBuild(server, id);
        const again = await call(server, 'POST', `/builds/${id}/run`, { revision: stored(server, id).revision, action: 'write', finish: true });
        assert.deepEqual([again.status, again.data.joined, again.data.job], [200, false, null]);
        assert.equal(server.model.requests.filter(request => String(request.stepNamespace).includes('bk-build')).length, asked, 'the second play writes nothing');
        assert.equal((await versions(server, id)).length, 1, 'and saves no version');
    });

    it('keeps one version when the writing had to be started again, and another once the player changed something', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const { id } = await make(server, 'twelve-for-supper');
        await withoutParts(server, id, ['finale', 'loot']);
        const written = server.model.answers.get('build-loot') ?? server.model.answers.get(null);
        server.model.answers.set('build-loot', 'Not an answer at all.');
        const broken = await finishWriting(server, id);
        assert.deepEqual(broken.done.result.failed.map(item => item.part), ['loot']);
        assert.equal(stored(server, id).parts.finale.status, 'drafted');
        if (written) server.model.answers.set('build-loot', written);
        else server.model.answers.delete('build-loot');
        assert.equal((await finishWriting(server, id)).done.status, 'completed');
        const [kept, ...more] = await versions(server, id);
        assert.deepEqual([kept.name, more], ['Before Play wrote the missing parts', []], 'the version from before the first try is the one worth keeping');

        const { revision, parts } = stored(server, id);
        await ok(server, 'PUT', `/builds/${id}`, { revision, parts: { core: { value: { ...parts.core.value, ambition: 'Get everybody home before the ferry leaves.' } } } });
        await withoutParts(server, id, ['loot']);
        assert.equal((await finishWriting(server, id)).done.status, 'completed');
        assert.equal((await versions(server, id)).length, 2);
    });

    it('can be finished whichever one part is missing', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const { id } = (await surprise(server, { kamige: { focus: 'both', script: 'ahead' } })).build;
        assert.equal((await finishWriting(server, id)).done.status, 'completed');
        const whole = stored(server, id);
        const failures = [];
        for (const part of requiredParts(whole)) {
            await updateBuild(server.root, id, {}, build => ({ ...build, parts: structuredClone(whole.parts) }));
            await withoutParts(server, id, [part]);
            const before = stored(server, id);
            const { started, done } = await finishWriting(server, id);
            const after = stored(server, id);
            const changed = Object.keys(before.parts).filter(other => other !== part && JSON.stringify(after.parts[other].value) !== JSON.stringify(before.parts[other].value));
            const setup = await call(server, 'POST', '/drafts', { buildId: id });
            if (done?.status !== 'completed' || changed.length || setup.status !== 201) failures.push([part, started.status, done?.status, done?.error ?? started.data, changed, setup.status, setup.data.message]);
        }
        assert.deepEqual(failures, []);
    });

    it('says so when a missing part belongs to chapters laid out by hand', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const { id } = await make(server, 'twelve-for-supper');
        const whole = stored(server, id);
        for (const [part, name] of [['endings', 'Endings'], ['scenes', 'Scenes'], ['testimonies', 'Testimonies'], ['facts', 'Facts']]) {
            await updateBuild(server.root, id, {}, build => ({ ...build, parts: structuredClone(whole.parts) }));
            await withoutParts(server, id, [part]);
            const before = bytes(server, id);
            const { started } = await finishWriting(server, id);
            assert.deepEqual([started.status, started.data.error], [409, 'laid_out_by_hand'], part);
            assert.ok(started.data.message.startsWith(`Still empty: ${name}. `), started.data.message);
            assert.equal(bytes(server, id), before);
        }
        assert.deepEqual([server.model.requests.length, await versions(server, id)], [0, []]);
    });

    it('says which part is locked and empty, and writes nothing', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const { id } = await make(server, 'twelve-for-supper');
        await withoutParts(server, id, ['facts']);
        await updateBuild(server.root, id, {}, build => ({ ...build, parts: { ...build.parts, facts: { ...build.parts.facts, locked: true } } }));
        const { started } = await finishWriting(server, id);
        assert.deepEqual([started.status, started.data.error], [409, 'part_locked']);
        assert.match(started.data.message, /^Locked and still empty: .+\. Unlock what is listed in Kamige Maker, then press Play again\.$/);
        assert.deepEqual([server.model.requests.length, await versions(server, id)], [0, []]);
    });

    it('joins the writing that is already on its way', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const { id } = await make(server, 'twelve-for-supper');
        await withoutParts(server, id, ['finale']);
        server.model.hold('build-finale');
        const { revision } = stored(server, id);
        const first = await call(server, 'POST', `/builds/${id}/run`, { revision, action: 'write', finish: true });
        const second = await call(server, 'POST', `/builds/${id}/run`, { revision, action: 'write', finish: true });
        assert.deepEqual([first.status, first.data.joined, second.status, second.data.joined], [202, false, 202, true]);
        assert.equal(second.data.job.jobId, first.data.job.jobId);
        assert.equal((await versions(server, id)).length, 1, 'one version, however often Play is pressed');
        server.model.releaseAll();
    });
});

describe('Surprise Me for kamige', () => {
    it('draws a sealed build, writes all of it and plays it', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const { build } = await surprise(server);
        assert.deepEqual([build.sealed, build.origin.kind, build.setup.length], [true, 'surprise', 'short']);
        const { genre, focus, idea } = kamigeSurprise(stored(server, build.id).seed, stored(server, build.id).brief.genres);
        assert.deepEqual([stored(server, build.id).brief.genres, stored(server, build.id).brief.kamige.focus], [[genre], focus]);
        const { started, done } = await finishWriting(server, build.id);
        assert.equal(started.status, 202, JSON.stringify(started.data));
        assert.equal(done.status, 'completed', JSON.stringify(done));
        const premise = server.model.requests.find(request => String(request.stepNamespace).endsWith('build-premise'));
        assert.ok(JSON.stringify(premise.messages ?? premise).includes(JSON.stringify(idea.split('\n')[0]).slice(1, -1)), 'the drawn idea reaches the writer');
        assert.ok(!JSON.stringify(await ok(server, 'GET', `/builds/${build.id}`)).includes(idea.split('\n')[0]), 'but not the player');
        assert.deepEqual(await versions(server, build.id), [], 'an empty build needs no version');
        const run = await beginBuild(server, build.id);
        assert.ok(openRun(server, run).state.kamige);
    });

    it('replaces a surprise nobody kept or played, and no other', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const one = (await surprise(server)).build.id;
        const two = (await surprise(server)).build.id;
        const ids = async () => (await listed(server, 'kamige')).map(build => build.id).sort();
        assert.deepEqual(await ids(), [two], `${one} was not kept`);
        const kept = await ok(server, 'POST', `/builds/${two}/keep`, {});
        assert.equal(kept.build.loose, undefined);
        const three = (await surprise(server)).build.id;
        await finishWriting(server, three);
        await beginBuild(server, three);
        const four = (await surprise(server)).build.id;
        assert.deepEqual(await ids(), [two, three, four].sort());
        assert.deepEqual((await listed(server, 'kamige')).filter(build => build.loose).map(build => build.id), [four]);
        assert.equal((await call(server, 'POST', `/builds/${(await make(server, 'kneading-you')).id}/keep`, {})).status, 409);
    });

    it('follows the genre, the focus and the wish that were picked', async t => {
        const server = await startServer(t);
        const { build } = await surprise(server, { text: 'A lighthouse that answers letters.', genres: ['mystery'], kamige: { focus: 'romance', script: 'ahead' } });
        assert.deepEqual([build.brief.text, build.brief.genres, build.brief.kamige.focus, build.brief.kamige.script], ['A lighthouse that answers letters.', ['mystery'], 'romance', 'ahead']);
    });
});

describe('Copies of a build', () => {
    it('opens a kept surprise in a copy and leaves the sealed one as it is', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const { id } = (await surprise(server)).build;
        await finishWriting(server, id);
        await ok(server, 'POST', `/builds/${id}/keep`, {});
        const before = bytes(server, id);
        const { build } = await ok(server, 'POST', `/builds/${id}/copy`, { open: true });
        assert.deepEqual([build.sealed, build.kind, build.origin.kind], [false, 'kamige', 'mine']);
        for (const [part, { value }] of Object.entries(stored(server, id).parts)) assert.deepEqual(stored(server, build.id).parts[part].value, value, part);
        assert.equal(bytes(server, id), before);
        assert.equal((await call(server, 'POST', `/builds/${build.id}/copy`, { open: true })).status, 409, 'an open one has nothing to unseal');
        await beginBuild(server, build.id);
    });

    it('makes a kamige from a campaign, seen only in Kamige Maker, with the campaign build unchanged', async t => {
        const server = await startServer(t);
        const { id } = await writtenCampaign(server);
        const source = stored(server, id);
        const before = bytes(server, id);
        const made = await ok(server, 'POST', `/builds/${id}/copy`, { as: 'kamige' });
        assert.deepEqual([made.build.kind, made.build.sealed], ['kamige', false]);
        assert.equal(bytes(server, id), before, 'the campaign build is byte for byte as it was');
        assert.deepEqual([(await listed(server, 'campaign')).map(build => build.id), (await listed(server, 'kamige')).map(build => build.id)], [[id], [made.build.id]]);
        const copy = stored(server, made.build.id);
        for (const part of ['premise', 'places', 'cast', 'bible']) assert.equal(copy.parts[part].status, source.parts[part].status, part);
        assert.equal(copy.parts.premise.value.title ?? copy.title, source.parts.premise.value.title ?? copy.title);
        assert.equal(copy.parts.keepsakes.status, 'empty');
        assert.equal((await call(server, 'POST', `/builds/${made.build.id}/copy`, { as: 'kamige' })).status, 409);
        assert.equal((await call(server, 'POST', `/builds/${id}/copy`, { as: 'novel' })).status, 400);
    });

    it('can be finished and played when the campaign was set in a world of its own', async t => {
        const server = await startServer(t);
        const { id } = await writtenCampaign(server, { parts: { ...PART_VALUES, premise: { ...PART_VALUES.premise, genre: 'open-table', secondaryGenre: null, intensity: null } } });
        writeAnything(server);
        const { build } = await ok(server, 'POST', `/builds/${id}/copy`, { as: 'kamige' });
        const { done } = await finishWriting(server, build.id);
        assert.deepEqual([done.status, done.result?.failed], ['completed', []], JSON.stringify(done));
        await beginBuild(server, build.id);
        assert.equal(stored(server, build.id).plays.length, 1);
        assert.equal(stored(server, id).plays.length, 0, 'the campaign build was never played');
    });

    it('makes a sealed kamige from a sealed campaign', async t => {
        const server = await startServer(t);
        const { id } = await writtenCampaign(server, { sealed: true });
        const made = await ok(server, 'POST', `/builds/${id}/copy`, { as: 'kamige' });
        assert.equal(made.build.sealed, true);
        assert.equal(made.build.parts?.cast?.value, undefined);
    });
});
