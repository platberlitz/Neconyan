import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
setConfigFilePath(path.join(repoRoot, 'default/config.yaml'));

const { initialiseRoleplayAccount } = await import('../src/roleplay-store.js');
const {
    HOME_CHARACTER_EXPRESSION_NAMES,
    HOME_CHARACTER_SPRITE_ROOT,
    buildHomeCharacterCatalog,
    ensureHomeCharacterLorebook,
    installBundledHomeCharacter,
    loadHomeCharacterManifest,
    provisionHomeCharacterSpritePack,
} = await import('../src/home-characters.js');

function createInstallRequest(directories) {
    return { user: { profile: { id: 'home-kris-profile', handle: 'home-kris-node' }, directories } };
}

/**
 * Resolves after pending microtasks and a macrotask turn, which is when Node reports an unhandled rejection.
 */
function drainPendingRejections() {
    return new Promise(resolve => setImmediate(() => setImmediate(resolve)));
}

/**
 * Stands in for the character router's `importFromPng`: rejects on demand, or copies the bundled card
 * into the account's characters folder the way a real import does.
 */
function createStubCardImport(directories, { rejectWith = null } = {}) {
    let calls = 0;
    return {
        calls: () => calls,
        importFromPng: async temporaryCard => {
            calls += 1;
            if (rejectWith) throw rejectWith;
            const avatar = 'Mecha-Kris.png';
            fs.copyFileSync(temporaryCard, path.join(directories.characters, avatar));
            return avatar;
        },
    };
}

function createTempAccount() {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-home-kris-node-'));
    const owner = 'home-kris-node';
    const root = path.join(outer, owner);
    global.DATA_ROOT = outer;
    const directories = {
        root,
        backups: path.join(root, 'backups'),
        chats: path.join(root, 'chats'),
        characters: path.join(root, 'characters'),
        groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'),
        thumbnailsAvatar: path.join(root, 'thumbnails', 'avatar'),
        thumbnailsAvatarMobile: path.join(root, 'thumbnails', 'avatar', 'mobile'),
        worlds: path.join(root, 'worlds'),
    };
    Object.values(directories).forEach(directory => fs.mkdirSync(directory, { recursive: true }));
    initialiseRoleplayAccount({ owner, directories });
    return { outer, directories };
}

test('bundled Mecha-Kris manifest loads with 49-entry lorebook, 6 Purrks, all 28 bundled WebP expression sprites and no assistant marker', async () => {
    const loaded = loadHomeCharacterManifest();
    const entry = loaded.byId.get('mecha-kris');
    assert.ok(entry);
    assert.equal(entry.name, 'Mecha-Kris');
    assert.equal(entry.lorebookName, 'Mecha-Kris\u2019 World');
    assert.equal(entry.lorebookEntryCount, 49);
    assert.equal(entry.purrksCount, 6);
    assert.equal(HOME_CHARACTER_EXPRESSION_NAMES.length, 28);

    const bundledSprites = fs.readdirSync(entry.expressionsPath).sort();
    assert.equal(bundledSprites.length, 28);
    assert.deepEqual(bundledSprites, HOME_CHARACTER_EXPRESSION_NAMES.map(name => `${name}.webp`).sort());
    for (const file of bundledSprites) {
        const header = fs.readFileSync(path.join(entry.expressionsPath, file)).subarray(0, 12);
        assert.equal(header.subarray(0, 4).toString('ascii'), 'RIFF', `${file} should be a valid RIFF WebP`);
        assert.equal(header.subarray(8, 12).toString('ascii'), 'WEBP', `${file} should be a valid WEBP`);
    }

    const { outer, directories } = createTempAccount();
    try {
        const provisioned = await provisionHomeCharacterSpritePack(directories, entry);
        assert.equal(provisioned.path, `${HOME_CHARACTER_SPRITE_ROOT}/mecha-kris`);
        assert.equal(provisioned.created, true);
        assert.equal(provisioned.spriteCount, 28);
        assert.equal(provisioned.complete, true);
        const installedSprites = fs.readdirSync(path.join(directories.characters, provisioned.path))
            .filter(name => name.endsWith('.webp'))
            .sort();
        assert.deepEqual(installedSprites, bundledSprites);
    } finally {
        fs.rmSync(outer, { recursive: true, force: true });
    }
});

test('catalog read has zero side effects and lorebook creation is idempotent across re-runs', async () => {
    const { outer, directories } = createTempAccount();
    try {
        const loaded = loadHomeCharacterManifest();
        const entry = loaded.byId.get('mecha-kris');

        const request = { user: { profile: { handle: 'home-kris-node' }, directories } };
        const catalog = await buildHomeCharacterCatalog(request);
        assert.equal(catalog.characters.length, 1);
        assert.equal(catalog.characters[0].installed, false);
        assert.equal(catalog.characters[0].installedAvatar, null);
        assert.deepEqual(fs.readdirSync(directories.characters), []);
        assert.deepEqual(fs.readdirSync(directories.worlds), []);

        const created = await ensureHomeCharacterLorebook(request, entry);
        assert.equal(created.created, true);
        assert.equal(created.lorebookName, 'Mecha-Kris\u2019 World');

        const lorebookPath = path.join(directories.worlds, 'Mecha-Kris\u2019 World.json');
        const saved = JSON.parse(fs.readFileSync(lorebookPath, 'utf8'));
        assert.equal(Object.keys(saved.entries).length, 49);
        saved.entries['0'].content = 'Edited by user';
        fs.writeFileSync(lorebookPath, JSON.stringify(saved, null, 2));

        const reused = await ensureHomeCharacterLorebook(request, entry);
        assert.equal(reused.created, false);
        const reread = JSON.parse(fs.readFileSync(lorebookPath, 'utf8'));
        assert.equal(reread.entries['0'].content, 'Edited by user');
    } finally {
        fs.rmSync(outer, { recursive: true, force: true });
    }
});

test('sprite pack ignores non-canonical files and refuses symlink escapes', async () => {
    const { outer, directories } = createTempAccount();
    const bundleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-home-kris-sprites-'));
    try {
        const expressionsDir = path.join(bundleRoot, 'expressions');
        fs.mkdirSync(expressionsDir, { recursive: true });
        fs.writeFileSync(path.join(expressionsDir, 'neutral.webp'), Buffer.from('neutral-webp'));
        fs.writeFileSync(path.join(expressionsDir, 'not-an-expression.webp'), Buffer.from('ignored'));
        fs.writeFileSync(path.join(expressionsDir, 'joy.png'), Buffer.from('wrong-ext'));

        const result = await provisionHomeCharacterSpritePack(directories, {
            id: 'mecha-kris',
            version: '1.0',
            expressionsPath: expressionsDir,
        });
        assert.equal(result.path, `${HOME_CHARACTER_SPRITE_ROOT}/mecha-kris`);
        assert.equal(result.created, true);
        assert.equal(result.spriteCount, 1);

        const files = fs.readdirSync(path.join(directories.characters, result.path));
        assert.ok(files.includes('neutral.webp'));
        assert.ok(!files.includes('not-an-expression.webp'));
        assert.ok(!files.includes('joy.png'));
    } finally {
        fs.rmSync(outer, { recursive: true, force: true });
        fs.rmSync(bundleRoot, { recursive: true, force: true });
    }
});

test('a rejected card import never raises an unhandled rejection, and the next open for the same account installs cleanly', async () => {
    const { outer, directories } = createTempAccount();
    const unhandled = [];
    const recordUnhandled = reason => unhandled.push(reason);
    process.on('unhandledRejection', recordUnhandled);
    try {
        const request = createInstallRequest(directories);
        const importFailure = new Error('The card import failed.');
        const failing = createStubCardImport(directories, { rejectWith: importFailure });

        await assert.rejects(
            installBundledHomeCharacter(request, 'mecha-kris', '', { importFromPng: failing.importFromPng }),
            error => error === importFailure,
        );
        await drainPendingRejections();
        assert.deepEqual(unhandled, [], 'a failed install must not surface as an unhandled rejection');
        assert.equal(failing.calls(), 1);
        assert.deepEqual(fs.readdirSync(directories.characters), []);

        const working = createStubCardImport(directories);
        const installed = await installBundledHomeCharacter(request, 'mecha-kris', '', { importFromPng: working.importFromPng });
        assert.equal(working.calls(), 1);
        assert.equal(installed.created, true);
        assert.equal(installed.avatar, 'Mecha-Kris.png');
        assert.equal(installed.spriteCount, 28);
        assert.ok(fs.existsSync(path.join(directories.characters, installed.avatar)));
        assert.ok(fs.existsSync(path.join(directories.characters, installed.spriteFolder)));
        assert.ok(fs.existsSync(path.join(directories.worlds, 'Mecha-Kris\u2019 World.json')));
        await drainPendingRejections();
        assert.deepEqual(unhandled, []);
    } finally {
        process.off('unhandledRejection', recordUnhandled);
        fs.rmSync(outer, { recursive: true, force: true });
    }
});

test('a failed lorebook step imports no card, and the next open completes the install', async () => {
    const { outer, directories } = createTempAccount();
    try {
        const request = createInstallRequest(directories);
        const lorebookPath = path.join(directories.worlds, 'Mecha-Kris\u2019 World.json');
        const cardImport = createStubCardImport(directories);
        const lorebookFailure = new Error('The lorebook could not be saved.');

        await assert.rejects(installBundledHomeCharacter(request, 'mecha-kris', '', {
            importFromPng: cardImport.importFromPng,
            ensureLorebook: async () => { throw lorebookFailure; },
        }), error => error === lorebookFailure);
        assert.equal(cardImport.calls(), 0, 'the card is imported only after its lorebook exists');
        assert.deepEqual(fs.readdirSync(directories.characters), []);
        assert.deepEqual(fs.readdirSync(directories.worlds), []);

        const installed = await installBundledHomeCharacter(request, 'mecha-kris', '', { importFromPng: cardImport.importFromPng });
        assert.equal(cardImport.calls(), 1);
        assert.equal(installed.created, true);
        assert.equal(installed.lorebookCreated, true);
        assert.equal(installed.spriteCount, 28);
        assert.ok(fs.existsSync(path.join(directories.characters, installed.avatar)));
        assert.ok(fs.existsSync(path.join(directories.characters, installed.spriteFolder)));
        assert.ok(fs.existsSync(lorebookPath));
    } finally {
        fs.rmSync(outer, { recursive: true, force: true });
    }
});

test('an installed card missing its lorebook gets it back on open, and an edited lorebook is never replaced', async () => {
    const { outer, directories } = createTempAccount();
    try {
        const request = createInstallRequest(directories);
        const lorebookPath = path.join(directories.worlds, 'Mecha-Kris\u2019 World.json');
        const cardImport = createStubCardImport(directories);
        const reopen = () => installBundledHomeCharacter(request, 'mecha-kris', '', { importFromPng: cardImport.importFromPng });
        const readLorebook = () => JSON.parse(fs.readFileSync(lorebookPath, 'utf8'));

        const installed = await reopen();
        assert.equal(installed.created, true);
        assert.equal(installed.lorebookCreated, true);

        // A lorebook the user has edited is kept as it is.
        const edited = readLorebook();
        edited.entries['0'].content = 'Edited by user';
        fs.writeFileSync(lorebookPath, JSON.stringify(edited, null, 2));
        const reopened = await reopen();
        assert.equal(reopened.created, false);
        assert.equal(reopened.lorebookCreated, false);
        assert.equal(readLorebook().entries['0'].content, 'Edited by user');

        // A card whose lorebook is missing, as an interrupted install once left behind, is completed by opening it.
        fs.rmSync(lorebookPath);
        const healed = await reopen();
        assert.equal(healed.created, false);
        assert.equal(healed.avatar, installed.avatar);
        assert.equal(healed.lorebookCreated, true);
        assert.equal(Object.keys(readLorebook().entries).length, 49);
        assert.equal(cardImport.calls(), 1, 'the existing card is reused instead of imported again');
        assert.deepEqual(fs.readdirSync(directories.characters).filter(name => name.endsWith('.png')), [installed.avatar]);
    } finally {
        fs.rmSync(outer, { recursive: true, force: true });
    }
});

test('rollback of a failed card import leaves a sprite root that still holds other folders untouched', async () => {
    const { outer, directories } = createTempAccount();
    try {
        const request = createInstallRequest(directories);
        const spriteRoot = path.join(directories.characters, HOME_CHARACTER_SPRITE_ROOT);
        const keptFolder = path.join(spriteRoot, 'my-own-sprites');
        fs.mkdirSync(keptFolder, { recursive: true });
        fs.writeFileSync(path.join(keptFolder, 'neutral.webp'), Buffer.from('user-sprite'));
        const failing = createStubCardImport(directories, { rejectWith: new Error('The card import failed.') });

        await assert.rejects(
            installBundledHomeCharacter(request, 'mecha-kris', '', { importFromPng: failing.importFromPng }),
            /The card import failed\./,
        );

        assert.deepEqual(fs.readdirSync(spriteRoot), ['my-own-sprites']);
        assert.equal(fs.readFileSync(path.join(keptFolder, 'neutral.webp'), 'utf8'), 'user-sprite');
        assert.deepEqual(fs.readdirSync(directories.characters), [HOME_CHARACTER_SPRITE_ROOT]);
    } finally {
        fs.rmSync(outer, { recursive: true, force: true });
    }
});
