/* global globalThis */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import {
    ID_PATTERN,
    StoreError,
    archiveDir,
    assertBundledId,
    assertCampaignId,
    assertInside,
    campaignDir,
    campaignFile,
    divergedDir,
    draftDir,
    featureRoot,
    isBundledId,
    isCampaignId,
    isInside,
    newId,
    sharedCacheDir,
} from '../src/boxes-and-kitties/store/paths.js';

const ACCOUNT = path.resolve('/tmp/bk-paths-account');
const ROOT = featureRoot(ACCOUNT);

function expectStoreError(fn, status, code) {
    assert.throws(fn, (error) => {
        assert.ok(error instanceof StoreError, `expected StoreError, got ${error?.name}`);
        assert.equal(error.status, status);
        assert.equal(error.code, code);
        return true;
    });
}

test('new campaign ids are 20 lower-case base32 characters and unique', () => {
    const seen = new Set();
    for (let index = 0; index < 500; index++) {
        const id = newId();
        assert.match(id, ID_PATTERN);
        assert.equal(id.length, 20);
        seen.add(id);
    }
    assert.equal(seen.size, 500);
});

test('the feature root lives inside the account folder', () => {
    assert.equal(ROOT, path.join(ACCOUNT, 'boxes-and-kitties'));
    expectStoreError(() => featureRoot(''), 401, 'no_account');
    expectStoreError(() => featureRoot(undefined), 401, 'no_account');
    expectStoreError(() => featureRoot(42), 401, 'no_account');
});

const BAD_IDS = [
    '',
    '..',
    '../etc/passwd',
    'abcdefghijklmnopqrs',
    'abcdefghijklmnopqrstu',
    'ABCDEFGHIJKLMNOPQRST',
    'abcdefghijklmnopqrs1',
    'abcdefghijklmnopqrs8',
    'abcdefghij/lmnopqrst',
    'abcdefghij\\lmnopqrst',
    'abcdefghijklmnopqrs.',
    ' abcdefghijklmnopqrs',
    'abcdefghijklmnopqrst\u0000',
    null,
    undefined,
    12345678901234,
    ['abcdefghijklmnopqrst'],
    { id: 'abcdefghijklmnopqrst' },
];

test('bad campaign ids are refused with 400 before any path is built', () => {
    for (const bad of BAD_IDS) {
        assert.equal(isCampaignId(bad), false, `isCampaignId(${JSON.stringify(bad)})`);
        expectStoreError(() => assertCampaignId(bad), 400, 'bad_id');
        expectStoreError(() => campaignDir(ROOT, bad), 400, 'bad_id');
        expectStoreError(() => archiveDir(ROOT, bad), 400, 'bad_id');
        expectStoreError(() => draftDir(ROOT, bad), 400, 'bad_id');
    }
});

test('good campaign ids resolve inside the feature root', () => {
    const id = 'abcdefghijklmnopqrst';
    assert.equal(isCampaignId(id), true);
    assert.equal(assertCampaignId(id), id);
    assert.equal(campaignDir(ROOT, id), path.join(ROOT, 'campaigns', id));
    assert.equal(archiveDir(ROOT, id), path.join(ROOT, 'archive', id));
    assert.equal(draftDir(ROOT, id), path.join(ROOT, 'drafts', id));
    assert.equal(divergedDir(ROOT, id, 'stale-copy'), path.join(ROOT, 'archive', `${id}-diverged-stale-copy`));
    for (const dir of [campaignDir(ROOT, id), archiveDir(ROOT, id), draftDir(ROOT, id)]) {
        assert.equal(isInside(ROOT, dir), true);
    }
});

test('bundled ids accept the short slug pattern and nothing else', () => {
    for (const good of ['the-lantern-below', 'abc', 'a'.repeat(48), 'gm-01']) {
        assert.equal(isBundledId(good), true, good);
        assert.equal(assertBundledId(good), good);
    }
    for (const bad of ['ab', 'a'.repeat(49), 'The-Lantern', '../x', 'a_b', 'a/b', '', null, 7]) {
        assert.equal(isBundledId(bad), false, String(bad));
        expectStoreError(() => assertBundledId(bad), 400, 'bad_id');
    }
});

test('file names and diverged suffixes are closed patterns', () => {
    const dir = campaignDir(ROOT, 'abcdefghijklmnopqrst');
    assert.equal(campaignFile(dir, 'state.json'), path.join(dir, 'state.json'));
    assert.equal(campaignFile(dir, 'events.jsonl'), path.join(dir, 'events.jsonl'));
    for (const bad of ['../state.json', 'state.txt', 'State.json', '.json', 'a/b.json', '', 'x'.repeat(41) + '.json']) {
        expectStoreError(() => campaignFile(dir, bad), 400, 'bad_id');
    }
    for (const bad of ['', '../up', 'Upper', 'a/b', 'x'.repeat(41)]) {
        expectStoreError(() => divergedDir(ROOT, 'abcdefghijklmnopqrst', bad), 400, 'bad_id');
    }
});

test('containment checks catch escapes and sibling prefixes', () => {
    assert.equal(isInside(ROOT, ROOT), true);
    assert.equal(isInside(ROOT, path.join(ROOT, 'campaigns')), true);
    assert.equal(isInside(ROOT, path.join(ROOT, '..', 'jobs')), false);
    assert.equal(isInside(ROOT, `${ROOT}-evil`), false);
    assert.equal(isInside(ROOT, path.resolve('/etc/passwd')), false);
    expectStoreError(() => assertInside(ROOT, path.join(ROOT, '..', 'secrets.json')), 400, 'bad_id');
    assert.doesNotThrow(() => assertInside(ROOT, path.join(ROOT, 'register.json')));
});

test('the shared cache folder lives under the data root _cache', () => {
    const dataRoot = path.resolve('/tmp/bk-paths-data');
    assert.equal(sharedCacheDir(dataRoot), path.join(dataRoot, '_cache', 'boxes-and-kitties'));
    const previous = globalThis.DATA_ROOT;
    try {
        globalThis.DATA_ROOT = dataRoot;
        assert.equal(sharedCacheDir(), path.join(dataRoot, '_cache', 'boxes-and-kitties'));
        delete globalThis.DATA_ROOT;
        expectStoreError(() => sharedCacheDir(), 500, 'no_data_root');
    } finally {
        if (previous === undefined) {
            delete globalThis.DATA_ROOT;
        } else {
            globalThis.DATA_ROOT = previous;
        }
    }
});
