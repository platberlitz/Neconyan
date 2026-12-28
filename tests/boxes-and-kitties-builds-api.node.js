import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

import { setConfigFilePath } from '../src/util.js';
import { router, useBodyParsers } from '../src/endpoints/boxes-and-kitties.js';
import { BUILD_ROUTE_TABLE, router as buildsRouter } from '../src/endpoints/boxes-and-kitties-builds.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { BUILD_CHANGED_MESSAGE, BUILD_LIMITS, NEWER_BUILD_NOTICE, PART_IDS } from '../src/boxes-and-kitties/builder/model.js';
import { DROPPED_NOTICE, NEEDS_LOOK_NOTICE } from '../src/boxes-and-kitties/builder/transfer.js';
import { createBuild, readBuild } from '../src/boxes-and-kitties/store/builds.js';
import { buildPath, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { AT, completeBuild } from './boxes-and-kitties-build-fixture.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

async function startServer(t, { withAccount = true } = {}) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-builds-api-'));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    const app = express();
    // The same body parsers as the server, so the larger build limit is exercised.
    useBodyParsers(app);
    app.use((request, _response, next) => {
        if (withAccount) request.user = { profile: { handle: 'default-user' }, directories: { root: accountRoot } };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const url = `http://127.0.0.1:${server.address().port}/api/boxes-and-kitties`;
    t.after(async () => {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        await testing.idle();
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { base, accountRoot, root: featureRoot(accountRoot), url };
}

async function call(url, method, pathname, body) {
    const response = await fetch(url + pathname, {
        method,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = response.headers.get('content-type') || '';
    const data = type.includes('json') ? await response.json() : await response.text();
    return { status: response.status, data, headers: response.headers };
}

function expectError(result, status, code) {
    assert.equal(result.status, status, JSON.stringify(result.data));
    assert.equal(result.data.error, code, JSON.stringify(result.data));
    assert.equal(typeof result.data.message, 'string');
}

/** A complete build already in the store. */
async function storedBuild(server, { sealed = false, title = 'Crown Rebuilt' } = {}) {
    const complete = completeBuild();
    const interview = { rounds: [{ id: 'round-1', questions: [{ id: 'q-1', plain: 'Who rules the valley?', answer: '' }] }] };
    return createBuild(server.root, { title, sealed, brief: { text: 'A thistle crown, stolen.' }, interview, parts: complete.parts }, { at: AT, seed: 'fixture-seed' });
}

test('the builds router exposes exactly the reviewed route table', () => {
    const routes = buildsRouter.stack
        .filter(layer => layer.route)
        .flatMap(layer => Object.keys(layer.route.methods).map(method => `${method.toUpperCase()} ${layer.route.path}`))
        .sort();
    assert.deepEqual(routes, [...BUILD_ROUTE_TABLE].sort());
    assert.deepEqual([...BUILD_ROUTE_TABLE].sort(), [
        'DELETE /:id',
        'DELETE /:id/proposals/:proposalId',
        'DELETE /:id/versions/:n',
        'GET /',
        'GET /:id',
        'GET /:id/export',
        'GET /:id/job',
        'GET /:id/source',
        'GET /:id/versions',
        'GET /card-source',
        'POST /',
        'POST /:id/copy',
        'POST /:id/estimate',
        'POST /:id/frame',
        'POST /:id/keep',
        'POST /:id/proposals/:proposalId/accept',
        'POST /:id/run',
        'POST /:id/versions',
        'POST /:id/versions/:n/restore',
        'POST /from-campaign/:campaignId',
        'POST /from-card',
        'POST /from-draft/:draftId',
        'POST /import',
        'PUT /:id',
    ]);
    assert.ok(router.stack.some(layer => !layer.route && layer.handle === buildsRouter), 'mounted under the Boxes & Kitties router');
});

test('builds need an account', async t => {
    const server = await startServer(t, { withAccount: false });
    expectError(await call(server.url, 'GET', '/builds'), 401, 'no_account');
    expectError(await call(server.url, 'POST', '/builds', {}), 401, 'no_account');
});

test('create, read, list, save and delete over HTTP', async t => {
    const server = await startServer(t);
    const empty = await call(server.url, 'GET', '/builds');
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.data, { builds: [], limits: { ...BUILD_LIMITS } });

    const made = await call(server.url, 'POST', '/builds', { title: 'The Salt Road', brief: { text: 'Smugglers on a frozen coast.', genres: ['high-fantasy'] } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const { id, revision } = made.data.build;
    assert.match(id, /^[a-z2-7]{20}$/);
    assert.equal(revision, 1);
    assert.equal(made.data.progress.label, 'Brief only');

    const listed = await call(server.url, 'GET', '/builds');
    assert.deepEqual(listed.data.builds.map(card => [card.id, card.title]), [[id, 'The Salt Road']]);

    const saved = await call(server.url, 'PUT', `/builds/${id}`, {
        revision,
        saveId: 'save-1',
        parts: {
            premise: { value: { title: 'The Salt Road', genre: 'high-fantasy', objective: 'Deliver the letter.' } },
            cast: { value: [{ name: 'Mira', role: 'pilot', secret: 'Owes the excise men.' }], locked: true },
        },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.build.revision, 2);
    assert.equal(saved.data.build.parts.premise.status, 'edited');
    assert.deepEqual(saved.data.build.parts.premise.by, { kind: 'player', label: '' });
    assert.equal(saved.data.build.parts.cast.locked, true);
    assert.match(saved.data.build.parts.cast.basis, /^[a-f0-9]{64}$/, 'a player edit records what it was written against');

    // A re-sent save with the same saveId returns the saved build instead of failing.
    const resent = await call(server.url, 'PUT', `/builds/${id}`, { revision, saveId: 'save-1', parts: { premise: { value: { title: 'Other' } } } });
    assert.equal(resent.status, 200);
    assert.equal(resent.data.build.revision, 2);

    // Changing the premise makes the cast need another look; nothing is rewritten.
    const changed = await call(server.url, 'PUT', `/builds/${id}`, { revision: 2, parts: { premise: { value: { ...saved.data.build.parts.premise.value, objective: 'Burn the letter.' } } } });
    assert.equal(changed.status, 200, JSON.stringify(changed.data));
    assert.equal(changed.data.build.parts.cast.status, 'stale');
    assert.deepEqual(changed.data.build.parts.cast.value, saved.data.build.parts.cast.value);

    // A locked part refuses new words until it is unlocked in the same save or an earlier one.
    expectError(await call(server.url, 'PUT', `/builds/${id}`, { revision: 3, parts: { cast: { value: [{ name: 'Someone' }] } } }), 409, 'part_locked');
    const unlocked = await call(server.url, 'PUT', `/builds/${id}`, { revision: 3, parts: { cast: { locked: false, value: [{ name: 'Mira', role: 'pilot', secret: 'Owes the harbourmaster.' }] } } });
    assert.equal(unlocked.status, 200, JSON.stringify(unlocked.data));
    assert.equal(unlocked.data.build.parts.cast.status, 'edited', 'typing over a part that needed another look clears it');

    const read = await call(server.url, 'GET', `/builds/${id}`);
    assert.equal(read.status, 200);
    assert.equal(read.data.readOnly, false);
    assert.equal(read.data.build.revision, 4);

    const removed = await call(server.url, 'DELETE', `/builds/${id}`);
    assert.deepEqual(removed.data, { id, removed: true });
    expectError(await call(server.url, 'GET', `/builds/${id}`), 404, 'unknown_build');
    expectError(await call(server.url, 'DELETE', `/builds/${id}`), 404, 'unknown_build');
});

test('a stale revision is refused with the build changed message and the current revision', async t => {
    const server = await startServer(t);
    const made = (await call(server.url, 'POST', '/builds', { title: 'Two screens' })).data.build;
    assert.equal((await call(server.url, 'PUT', `/builds/${made.id}`, { revision: 1, title: 'First screen' })).status, 200);
    const late = await call(server.url, 'PUT', `/builds/${made.id}`, { revision: 1, title: 'Second screen' });
    expectError(late, 409, 'build_changed');
    assert.equal(late.data.message, BUILD_CHANGED_MESSAGE);
    assert.equal(late.data.message, 'This build changed on another screen. Reload it and try again.');
    assert.equal(late.data.revision, 2);
    assert.equal(readBuild(server.root, made.id).build.title, 'First screen');
});

test('bodies are closed and checked', async t => {
    const server = await startServer(t);
    const made = (await call(server.url, 'POST', '/builds', {})).data.build;
    expectError(await call(server.url, 'POST', '/builds', { title: 'x', world: {} }), 400, 'unknown_field');
    expectError(await call(server.url, 'POST', '/builds', { origin: 'campaign' }), 400, 'bad_origin');
    expectError(await call(server.url, 'POST', '/builds', { scenarioId: '../scenarios' }), 400, 'bad_scenario');
    expectError(await call(server.url, 'POST', '/builds', { scenarioId: 'crown-of-thistles', origin: 'mine' }), 400, 'bad_request');
    expectError(await call(server.url, 'PUT', `/builds/${made.id}`, { title: 'No revision' }), 400, 'bad_revision');
    expectError(await call(server.url, 'PUT', `/builds/${made.id}`, { revision: '1' }), 400, 'bad_revision');
    expectError(await call(server.url, 'PUT', `/builds/${made.id}`, { revision: 1, plays: [] }), 400, 'unknown_field');
    expectError(await call(server.url, 'PUT', `/builds/${made.id}`, { revision: 1, parts: { factions: { value: [] } } }), 400, 'bad_part');
    expectError(await call(server.url, 'PUT', `/builds/${made.id}`, { revision: 1, parts: { cast: { value: [], status: 'drafted' } } }), 400, 'bad_part');
    expectError(await call(server.url, 'POST', `/builds/${made.id}/copy`, { title: 'x' }), 400, 'unknown_field');
    expectError(await call(server.url, 'POST', `/builds/${made.id}/versions/1/restore`, {}), 400, 'bad_revision');
    expectError(await call(server.url, 'GET', '/builds?all=1'), 400, 'unknown_field');
});

test('a build from a scenario starts with its premise, and a bundled one with its whole world, sealed', async t => {
    const server = await startServer(t);
    // 'Build out' of a bundled adventure copies its whole world (milestone M10) and keeps it sealed until asked.
    const made = await call(server.url, 'POST', '/builds', { scenarioId: 'crown-of-thistles' });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const build = made.data.build;
    assert.deepEqual(build.origin, { kind: 'scenario' });
    assert.equal(build.sealed, true);
    assert.equal(build.parts.premise.status, 'drafted');
    assert.equal(build.parts.premise.value.genre, 'high-fantasy');
    assert.equal(build.parts.core.status, 'drafted', 'the world comes with the scenario');
    const open = (await call(server.url, 'POST', '/builds', { scenarioId: 'crown-of-thistles', sealed: false })).data.build;
    assert.equal(open.origin.scenarioId, 'crown-of-thistles');
    assert.ok(open.parts.premise.value.objective);
    assert.ok(open.parts.core.value.digest);
    expectError(await call(server.url, 'POST', '/builds', { scenarioId: 'no-such-tale' }), 404, 'unknown_scenario');
    const surprise = await call(server.url, 'POST', '/builds', { origin: 'surprise', brief: { text: 'Genshin, but cosier.' }, setup: { lore: { books: ['Teyvat'] } } });
    assert.equal(surprise.status, 201);
    assert.deepEqual(surprise.data.build.origin, { kind: 'surprise' });
    assert.deepEqual(surprise.data.build.setup.lore.books, ['Teyvat']);
});

test('limits: 40 builds, an 8,000-character brief and 2 MiB per build', async t => {
    const server = await startServer(t);
    const brief = await call(server.url, 'POST', '/builds', { brief: { text: 'x'.repeat(BUILD_LIMITS.brief + 1) } });
    expectError(brief, 413, 'brief_too_long');
    assert.match(brief.data.message, /8,000 characters/);

    const made = (await call(server.url, 'POST', '/builds', { brief: { text: 'x'.repeat(BUILD_LIMITS.brief) } })).data.build;
    const story = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`note${i}`, 'y'.repeat(20000)]));
    const large = await call(server.url, 'PUT', `/builds/${made.id}`, { revision: 1, setup: { story } });
    expectError(large, 413, 'build_too_large');
    assert.equal(readBuild(server.root, made.id).build.revision, 1, 'nothing was written');

    for (let i = 1; i < BUILD_LIMITS.builds; i += 1) await createBuild(server.root, { title: `Build ${i}` }, { at: AT });
    const full = await call(server.url, 'POST', '/builds', { title: 'One too many' });
    expectError(full, 409, 'build_limit');
    assert.match(full.data.message, /40 campaign builds/);
    expectError(await call(server.url, 'POST', `/builds/${made.id}/copy`, {}), 409, 'build_limit');
    expectError(await call(server.url, 'POST', '/builds/import', { schema: 'bk.build-file/1', title: 'Imported' }), 409, 'build_limit');
    assert.equal((await call(server.url, 'GET', '/builds')).data.builds.length, BUILD_LIMITS.builds);
});

test('duplicate makes a copy with a new id, the same seed and parts, and no versions or plays', async t => {
    const server = await startServer(t);
    const source = await storedBuild(server);
    assert.equal((await call(server.url, 'POST', `/builds/${source.id}/versions`, { name: 'Kept' })).status, 201);
    const copy = await call(server.url, 'POST', `/builds/${source.id}/copy`, {});
    assert.equal(copy.status, 201, JSON.stringify(copy.data));
    const build = copy.data.build;
    assert.notEqual(build.id, source.id);
    assert.equal(build.title, 'Crown Rebuilt (copy)');
    assert.equal(build.seed, source.seed);
    assert.equal(build.revision, 1);
    assert.deepEqual(build.origin, { kind: 'mine', buildId: source.id });
    for (const part of PART_IDS) assert.deepEqual(build.parts[part], source.parts[part], part);
    assert.deepEqual(build.plays, []);
    assert.deepEqual((await call(server.url, 'GET', `/builds/${build.id}/versions`)).data.versions, []);
    const long = await createBuild(server.root, { title: 'T'.repeat(80) }, { at: AT });
    const longCopy = await call(server.url, 'POST', `/builds/${long.id}/copy`, {});
    assert.equal(longCopy.data.build.title.length, 80);
    assert.ok(longCopy.data.build.title.endsWith(' (copy)'));
});

test('versions: save, list, restore with an undo snapshot, delete, and the cap of 20', async t => {
    const server = await startServer(t);
    const made = (await call(server.url, 'POST', '/builds', { title: 'Versioned' })).data.build;
    const first = await call(server.url, 'POST', `/builds/${made.id}/versions`, { name: 'Before the change' });
    assert.equal(first.status, 201, JSON.stringify(first.data));
    assert.equal(first.data.version.n, 1);
    assert.equal(first.data.limit, 20);
    await call(server.url, 'PUT', `/builds/${made.id}`, { revision: 1, title: 'Changed' });

    expectError(await call(server.url, 'POST', `/builds/${made.id}/versions/1/restore`, { revision: 1 }), 409, 'build_changed');
    const restored = await call(server.url, 'POST', `/builds/${made.id}/versions/1/restore`, { revision: 2 });
    assert.equal(restored.status, 200, JSON.stringify(restored.data));
    assert.equal(restored.data.build.title, 'Versioned');
    assert.equal(restored.data.build.revision, 3);
    assert.equal(restored.data.snapshot.name, 'Before restoring Before the change');
    const listed = (await call(server.url, 'GET', `/builds/${made.id}/versions`)).data;
    assert.deepEqual(listed.versions.map(version => version.n), [1, 2]);
    expectError(await call(server.url, 'POST', `/builds/${made.id}/versions/9/restore`, { revision: 3 }), 404, 'unknown_version');

    for (let i = 3; i <= BUILD_LIMITS.versions; i += 1) assert.equal((await call(server.url, 'POST', `/builds/${made.id}/versions`, {})).status, 201);
    const full = await call(server.url, 'POST', `/builds/${made.id}/versions`, { name: 'One more' });
    expectError(full, 409, 'version_limit');
    expectError(await call(server.url, 'POST', `/builds/${made.id}/versions/1/restore`, { revision: 3 }), 409, 'version_limit');
    assert.equal((await call(server.url, 'GET', `/builds/${made.id}/versions`)).data.versions.length, 20, 'nothing is dropped');

    assert.deepEqual((await call(server.url, 'DELETE', `/builds/${made.id}/versions/2`)).data, { n: 2, removed: true });
    expectError(await call(server.url, 'DELETE', `/builds/${made.id}/versions/2`), 404, 'unknown_version');
    assert.equal((await call(server.url, 'POST', `/builds/${made.id}/versions`, {})).status, 201);
});

test('export and import round trip over HTTP, with unknown fields reported and an invalid part flagged', async t => {
    const server = await startServer(t);
    const source = await storedBuild(server);
    const exported = await call(server.url, 'GET', `/builds/${source.id}/export`);
    assert.equal(exported.status, 200);
    assert.equal(exported.headers.get('content-disposition'), 'attachment; filename="crown-rebuilt.bk-build.json"');
    assert.equal(exported.data.schema, 'bk.build-file/2');

    const clean = await call(server.url, 'POST', '/builds/import', exported.data);
    assert.equal(clean.status, 201, JSON.stringify(clean.data));
    assert.deepEqual(clean.data.notices, []);
    assert.deepEqual(clean.data.invalid, []);
    for (const part of PART_IDS) assert.deepEqual(clean.data.build.parts[part].value, source.parts[part].value, part);

    const odd = structuredClone(exported.data);
    odd.madeWith = 'A newer screen';
    odd.parts.places.author = 'Someone';
    odd.parts.loot.value = odd.parts.loot.value.slice(2);
    const flagged = await call(server.url, 'POST', '/builds/import', odd);
    assert.equal(flagged.status, 201, JSON.stringify(flagged.data));
    assert.deepEqual(flagged.data.notices, [DROPPED_NOTICE, NEEDS_LOOK_NOTICE]);
    assert.ok(flagged.data.advisories.includes('file.madeWith:dropped'));
    assert.deepEqual(flagged.data.invalid, ['loot']);
    assert.equal(flagged.data.build.parts.loot.status, 'stale');
    assert.equal(flagged.data.build.parts.places.status, 'drafted');

    expectError(await call(server.url, 'POST', '/builds/import', [exported.data]), 400, 'bad_build_file');
    expectError(await call(server.url, 'POST', '/builds/import', { schema: 'bk.build-file/7' }), 409, 'build_file_newer');
    assert.equal((await call(server.url, 'GET', '/builds')).data.builds.length, 3);
});

test('scenario files keep importing as scenarios', async t => {
    const server = await startServer(t);
    const scenario = await call(server.url, 'GET', '/scenarios/crown-of-thistles/export');
    assert.equal(scenario.status, 200, JSON.stringify(scenario.data));
    const asScenario = await call(server.url, 'POST', '/scenarios/import', scenario.data);
    assert.equal(asScenario.status, 201, JSON.stringify(asScenario.data));
    expectError(await call(server.url, 'POST', '/builds/import', scenario.data), 400, 'scenario_file');
    assert.equal((await call(server.url, 'GET', '/builds')).data.builds.length, 0);
});

test('a build from a newer version opens read-only and is never changed', async t => {
    const server = await startServer(t);
    const made = await storedBuild(server);
    const file = buildPath(server.root, made.id);
    const newer = { ...JSON.parse(fs.readFileSync(file, 'utf8')), schema: 'bk.build/3', title: 'From the future', hologram: true };
    fs.writeFileSync(file, JSON.stringify(newer));
    const bytes = fs.readFileSync(file);

    const read = await call(server.url, 'GET', `/builds/${made.id}`);
    assert.equal(read.status, 200);
    assert.equal(read.data.readOnly, true);
    assert.equal(read.data.notice, NEWER_BUILD_NOTICE);
    assert.equal(read.data.build.title, 'From the future');
    const card = (await call(server.url, 'GET', '/builds')).data.builds[0];
    assert.equal(card.readOnly, true);
    assert.equal(card.notice, NEWER_BUILD_NOTICE);

    expectError(await call(server.url, 'PUT', `/builds/${made.id}`, { revision: 1, title: 'Mine now' }), 409, 'build_newer');
    expectError(await call(server.url, 'DELETE', `/builds/${made.id}`), 409, 'build_newer');
    expectError(await call(server.url, 'POST', `/builds/${made.id}/copy`, {}), 409, 'build_newer');
    expectError(await call(server.url, 'GET', `/builds/${made.id}/export`), 409, 'build_newer');
    expectError(await call(server.url, 'POST', `/builds/${made.id}/versions`, {}), 409, 'build_newer');
    assert.deepEqual(fs.readFileSync(file), bytes, 'the file is untouched');

    // A sealed build from a newer version shows its title only.
    fs.writeFileSync(file, JSON.stringify({ ...newer, sealed: true }));
    const sealed = await call(server.url, 'GET', `/builds/${made.id}`);
    assert.deepEqual(Object.keys(sealed.data.build).sort(), ['id', 'schema', 'sealed', 'title']);
});

test('a sealed build shows no secret words and takes only the brief, answers and setup', async t => {
    const server = await startServer(t);
    const made = await storedBuild(server, { sealed: true });
    const read = await call(server.url, 'GET', `/builds/${made.id}`);
    assert.equal(read.status, 200);
    const text = JSON.stringify(read.data);
    assert.equal(text.includes(made.parts.core.value.digest), false);
    assert.equal(text.includes(made.parts.cast.value[0].secret), false);
    assert.deepEqual(Object.keys(read.data.build.parts.premise.value).sort(), ['genre', 'length', 'pitch', 'title']);
    expectError(await call(server.url, 'PUT', `/builds/${made.id}`, { revision: 1, parts: { core: { locked: true } } }), 409, 'sealed_scenario');
    expectError(await call(server.url, 'PUT', `/builds/${made.id}`, { revision: 1, title: 'Peek' }), 409, 'sealed_scenario');
    const saved = await call(server.url, 'PUT', `/builds/${made.id}`, { revision: 1, brief: { text: 'Cosier, please.' }, setup: { tier: 'alley-cat' } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.build.brief.text, 'Cosier, please.');
    assert.equal(JSON.stringify(saved.data).includes(made.parts.core.value.digest), false);
    assert.deepEqual(readBuild(server.root, made.id).build.parts, made.parts, 'the sealed words are unchanged');
    // Answers are taken; the question itself is not the screen's to change.
    const answered = await call(server.url, 'PUT', `/builds/${made.id}`, {
        revision: 2,
        interview: { rounds: [{ id: 'round-1', questions: [{ id: 'q-1', plain: 'Changed question?', answer: 'The regent, for now.' }, { id: 'q-9', answer: 'Invented' }] }] },
    });
    assert.equal(answered.status, 200, JSON.stringify(answered.data));
    assert.deepEqual(answered.data.build.interview.rounds[0].questions.map(q => [q.id, q.plain, q.answer]), [['q-1', 'Who rules the valley?', 'The regent, for now.']]);
    const copy = await call(server.url, 'POST', `/builds/${made.id}/copy`, {});
    assert.equal(copy.data.build.sealed, true);
    assert.equal(JSON.stringify(copy.data).includes(made.parts.core.value.digest), false);
});

test('bad ids and path tricks are refused before any file is read', async t => {
    const server = await startServer(t);
    const made = (await call(server.url, 'POST', '/builds', {})).data.build;
    // A bare '..' or '%2E%2E' segment is folded away by the URL parser before it is sent, so it never names a build.
    for (const id of ['..%2F..%2Fsettings.json', '..%2Fbuilds', '%2E%2E%2Fsecret', 'ABCDEFGHIJKLMNOPQRST', 'abc', `${made.id}x`]) {
        expectError(await call(server.url, 'GET', `/builds/${id}`), 400, 'bad_id');
        expectError(await call(server.url, 'PUT', `/builds/${id}`, { revision: 1 }), 400, 'bad_id');
        expectError(await call(server.url, 'DELETE', `/builds/${id}`), 400, 'bad_id');
    }
    for (const n of ['0', '-1', '1.5', '..%2F..%2Fbuild', '1234567']) {
        expectError(await call(server.url, 'POST', `/builds/${made.id}/versions/${n}/restore`, { revision: 1 }), 400, 'bad_version');
        expectError(await call(server.url, 'DELETE', `/builds/${made.id}/versions/${n}`), 400, 'bad_version');
    }
    expectError(await call(server.url, 'GET', '/builds/bcdefghijklmnopqrsta'), 404, 'unknown_build');
    assert.equal(fs.existsSync(path.join(server.accountRoot, 'settings.json')), false);
    assert.deepEqual(fs.readdirSync(path.join(server.root, 'builds')), [made.id]);
});

test('suggestions: Use suggestion and Discard are checked like every other route', async t => {
    const server = await startServer(t);
    const made = await storedBuild(server);
    expectError(await call(server.url, 'POST', `/builds/${made.id}/proposals/Not_Valid!/accept`, {}), 400, 'bad_proposal');
    expectError(await call(server.url, 'POST', `/builds/${made.id}/proposals/facts-1/accept`, { confirm: true }), 400, 'unknown_field');
    expectError(await call(server.url, 'POST', `/builds/${made.id}/proposals/facts-1/accept`, { confirmStale: 'yes' }), 400, 'bad_confirm');
    expectError(await call(server.url, 'POST', `/builds/${made.id}/proposals/facts-1/accept`, { revision: 0 }), 400, 'bad_revision');
    expectError(await call(server.url, 'POST', `/builds/${made.id}/proposals/facts-1/accept`, {}), 404, 'unknown_proposal');
    expectError(await call(server.url, 'DELETE', `/builds/${made.id}/proposals/facts-1`), 404, 'unknown_proposal');
    expectError(await call(server.url, 'POST', `/builds/${made.id}/proposals/facts-1/accept`, { revision: made.revision + 5 }), 409, 'build_changed');
    const sealed = await storedBuild(server, { sealed: true, title: 'Sealed' });
    expectError(await call(server.url, 'POST', `/builds/${sealed.id}/proposals/facts-1/accept`, {}), 409, 'sealed_scenario');
    // A revision says what should change, in words or with a chip from the list.
    expectError(await call(server.url, 'POST', `/builds/${made.id}/estimate`, { action: 'revise', parts: ['facts'], chip: 'louder' }), 400, 'bad_chip');
    expectError(await call(server.url, 'POST', `/builds/${made.id}/estimate`, { action: 'revise', parts: ['facts'], instruction: 'x'.repeat(2001) }), 400, 'bad_instruction');
    const fine = await call(server.url, 'POST', `/builds/${made.id}/estimate`, { action: 'revise', parts: ['facts'], instruction: 'Darker.' });
    assert.equal(fine.status, 200, JSON.stringify(fine.data));
    assert.equal((await readBuild(server.root, made.id)).build.revision, made.revision, 'an estimate writes nothing');
});
