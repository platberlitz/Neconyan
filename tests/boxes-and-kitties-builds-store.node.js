import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    BUILD_LIMITS,
    BUILD_MIGRATIONS,
    BUILD_SCHEMA_MAJOR,
    CHATROOM_DEFAULT,
    LEVELS_DEFAULT,
    LOCKED_PART_MESSAGE,
    NEWER_BUILD_NOTICE,
    PART_IDS,
    acceptProposal,
    buildProgress,
    discardProposal,
    jobMayWrite,
    makeProposal,
    migrateBuild,
    newBuild,
    sanitiseBuild,
    setLock,
    setPart,
} from '../src/boxes-and-kitties/builder/model.js';
import {
    createBuild,
    deleteBuildVersion,
    listBuildIds,
    listBuildVersions,
    listBuilds,
    readBuild,
    readBuildVersion,
    removeBuild,
    restoreBuildVersion,
    saveBuildVersion,
    updateBuild,
    writeBuild,
} from '../src/boxes-and-kitties/store/builds.js';
import { buildDir, buildPath, buildVersionPath, buildWorldPath, featureRoot } from '../src/boxes-and-kitties/store/paths.js';

const AT = '2026-12-21T10:00:00.000Z';
const FIXTURE_V1 = new URL('./fixtures/boxes-and-kitties/build-v1.json', import.meta.url);

function makeRoot(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-builds-'));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    return featureRoot(path.join(base, 'default-user'));
}

async function rejectsWith(promise, code, message) {
    await assert.rejects(promise, error => {
        assert.equal(error.code, code);
        if (message) assert.equal(error.message, message);
        return true;
    });
}

test('build paths stay inside the builds folder and check their ids', t => {
    const root = makeRoot(t);
    const id = 'abcdefghijklmnopqrst';
    assert.equal(buildDir(root, id), path.join(root, 'builds', id));
    assert.equal(buildPath(root, id), path.join(root, 'builds', id, 'build.json'));
    assert.equal(buildVersionPath(root, id, 3), path.join(root, 'builds', id, 'versions', '3.json'));
    assert.equal(buildWorldPath(root, id), path.join(root, 'builds', id, 'world.json'));
    assert.throws(() => buildDir(root, '../escape'), error => error.code === 'bad_id');
    assert.throws(() => buildVersionPath(root, id, 0), error => error.code === 'bad_version');
    assert.throws(() => buildVersionPath(root, id, 1.5), error => error.code === 'bad_version');
});

test('a missing builds folder reads as an empty list', t => {
    const root = makeRoot(t);
    assert.deepEqual(listBuildIds(root), []);
    assert.deepEqual(listBuilds(root), []);
    assert.equal(readBuild(root, 'abcdefghijklmnopqrst'), null);
});

test('a new build reserves the sheet, levelling and chatroom keys exactly', t => {
    const { build, errors } = newBuild({ id: 'abcdefghijklmnopqrst', seed: 'seed1', at: AT });
    assert.deepEqual(errors, []);
    assert.equal(build.schema, 'bk.build/2');
    assert.equal(build.setup.sheet, null);
    assert.deepEqual(build.setup.levels, { enabled: true, startLevel: 1, pace: 'standard' });
    assert.deepEqual(build.setup.chatroom, { enabled: false, style: 'in-world', extraCards: [] });
    assert.deepEqual(build.setup.invited, [], 'no imported names wait for a card');
    assert.deepEqual(LEVELS_DEFAULT, { enabled: true, startLevel: 1, pace: 'standard' });
    assert.deepEqual({ ...CHATROOM_DEFAULT, extraCards: [...CHATROOM_DEFAULT.extraCards] }, { enabled: false, style: 'in-world', extraCards: [] });
    assert.deepEqual(Object.keys(build.parts), PART_IDS);
    for (const part of PART_IDS) assert.equal(build.parts[part].status, 'empty', part);

    const checked = sanitiseBuild({
        ...build,
        setup: {
            levels: { enabled: false, startLevel: 9, pace: 'sprint' },
            chatroom: { enabled: true, style: 'reddit', extraCards: Array.from({ length: 14 }, (_, i) => ({ key: `card-${i}.png`, name: `Card ${i}` })) },
            sheet: { personaId: 'me.png', personaHash: 'a'.repeat(64), draftRevision: 2, sheet: { attributes: [5, 5, 5, 5, 5, 5, 5] } },
        },
    }).build;
    assert.deepEqual(checked.setup.levels, { enabled: false, startLevel: 1, pace: 'standard' });
    assert.equal(checked.setup.chatroom.style, 'reddit');
    assert.equal(checked.setup.chatroom.extraCards.length, 12);
    assert.deepEqual(checked.setup.sheet, { personaId: 'me.png', personaHash: 'a'.repeat(64), draftRevision: 2, sheet: { attributes: [5, 5, 5, 5, 5, 5, 5] } });
});

test('builds are created, read, listed, saved and deleted through the store', async t => {
    const root = makeRoot(t);
    const made = await createBuild(root, { title: 'The Salt Road', brief: { text: 'A smugglers\' coast in winter.' } }, { at: AT });
    assert.equal(made.revision, 1);
    assert.equal(made.createdAt, AT);
    assert.match(made.id, /^[a-z2-7]{20}$/);
    assert.ok(made.seed);
    assert.ok(fs.existsSync(buildPath(root, made.id)));

    const listed = listBuilds(root);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].title, 'The Salt Road');
    assert.equal(listed[0].progress.label, 'Brief only');
    assert.equal(listed[0].readOnly, false);

    const edited = setPart(made, 'premise', { title: 'The Salt Road', pitch: 'Bring the ferry home.', genre: 'open-table', objective: 'Get home.' }, { at: AT });
    const saved = await writeBuild(root, made.id, edited, { revision: 1, at: '2026-12-21T10:05:00.000Z', saveId: 'save-1' });
    assert.equal(saved.revision, 2);
    assert.equal(saved.createdAt, AT);
    assert.equal(saved.updatedAt, '2026-12-21T10:05:00.000Z');
    assert.equal(saved.parts.premise.status, 'edited');
    assert.equal(saved.parts.premise.value.pitch, 'Bring the ferry home.');
    assert.equal(readBuild(root, made.id).build.parts.premise.value.pitch, 'Bring the ferry home.');
    assert.match(listBuilds(root)[0].progress.label, /^In progress: 1 of 11 parts$/);

    // A keepalive re-send of the same save is not a conflict.
    const again = await writeBuild(root, made.id, edited, { revision: 1, saveId: 'save-1' });
    assert.equal(again.revision, 2);

    await removeBuild(root, made.id);
    assert.equal(fs.existsSync(buildDir(root, made.id)), false);
    assert.equal(readBuild(root, made.id), null);
    await rejectsWith(removeBuild(root, made.id), 'unknown_build');
});

test('a stale revision is refused with the build changed message', async t => {
    const root = makeRoot(t);
    const made = await createBuild(root, {}, { at: AT });
    await writeBuild(root, made.id, setPart(made, 'facts', ['One thing']), { revision: 1 });
    await rejectsWith(
        writeBuild(root, made.id, setPart(made, 'facts', ['Another thing']), { revision: 1 }),
        'build_changed',
        'This build changed on another screen. Reload it and try again.',
    );
    await rejectsWith(writeBuild(root, made.id, made, {}), 'bad_revision');
    assert.deepEqual(readBuild(root, made.id).build.parts.facts.value, ['One thing']);
});

test('writes to one build run one at a time under its lock', async t => {
    const root = makeRoot(t);
    const made = await createBuild(root, {}, { at: AT });
    const results = await Promise.allSettled([1, 2, 3].map(n => updateBuild(root, made.id, { revision: 1 }, async build => {
        await new Promise(resolve => setImmediate(resolve));
        return setPart(build, 'facts', [`Writer ${n}`]);
    })));
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.deepEqual(results.filter(result => result.status === 'rejected').map(result => result.reason.code), ['build_changed', 'build_changed']);
    assert.equal(readBuild(root, made.id).build.revision, 2);
    // A job appending a suggestion carries no revision and never conflicts.
    const appended = await updateBuild(root, made.id, {}, build => makeProposal(build, { id: 'p-1', part: 'cast', after: [{ name: 'Mira', role: 'pilot', secret: 'Owes the harbour.' }] }));
    assert.equal(appended.proposals.length, 1);
});

test('the limits are enforced with a message and nothing is dropped', async t => {
    const root = makeRoot(t);
    const first = await createBuild(root, { brief: { text: 'x'.repeat(BUILD_LIMITS.brief) } }, { at: AT });
    assert.equal(first.brief.text.length, 8000);
    await rejectsWith(
        writeBuild(root, first.id, { ...first, brief: { text: 'x'.repeat(BUILD_LIMITS.brief + 1) } }, { revision: 1 }),
        'brief_too_long',
        'The brief is longer than 8,000 characters. Shorten it, then save again.',
    );
    assert.equal(readBuild(root, first.id).build.brief.text.length, 8000);

    // 2 MiB per build record.
    const bible = Array.from({ length: 24 }, (_, i) => ({ id: `e-${i}`, title: `Entry ${i}`, kind: 'history', keys: [], text: 'y'.repeat(4000) }));
    let big = first;
    for (let i = 0; i < 30; i += 1) big = makeProposal(big, { id: `big-${i}`, part: 'bible', after: bible });
    await rejectsWith(writeBuild(root, first.id, big, { revision: 1 }), 'build_too_large');
    assert.equal(readBuild(root, first.id).build.proposals.length, 0);

    // 40 builds.
    for (let i = 1; i < BUILD_LIMITS.builds; i += 1) await createBuild(root, {}, { at: AT });
    assert.equal(listBuildIds(root).length, 40);
    await rejectsWith(createBuild(root, {}, { at: AT }), 'build_limit');
    assert.equal(listBuildIds(root).length, 40);
});

test('keepsakes are story notes: a bonus or a fifth keepsake is refused', async t => {
    const root = makeRoot(t);
    const made = await createBuild(root, {}, { at: AT });
    const withBonus = { ...made, parts: { ...made.parts, keepsakes: { ...made.parts.keepsakes, value: [{ owner: 'player', name: 'Lucky coin', about: 'From home.', bonus: { skill: 'luck', value: 5 } }] } } };
    await rejectsWith(writeBuild(root, made.id, withBonus, { revision: 1 }), 'keepsake_bonus');
    assert.throws(() => setPart(made, 'keepsakes', [{ owner: 'player', name: 'Coin', about: '', bonus: 5 }]), error => error.code === 'bad_part_value');
    const five = Array.from({ length: 5 }, (_, i) => ({ owner: 'player', name: `Keepsake ${i}`, about: 'A note.' }));
    await rejectsWith(writeBuild(root, made.id, { ...made, parts: { ...made.parts, keepsakes: { ...made.parts.keepsakes, value: five } } }, { revision: 1 }), 'too_many_keepsakes');
    const four = setPart(made, 'keepsakes', five.slice(0, 4).concat([{ owner: 'ally', name: 'Whistle', about: 'Tin.' }]));
    assert.equal((await writeBuild(root, made.id, four, { revision: 1 })).parts.keepsakes.value.length, 5);
});

test('versions are saved, listed, restored and deleted; restore snapshots the current state first', async t => {
    const root = makeRoot(t);
    let build = await createBuild(root, {}, { at: AT });
    build = await writeBuild(root, build.id, setPart(build, 'facts', ['First draft']), { revision: build.revision });
    const v1 = await saveBuildVersion(root, build.id, { name: 'First', at: '2026-12-21T11:00:00.000Z' });
    assert.deepEqual(v1, { n: 1, name: 'First', at: '2026-12-21T11:00:00.000Z', readOnly: false });
    const named = await saveBuildVersion(root, build.id, { at: '2026-12-21T11:01:00.000Z' });
    assert.equal(named.name, '2026-12-21 11:01 UTC');
    assert.equal(JSON.parse(fs.readFileSync(buildVersionPath(root, build.id, 1), 'utf8')).schema, 'bk.build-version/1');

    build = await updateBuild(root, build.id, { revision: build.revision }, next => ({ ...setPart(next, 'facts', ['Second draft']), plays: [{ campaignId: 'zyxwvutsrqponmlkjihg', version: 1, startedAt: AT }] }));
    const restored = await restoreBuildVersion(root, build.id, 1, { revision: build.revision, at: '2026-12-21T12:00:00.000Z' });
    assert.deepEqual(restored.build.parts.facts.value, ['First draft']);
    assert.equal(restored.build.revision, build.revision + 1);
    assert.equal(restored.build.plays.length, 1, 'the play history stays with the build');
    assert.equal(restored.snapshot.n, 3);
    assert.equal(restored.snapshot.name, 'Before restoring First');
    assert.deepEqual(readBuildVersion(root, build.id, 3).build.parts.facts.value, ['Second draft']);
    assert.deepEqual(listBuildVersions(root, build.id).map(entry => entry.n), [1, 2, 3]);

    await rejectsWith(restoreBuildVersion(root, build.id, 1, { revision: build.revision }), 'build_changed');
    await deleteBuildVersion(root, build.id, 2);
    assert.deepEqual(listBuildVersions(root, build.id).map(entry => entry.n), [1, 3]);
    await rejectsWith(deleteBuildVersion(root, build.id, 2), 'unknown_version');
    await rejectsWith(restoreBuildVersion(root, build.id, 2, { revision: restored.build.revision }), 'unknown_version');
});

test('at 20 versions the player is asked to delete one, for a save and for a restore', async t => {
    const root = makeRoot(t);
    const build = await createBuild(root, {}, { at: AT });
    for (let i = 0; i < BUILD_LIMITS.versions; i += 1) await saveBuildVersion(root, build.id, { name: `V${i + 1}`, at: AT });
    await rejectsWith(saveBuildVersion(root, build.id, { at: AT }), 'version_limit');
    await rejectsWith(restoreBuildVersion(root, build.id, 1, { revision: 1 }), 'version_limit');
    assert.equal(listBuildVersions(root, build.id).length, 20);
    assert.equal(readBuild(root, build.id).build.revision, 1);
});

test('a build from a newer version is listed read-only and never changed or deleted', async t => {
    const root = makeRoot(t);
    const id = 'mnopqrstuvwxyzabcdef';
    const future = { schema: 'bk.build/3', id, title: 'From the future', updatedAt: AT, parts: { premise: { value: { title: 'x' }, newThing: true } } };
    fs.mkdirSync(buildDir(root, id), { recursive: true });
    const text = `${JSON.stringify(future)}\n`;
    fs.writeFileSync(buildPath(root, id), text);

    const [card] = listBuilds(root);
    assert.equal(card.id, id);
    assert.equal(card.title, 'From the future');
    assert.equal(card.readOnly, true);
    assert.equal(card.notice, NEWER_BUILD_NOTICE);
    assert.equal(NEWER_BUILD_NOTICE, 'Made by a newer version of Neconyan');
    const found = readBuild(root, id);
    assert.equal(found.readOnly, true);
    assert.deepEqual(found.build, future);

    await rejectsWith(writeBuild(root, id, future, { revision: 1 }), 'build_newer');
    await rejectsWith(updateBuild(root, id, {}, value => value), 'build_newer');
    await rejectsWith(saveBuildVersion(root, id, { at: AT }), 'build_newer');
    await rejectsWith(removeBuild(root, id), 'build_newer');
    assert.equal(fs.readFileSync(buildPath(root, id), 'utf8'), text);
    // It still counts towards the 40 builds, so it is never pushed out.
    assert.deepEqual(listBuildIds(root), [id]);
});

test('a damaged build file is listed, not hidden, and can be deleted', async t => {
    const root = makeRoot(t);
    const id = 'bcdefghijklmnopqrstu';
    fs.mkdirSync(buildDir(root, id), { recursive: true });
    fs.writeFileSync(buildPath(root, id), '{ not json');
    const [card] = listBuilds(root);
    assert.equal(card.damaged, true);
    assert.equal(card.readOnly, true);
    await removeBuild(root, id);
    assert.deepEqual(listBuildIds(root), []);
});

test('migrateBuild has a route for every older version and reads the /1 fixture', async t => {
    for (let major = 1; major < BUILD_SCHEMA_MAJOR; major += 1) {
        assert.equal(typeof BUILD_MIGRATIONS[major], 'function', `a route from /${major}`);
    }
    const raw = JSON.parse(fs.readFileSync(FIXTURE_V1, 'utf8'));
    const migrated = migrateBuild(raw);
    assert.equal(migrated.ok, true);
    assert.equal(migrated.from, 1);
    const build = migrated.build;
    assert.equal(build.schema, 'bk.build/2');
    assert.equal(build.kind, 'campaign');
    assert.equal(build.revision, 7);
    assert.equal(build.title, 'The Salt Road');
    // Words come back exactly as written.
    assert.deepEqual(build.parts.premise.value, raw.parts.premise.value);
    assert.equal(build.parts.premise.locked, true);
    assert.deepEqual(build.parts.facts.value, raw.parts.facts.value);
    assert.deepEqual(build.interview.rounds[0].questions[0], raw.interview.rounds[0].questions[0]);
    // Keys added in the same schema version read as their defaults.
    assert.equal(build.setup.sheet, null);
    assert.deepEqual(build.setup.levels, { enabled: true, startLevel: 1, pace: 'standard' });
    assert.deepEqual(build.setup.chatroom, { enabled: false, style: 'in-world', extraCards: [] });
    assert.ok(migrated.advisories.includes('build.legacyNote:dropped'));
    assert.equal(build.parts.cast.status, 'empty');
    assert.equal(buildProgress(build).label, 'In progress: 2 of 11 parts');

    assert.deepEqual(migrateBuild({ schema: 'bk.scenario/1' }), { ok: false, readOnly: false, reason: 'bad_schema' });
    assert.equal(migrateBuild({ schema: 'bk.build/9' }).readOnly, true);

    // On disk it is read as is and rewritten only on the next save.
    const root = makeRoot(t);
    fs.mkdirSync(buildDir(root, raw.id), { recursive: true });
    const text = fs.readFileSync(FIXTURE_V1, 'utf8');
    fs.writeFileSync(buildPath(root, raw.id), text);
    assert.equal(readBuild(root, raw.id).build.revision, 7);
    assert.equal(fs.readFileSync(buildPath(root, raw.id), 'utf8'), text);
    const saved = await writeBuild(root, raw.id, readBuild(root, raw.id).build, { revision: 7 });
    assert.equal(saved.revision, 8);
    const onDisk = JSON.parse(fs.readFileSync(buildPath(root, raw.id), 'utf8'));
    assert.deepEqual(onDisk.setup.levels, LEVELS_DEFAULT);
    assert.equal('legacyNote' in onDisk, false);
});

test('locks, empty-only jobs and suggestions with a before-check', () => {
    let { build } = newBuild({ id: 'abcdefghijklmnopqrst', seed: 'seed', at: AT });
    assert.equal(jobMayWrite(build.parts.cast), true);
    build = setPart(build, 'cast', [{ name: 'Mira', role: 'pilot', secret: 'Owes the harbour.' }], { by: { kind: 'model', label: 'Mock' }, at: AT });
    assert.equal(build.parts.cast.status, 'drafted');
    assert.equal(jobMayWrite(build.parts.cast), false, 'Write the campaign fills empty parts only');

    // A suggestion, then a hand edit while it was being written.
    build = makeProposal(build, { id: 'p-1', part: 'cast', after: [{ name: 'Mira Vane', role: 'pilot', secret: 'Owes the harbour.' }], coverage: 'Gave Mira a surname.', by: { kind: 'model', label: 'Mock' }, at: AT });
    assert.equal(build.proposals[0].stale, false);
    build = setPart(build, 'cast', [{ name: 'Mira', role: 'ferry pilot', secret: 'Owes the harbour.' }]);
    assert.equal(build.parts.cast.status, 'edited');
    assert.equal(build.proposals[0].stale, true);
    assert.equal(build.parts.cast.value[0].role, 'ferry pilot', 'the suggestion replaced nothing');
    assert.throws(() => acceptProposal(build, 'p-1'), error => error.code === 'suggestion_stale');
    const accepted = acceptProposal(build, 'p-1', { confirmStale: true, at: AT });
    assert.equal(accepted.parts.cast.value[0].name, 'Mira Vane');
    assert.equal(accepted.parts.cast.status, 'drafted');
    assert.equal(accepted.proposals.length, 0);

    // Locked parts reject suggestions and edits.
    const locked = setLock(build, 'cast', true);
    assert.equal(jobMayWrite(locked.parts.cast), false);
    assert.throws(() => acceptProposal(locked, 'p-1', { confirmStale: true }), error => error.code === 'part_locked' && error.message === LOCKED_PART_MESSAGE);
    assert.throws(() => makeProposal(locked, { id: 'p-2', part: 'cast', after: [] }), error => error.code === 'part_locked');
    assert.throws(() => setPart(locked, 'cast', []), error => error.code === 'part_locked');
    assert.equal(LOCKED_PART_MESSAGE, 'Unlock this part before accepting changes');

    assert.equal(discardProposal(build, 'p-1').proposals.length, 0);
    assert.throws(() => acceptProposal(build, 'missing'), error => error.code === 'unknown_proposal');
    assert.throws(() => setPart(build, 'nonsense', []), error => error.code === 'bad_part');
});

test('text is kept as typed: capped and without control characters, never rewritten', () => {
    const typed = 'Mira says: "{{user}} owes me." Visit https://example.com later.  ';
    const { build } = newBuild({ id: 'abcdefghijklmnopqrst', seed: 'seed', at: AT, parts: { facts: { value: [typed, 'Bell\u0007 rings'], status: 'edited' } } });
    assert.equal(build.parts.facts.value[0], typed);
    assert.equal(build.parts.facts.value[1], 'Bell rings');
    const long = sanitiseBuild({ ...build, title: 't'.repeat(200) });
    assert.equal(long.build.title.length, 80);
    assert.ok(long.advisories.includes('title:trimmed'));
});
