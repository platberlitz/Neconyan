/* global globalThis */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fixture } from './roleplay-transactions-fixture.js';
import { read, write } from '../src/character-card-parser.js';
import {
    charaFormatData,
    diskCache,
    mergeCharacterUpdate,
    toShallow,
} from '../src/endpoints/characters.js';
import { cardFromCharacter, restorePayload } from '../public/scripts/extensions/third-party/Neconyan-Time-Machine/src/core.js';

// Same value as UNSET_VALUE in public/scripts/extensions.js, which only loads in a browser.
const UNSET_VALUE = '__@@UNSET@@__';

const { cancelAutoSaves } = await import('../src/endpoints/settings.js');

const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
);

const previousDataRoot = globalThis.DATA_ROOT;
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'character-cast-'));
globalThis.DATA_ROOT = dataRoot;
after(() => {
    diskCache.dispose();
    cancelAutoSaves();
    globalThis.DATA_ROOT = previousDataRoot;
    fs.rmSync(dataRoot, { recursive: true, force: true });
});

const MESSY_CAST = {
    version: 1,
    members: [
        { name: '  Kaveh ', avatar: 'Kaveh.png', aliases: [' Kav ', 'kav', 'Kaveh', 'Two\nLines'], note: 'dropped' },
        { name: 'Alhaitham', avatar: 'Duo.png', aliases: [] },
        { name: 'KAVEH', avatar: 'Other.png' },
        { name: 'Bad/Link', avatar: '../Escape.png' },
    ],
};

const CLEAN_CAST = {
    version: 1,
    members: [
        { name: 'Kaveh', avatar: 'Kaveh.png', aliases: ['Kav'] },
        { name: 'Alhaitham', avatar: null },
        { name: 'Bad/Link', avatar: null },
    ],
};

const FUTURE_CAST = { version: 2, members: [{ name: 'Kaveh', avatar: 'Duo.png', portrait: { mood: 'happy' } }], extra: true };

function cardForm(extensions, extra = {}) {
    return {
        ch_name: 'Kaveh & Alhaitham',
        description: 'Two roommates.',
        first_mes: 'Hello.',
        ...(extensions === undefined ? {} : { extensions: JSON.stringify(extensions) }),
        ...extra,
    };
}

function saveCard(dirs, file, card) {
    const avatarPath = path.join(dirs.characters, file);
    fs.writeFileSync(avatarPath, write(TINY_PNG, JSON.stringify(card)));
    return avatarPath;
}

function readCard(avatarPath) {
    return JSON.parse(read(fs.readFileSync(avatarPath)));
}

function request(f) {
    return { user: { directories: f.scope.directories, profile: { handle: f.scope.owner } } };
}

describe('character card cast on the server', () => {
    it('charaFormatData stores a clean cast and drops links to the card itself', (t) => {
        const f = fixture(t);
        const card = charaFormatData(cardForm({ neconyan_cast: MESSY_CAST }, { avatar_url: 'Duo.png' }), f.scope.directories);
        assert.deepEqual(card.data.extensions.neconyan_cast, CLEAN_CAST);

        const created = charaFormatData(cardForm({ neconyan_cast: MESSY_CAST }), f.scope.directories, 'Duo.png');
        assert.deepEqual(created.data.extensions.neconyan_cast, CLEAN_CAST);

        const unknownSelf = charaFormatData(cardForm({ neconyan_cast: MESSY_CAST }), f.scope.directories);
        assert.equal(unknownSelf.data.extensions.neconyan_cast.members[1].avatar, 'Duo.png');
    });

    it('charaFormatData replaces the saved cast wholesale and removes an empty one', (t) => {
        const f = fixture(t);
        const dirs = f.scope.directories;
        const saved = charaFormatData(cardForm({ neconyan_cast: CLEAN_CAST, foreign: { kept: true } }), dirs, 'Duo.png');

        const shrunk = charaFormatData(cardForm({ neconyan_cast: { version: 1, members: [{ name: 'Cyno' }] } }, {
            json_data: JSON.stringify(saved),
            avatar_url: 'Duo.png',
        }), dirs);
        assert.deepEqual(shrunk.data.extensions.neconyan_cast, { version: 1, members: [{ name: 'Cyno', avatar: null }] });
        assert.deepEqual(shrunk.data.extensions.foreign, { kept: true });

        const emptied = charaFormatData(cardForm({ neconyan_cast: { version: 1, members: [{ name: '  ' }] } }, {
            json_data: JSON.stringify(saved),
            avatar_url: 'Duo.png',
        }), dirs);
        assert.equal(Object.hasOwn(emptied.data.extensions, 'neconyan_cast'), false);
        assert.deepEqual(emptied.data.extensions.foreign, { kept: true });

        const untouched = charaFormatData(cardForm(undefined, { json_data: JSON.stringify(saved), avatar_url: 'Duo.png' }), dirs);
        assert.deepEqual(untouched.data.extensions.neconyan_cast, CLEAN_CAST);
    });

    it('charaFormatData keeps a cast from a newer version exactly as written', (t) => {
        const f = fixture(t);
        const dirs = f.scope.directories;
        const submitted = charaFormatData(cardForm({ neconyan_cast: FUTURE_CAST }, { avatar_url: 'Duo.png' }), dirs);
        assert.deepEqual(submitted.data.extensions.neconyan_cast, FUTURE_CAST);

        const stored = charaFormatData(cardForm(undefined, { json_data: JSON.stringify(submitted), avatar_url: 'Duo.png' }), dirs);
        assert.deepEqual(stored.data.extensions.neconyan_cast, FUTURE_CAST);
    });

    it('mergeCharacterUpdate cleans, replaces and removes casts', async (t) => {
        const f = fixture(t);
        const dirs = f.scope.directories;
        const avatarPath = saveCard(dirs, 'Duo.png', charaFormatData(cardForm({ foreign: { kept: true } }), dirs, 'Duo.png'));
        const merge = update => mergeCharacterUpdate(avatarPath, 'Duo.png', update, request(f));
        const castOf = () => readCard(avatarPath).data.extensions.neconyan_cast;

        assert.equal((await merge({ data: { extensions: { neconyan_cast: MESSY_CAST } } })).ok, true);
        assert.deepEqual(castOf(), CLEAN_CAST);

        assert.equal((await merge({ data: { extensions: { neconyan_cast: { members: [{ name: 'Cyno', avatar: 'Duo.png' }] } } } })).ok, true);
        assert.deepEqual(castOf(), { version: 1, members: [{ name: 'Cyno', avatar: null }] }, 'a partial update replaces the whole cast');

        assert.equal((await merge({ data: { extensions: { neconyan_cast: { version: 1, members: [{ name: '\n' }] } } } })).ok, true);
        assert.equal(Object.hasOwn(readCard(avatarPath).data.extensions, 'neconyan_cast'), false, 'an empty cast is removed');

        await merge({ data: { extensions: { neconyan_cast: CLEAN_CAST } } });
        assert.deepEqual(castOf(), CLEAN_CAST);
        assert.equal((await merge({ data: { extensions: { neconyan_cast: UNSET_VALUE } } })).ok, true);
        assert.equal(Object.hasOwn(readCard(avatarPath).data.extensions, 'neconyan_cast'), false, 'the unset sentinel removes the cast');
        assert.deepEqual(readCard(avatarPath).data.extensions.foreign, { kept: true });
    });

    it('mergeCharacterUpdate bulk updates use each card as its own self link', async (t) => {
        const f = fixture(t);
        const dirs = f.scope.directories;
        const kavehPath = saveCard(dirs, 'Kaveh.png', charaFormatData(cardForm(), dirs, 'Kaveh.png'));
        const result = await mergeCharacterUpdate(kavehPath, 'Kaveh.png', { data: { extensions: { neconyan_cast: CLEAN_CAST } } }, request(f));
        assert.equal(result.ok, true);
        assert.deepEqual(readCard(kavehPath).data.extensions.neconyan_cast.members[0], { name: 'Kaveh', avatar: null, aliases: ['Kav'] });
    });

    it('mergeCharacterUpdate never rewrites a cast from a newer version', async (t) => {
        const f = fixture(t);
        const dirs = f.scope.directories;
        const card = charaFormatData(cardForm(), dirs, 'Duo.png');
        card.data.extensions.neconyan_cast = FUTURE_CAST;
        const avatarPath = saveCard(dirs, 'Duo.png', card);
        const merge = update => mergeCharacterUpdate(avatarPath, 'Duo.png', update, request(f));

        assert.equal((await merge({ data: { nickname: 'Pair' } })).ok, true);
        assert.deepEqual(readCard(avatarPath).data.extensions.neconyan_cast, FUTURE_CAST);

        assert.equal((await merge({ data: { extensions: { neconyan_cast: { ...FUTURE_CAST, version: 3 } } } })).ok, true);
        assert.deepEqual(readCard(avatarPath).data.extensions.neconyan_cast, { ...FUTURE_CAST, version: 3 });
    });

    it('toShallow carries the clean cast with aliases and nothing for unusable casts', () => {
        const shallow = toShallow({
            name: 'Kaveh & Alhaitham',
            avatar: 'Duo.png',
            data: { name: 'Kaveh & Alhaitham', extensions: { neconyan_cast: MESSY_CAST, foreign: { big: 'x' } } },
        });
        assert.deepEqual(shallow.data.extensions.neconyan_cast, CLEAN_CAST);
        assert.equal(shallow.data.extensions.foreign, undefined);

        for (const value of [FUTURE_CAST, { version: 1, members: [] }, 'cast', undefined]) {
            const entry = toShallow({ name: 'Duo', avatar: 'Duo.png', data: { name: 'Duo', extensions: { neconyan_cast: value } } });
            assert.equal(Object.hasOwn(entry.data.extensions, 'neconyan_cast'), false);
        }
    });

    it('a Time Machine restore brings back an older cast and removes a cast added since', async (t) => {
        const f = fixture(t);
        const dirs = f.scope.directories;
        const avatarPath = saveCard(dirs, 'Duo.png', charaFormatData(cardForm(), dirs, 'Duo.png'));
        const merge = update => mergeCharacterUpdate(avatarPath, 'Duo.png', update, request(f));
        const snapshotOf = () => cardFromCharacter({ json_data: JSON.stringify(readCard(avatarPath)) });
        const restore = async snapshot => {
            const live = snapshotOf();
            assert.equal((await merge(restorePayload(live, snapshot, UNSET_VALUE))).ok, true);
        };

        const withoutCast = snapshotOf();
        await merge({ data: { extensions: { neconyan_cast: CLEAN_CAST } } });
        const withCast = snapshotOf();
        assert.deepEqual(withCast.data.extensions.neconyan_cast, CLEAN_CAST);

        await merge({ data: { extensions: { neconyan_cast: { version: 1, members: [{ name: 'Cyno', aliases: ['General Mahamatra'] }] } } } });
        await restore(withCast);
        assert.deepEqual(readCard(avatarPath).data.extensions.neconyan_cast, CLEAN_CAST);

        await restore(withoutCast);
        assert.equal(Object.hasOwn(readCard(avatarPath).data.extensions, 'neconyan_cast'), false);
        assert.deepEqual(snapshotOf(), withoutCast);
    });
});
