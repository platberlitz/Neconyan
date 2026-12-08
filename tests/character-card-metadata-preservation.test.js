import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import archiver from 'archiver';
import express from 'express';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import extract from 'png-chunks-extract';
import PNGtext from 'png-chunk-text';

import '../src/fetch-patch.js';
import { AVATAR_HEIGHT, AVATAR_WIDTH } from '../src/constants.js';
import { Jimp } from '../src/jimp.js';
import { setConfigFilePath } from '../src/util.js';
import { write as writeCard } from '../src/character-card-parser.js';
import encode from '../src/png/encode.js';
import { convertCharacterBookEntry } from '../public/scripts/world-info-character-book-entry.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const originalWorkingDirectory = process.cwd();
const diskCacheEnvironmentKey = 'SILLYTAVERN_PERFORMANCE_USEDISKCACHE';
const originalDiskCacheSetting = process.env[diskCacheEnvironmentKey];
const describeWindows = process.platform === 'win32' ? describe : describe.skip;
const describeCaseSensitive = process.platform === 'win32' ? describe.skip : describe;
const describePosix = process.platform === 'win32' ? describe.skip : describe;
process.env[diskCacheEnvironmentKey] = 'false';
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

const { initialiseRoleplayAccount } = await import('../src/roleplay-store.js');
const { router: charactersRouter, sanitiseFilenameForWindows } = await import('../src/endpoints/characters.js');
const worldInfoSource = fs.readFileSync(new URL('../public/scripts/world-info.js', import.meta.url), 'utf8');
const conversionFunctions = ['convertCharacterBook', 'getFreeWorldEntryUid'].map(name => {
    const match = worldInfoSource.match(new RegExp(`^(?:export )?(function ${name}\\([\\s\\S]*?^})`, 'm'));
    if (!match) throw new Error(`Missing function ${name}`);
    return match[1];
});
const restoreCharacterBook = vm.runInNewContext(`${conversionFunctions.join('\n')}\nconvertCharacterBook`, {
    structuredClone, convertCharacterBookEntry, worldInfoDataSnapshots: new WeakMap(),
});

describe('character card metadata preservation', () => {
    let baseUrl;
    let directories;
    let server;
    let tempRoot;

    beforeAll(async () => {
        const app = express();
        app.use(express.json({ limit: '10mb' }));
        app.use((request, _response, next) => {
            request.user = {
                profile: { handle: 'card-metadata-test-user' },
                directories,
            };
            if (typeof request.body?.upload === 'string') {
                request.file = { destination: tempRoot, filename: request.body.upload, originalname: request.body.upload };
            }
            next();
        });
        app.use('/api/characters', charactersRouter);

        await new Promise(resolve => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        // Image work can block the loop past an idle socket deadline during the full suite.
        // Keep fixture connections open until teardown rather than racing the fetch pool.
        server.keepAliveTimeout = 0;
    });

    // Models a card Neconyan has not recorded yet, such as one edited by an outside tool before first use.
    function forgetProtectedRecords() {
        fs.rmSync(path.join(path.dirname(tempRoot), '_roleplay'), { recursive: true, force: true });
        initialiseRoleplayAccount({ owner: 'card-metadata-test-user', directories });
    }

    beforeEach(() => {
        tempRoot = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-card-metadata-')), 'card-metadata-test-user');
        directories = {
            root: tempRoot,
            backups: path.join(tempRoot, 'backups'),
            chats: path.join(tempRoot, 'chats'),
            characters: path.join(tempRoot, 'characters'),
            groupChats: path.join(tempRoot, 'group chats'),
            groups: path.join(tempRoot, 'groups'),
            thumbnailsAvatar: path.join(tempRoot, 'thumbnails', 'avatar'),
            thumbnailsAvatarMobile: path.join(tempRoot, 'thumbnails', 'avatar', 'mobile'),
            worlds: path.join(tempRoot, 'worlds'),
        };
        for (const directory of Object.values(directories)) {
            fs.mkdirSync(directory, { recursive: true });
        }
        initialiseRoleplayAccount({ owner: 'card-metadata-test-user', directories });
    });

    afterEach(() => {
        jest.restoreAllMocks();
        fs.rmSync(path.dirname(tempRoot), { recursive: true, force: true });
    });

    afterAll(async () => {
        if (server) {
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
        if (originalDiskCacheSetting === undefined) {
            delete process.env[diskCacheEnvironmentKey];
        } else {
            process.env[diskCacheEnvironmentKey] = originalDiskCacheSetting;
        }
        process.chdir(originalWorkingDirectory);
    });

    test('a revision-aware read includes the raw card from the same PNG', async () => {
        await createAlice();
        const ordinary = await getCharacter('Alice.png');
        const response = await postJson('/api/characters/get', { avatar_url: 'Alice.png', with_revision: true });
        expect(response.status).toBe(200);
        const character = await response.json();
        expect(typeof character.json_data).toBe('string');
        expect(JSON.parse(character.json_data)).toEqual(JSON.parse(ordinary.json_data));
        const bytes = fs.readFileSync(path.join(directories.characters, 'Alice.png'));
        expect(response.headers.get('X-Character-Revision')).toBe(createHash('sha256').update(bytes).digest('hex'));
    });

    test('keeps the PNG container and publishes a new physical file during a metadata edit', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(console, 'info').mockImplementation(() => {});
        await createAlice();
        const cardPath = path.join(directories.characters, 'Alice.png');
        addAncillaryChunks(cardPath);
        forgetProtectedRecords();
        const cardBefore = fs.readFileSync(cardPath);
        const statBefore = fs.statSync(cardPath);

        await delay();
        const response = await postJson('/api/characters/merge-attributes', {
            avatar: 'Alice.png',
            creator: 'Somebody',
        });
        expect(response.status).toBe(200);

        const cardAfter = fs.readFileSync(cardPath);
        const statAfter = fs.statSync(cardPath);
        const decodedImage = await Jimp.fromBuffer(cardAfter);
        expect(decodedImage.bitmap.width).toBe(AVATAR_WIDTH);
        expect(decodedImage.bitmap.height).toBe(AVATAR_HEIGHT);
        expect(nonCardChunks(cardAfter)).toEqual(nonCardChunks(cardBefore));
        expect(statAfter.ino).not.toBe(statBefore.ino);
        expect(statAfter.mtimeMs).toBeGreaterThan(statBefore.mtimeMs);

        const cardChunks = decodeCardChunks(cardAfter);
        expect(cardChunks.map(chunk => chunk.keyword)).toEqual(['chara', 'ccv3']);
        expect(cardChunks[0].card.spec).toBe('chara_card_v2');
        expect(cardChunks[1].card.spec).toBe('chara_card_v3');
        expect(cardChunks.every(chunk => chunk.card.creator === 'Somebody')).toBe(true);
    });

    describeWindows('Windows card metadata', () => {
        test('preserves NTFS metadata through a case-only card path alias', async () => {
            jest.spyOn(console, 'error').mockImplementation(() => {});
            jest.spyOn(console, 'info').mockImplementation(() => {});
            await createAlice();
            const originalPath = path.join(directories.characters, 'Alice.png');
            const uppercasePath = path.join(directories.characters, 'Alice.PNG');
            fs.renameSync(originalPath, uppercasePath);
            addAncillaryChunks(uppercasePath);
            const alternateStreamPath = `${uppercasePath}:neconyan-metadata-test`;
            fs.writeFileSync(alternateStreamPath, 'preserve this stream', 'utf8');
            const cardBefore = fs.readFileSync(uppercasePath);
            const statBefore = fs.statSync(uppercasePath, { bigint: true });

            const response = await postJson('/api/characters/merge-attributes', {
                avatar: 'Alice.PNG',
                creator: 'Somebody',
            });

            expect(response.status).toBe(200);
            const cardAfter = fs.readFileSync(uppercasePath);
            const statAfter = fs.statSync(uppercasePath, { bigint: true });
            expect(nonCardChunks(cardAfter)).toEqual(nonCardChunks(cardBefore));
            expect(statAfter.dev).toBe(statBefore.dev);
            expect(statAfter.ino).toBe(statBefore.ino);
            expect(statAfter.birthtimeNs).toBe(statBefore.birthtimeNs);
            expect(fs.readFileSync(alternateStreamPath, 'utf8')).toBe('preserve this stream');
            expect(decodeCardChunks(cardAfter).every(chunk => chunk.card.creator === 'Somebody')).toBe(true);
        });
    });

    test('leaves the card untouched when a full editor save changes nothing', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(console, 'info').mockImplementation(() => {});
        await createAlice();
        const initialCharacter = await getCharacter('Alice.png');
        expect((await saveCharacter(initialCharacter)).status).toBe(200);
        const character = await getCharacter('Alice.png');
        const cardPath = path.join(directories.characters, 'Alice.png');
        const cardBefore = fs.readFileSync(cardPath);
        const statBefore = fs.statSync(cardPath);

        await delay();
        const response = await saveCharacter(character);
        expect(response.status).toBe(200);
        const cardAfter = fs.readFileSync(cardPath);
        expect(decodeCardChunks(cardAfter)).toEqual(decodeCardChunks(cardBefore));
        expect(cardAfter.equals(cardBefore)).toBe(true);

        const statAfter = fs.statSync(cardPath);
        expect(statAfter.ino).toBe(statBefore.ino);
        expect(statAfter.birthtimeMs).toBe(statBefore.birthtimeMs);
        expect(statAfter.mtimeMs).toBe(statBefore.mtimeMs);
    });

    test('does not persist the routing-only avatar field during a merge', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(console, 'info').mockImplementation(() => {});
        await createAlice();
        const cardPath = path.join(directories.characters, 'Alice.png');
        const cardBefore = fs.readFileSync(cardPath);
        const statBefore = fs.statSync(cardPath);

        await delay();
        const response = await postJson('/api/characters/merge-attributes', { avatar: 'Alice.png' });

        expect(response.status).toBe(200);
        expect(fs.readFileSync(cardPath).equals(cardBefore)).toBe(true);
        expect(fs.statSync(cardPath).mtimeMs).toBe(statBefore.mtimeMs);
    });

    for (const format of ['native', 'imported']) {
        const extensions = { foreign: { kept: true }, neconyan_pathfinder: { version: 1, tree: { id: 'root', children: [{ id: 'place' }] } } };
        const entryExtensions = { foreign: 'entry metadata', neconyan_pathfinder: { version: 1, nodeId: 'place' } };
        const originalData = { name: 'Lore', extensions, foreign: 'original book metadata', entries: [{ id: 74, keys: ['place'], content: 'A place', extensions: entryExtensions, foreign: 'original entry metadata' }] };
        const book = {
            extensions, entries: { 42: { uid: 42, key: ['place'], content: 'A place', extensions: entryExtensions } },
            ...(format === 'imported' ? { originalData, originalDataUidMap: { 42: 0 } } : {}),
        };

        test(`embeds ${format} lorebook layouts and foreign extensions in both PNG card formats`, async () => {
            jest.spyOn(console, 'error').mockImplementation(() => {});
            jest.spyOn(console, 'info').mockImplementation(() => {});
            const worldPath = path.join(directories.worlds, 'Lore.json');
            const worldBefore = JSON.stringify(book);
            fs.writeFileSync(worldPath, worldBefore);
            await createAlice();
            const character = await getCharacter('Alice.png');
            character.data.extensions.world = 'Lore';
            expect((await saveCharacter(character)).status).toBe(200);

            const cards = decodeCardChunks(fs.readFileSync(path.join(directories.characters, 'Alice.png')));
            expect(cards.map(chunk => chunk.keyword)).toEqual(['chara', 'ccv3']);
            for (const { card } of cards) {
                expect(card.data.character_book.extensions).toEqual(extensions);
                expect(card.data.character_book.entries[0].extensions).toMatchObject(entryExtensions);
                expect(card.data.character_book.entries[0].id).toBe(format === 'imported' ? 74 : 42);
                expect(card.data.character_book.foreign).toBe(format === 'imported' ? 'original book metadata' : undefined);
                expect(card.data.character_book.entries[0].foreign).toBe(format === 'imported' ? 'original entry metadata' : undefined);
                const restored = restoreCharacterBook(card.data.character_book);
                expect(restored.extensions).toEqual(extensions);
                expect(restored.entries[0]).toMatchObject({ uid: 0, content: 'A place', extensions: entryExtensions });
                expect(restored.originalData).toEqual(card.data.character_book);
            }
            expect(fs.readFileSync(worldPath, 'utf8')).toBe(worldBefore);
        });
    }

    test('keeps a cast with aliases through PNG, JSON and CharX import and export', async () => {
        for (const method of ['error', 'info', 'log', 'warn']) jest.spyOn(console, method).mockImplementation(() => {});
        const cast = {
            version: 1,
            members: [
                { name: 'Mira', avatar: 'Mira.png', aliases: ['Captain', 'Mi'] },
                { name: 'Jun', avatar: null },
            ],
        };
        const data = { name: 'Crew', description: 'Two cats.', extensions: { foreign: { kept: true }, neconyan_cast: cast } };
        const cardJson = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: 'Crew', description: 'Two cats.', data });
        await createAlice();
        const image = fs.readFileSync(path.join(directories.characters, 'Alice.png'));
        const charx = await zip({ 'card.json': JSON.stringify({ spec: 'chara_card_v3', spec_version: '3.0', data }) });

        const imported = [];
        for (const [fileType, bytes] of [['png', writeCard(image, cardJson)], ['json', cardJson], ['charx', charx]]) {
            imported.push(await importCard(fileType, bytes));
        }
        expect(new Set(imported).size).toBe(3);

        for (const fileName of imported) {
            const saved = decodeCardChunks(fs.readFileSync(path.join(directories.characters, `${fileName}.png`)));
            expect(saved.map(chunk => chunk.keyword)).toEqual(['chara', 'ccv3']);
            for (const { card } of saved) {
                expect(card.data.extensions.neconyan_cast).toEqual(cast);
                expect(card.data.extensions.foreign).toEqual({ kept: true });
            }

            const exportedJson = await postJson('/api/characters/export', { avatar_url: `${fileName}.png`, format: 'json' });
            expect(exportedJson.status).toBe(200);
            const jsonText = await exportedJson.text();
            expect(JSON.parse(jsonText).data.extensions.neconyan_cast).toEqual(cast);

            const exportedPng = await postJson('/api/characters/export', { avatar_url: `${fileName}.png`, format: 'png' });
            expect(exportedPng.status).toBe(200);
            const pngBytes = Buffer.from(await exportedPng.arrayBuffer());
            for (const { card } of decodeCardChunks(pngBytes)) {
                expect(card.data.extensions.neconyan_cast).toEqual(cast);
            }

            for (const [fileType, bytes] of [['png', pngBytes], ['json', jsonText]]) {
                const reimported = await importCard(fileType, bytes);
                for (const { card } of decodeCardChunks(fs.readFileSync(path.join(directories.characters, `${reimported}.png`)))) {
                    expect(card.data.extensions.neconyan_cast).toEqual(cast);
                }
            }
        }
    }, 60_000);

    test('updates the original card when its filename stem contains .png', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(console, 'info').mockImplementation(() => {});
        await createCharacter('Alice.png.backup');
        const cardPath = path.join(directories.characters, 'Alice.png.backup.png');

        const response = await postJson('/api/characters/merge-attributes', {
            avatar: 'Alice.png.backup.png',
            creator: 'Somebody',
        });

        expect(response.status).toBe(200);
        expect(fs.existsSync(cardPath)).toBe(true);
        expect(fs.existsSync(path.join(directories.characters, 'Alice.backup.png.png'))).toBe(false);
        expect(decodeCardChunks(fs.readFileSync(cardPath)).every(chunk => chunk.card.creator === 'Somebody')).toBe(true);
    });

    describeCaseSensitive('case-sensitive card filenames', () => {
        test('updates the exact requested card when PNG filenames differ only by case', async () => {
            jest.spyOn(console, 'error').mockImplementation(() => {});
            jest.spyOn(console, 'info').mockImplementation(() => {});
            await createAlice();
            const lowercasePath = path.join(directories.characters, 'Alice.png');
            const uppercasePath = path.join(directories.characters, 'Alice.PNG');
            fs.copyFileSync(lowercasePath, uppercasePath);

            const lowercaseResponse = await postJson('/api/characters/merge-attributes', {
                avatar: 'Alice.png',
                creator: 'Lowercase',
            });
            expect(lowercaseResponse.status).toBe(200);

            const uppercaseResponse = await postJson('/api/characters/merge-attributes', {
                avatar: 'Alice.PNG',
                creator: 'Uppercase',
            });
            expect(uppercaseResponse.status).toBe(200);
            expect(decodeCardChunks(fs.readFileSync(lowercasePath)).every(chunk => chunk.card.creator === 'Lowercase')).toBe(true);
            expect(decodeCardChunks(fs.readFileSync(uppercasePath)).every(chunk => chunk.card.creator === 'Uppercase')).toBe(true);
        });
    });

    test('refuses to edit a protected card that gained a hard-link alias', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(console, 'info').mockImplementation(() => {});
        await createAlice();
        const cardPath = path.join(directories.characters, 'Alice.png');
        const aliasPath = path.join(directories.characters, 'Alice-alias.png');
        fs.linkSync(cardPath, aliasPath);
        const aliasBefore = fs.readFileSync(aliasPath);

        const response = await postJson('/api/characters/merge-attributes', {
            avatar: 'Alice.png',
            creator: 'Somebody',
        });

        expect(response.status).toBe(400);
        expect(fs.readFileSync(aliasPath).equals(aliasBefore)).toBe(true);
        expect(fs.readFileSync(cardPath).equals(aliasBefore)).toBe(true);
        expect(fs.statSync(cardPath).ino).toBe(fs.statSync(aliasPath).ino);
    });

    test('keeps dotted filename stems on full and single-attribute edits', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(console, 'info').mockImplementation(() => {});
        const avatar = 'Alice.png.backup.png';
        await createCharacter('Alice.png.backup');
        const character = await getCharacter(avatar);

        expect((await saveCharacter(character, avatar)).status).toBe(200);
        const attributeResponse = await postJson('/api/characters/edit-attribute', {
            avatar_url: avatar,
            ch_name: character.name,
            field: 'creator',
            value: 'Somebody',
        });

        expect(attributeResponse.status).toBe(200);
        expect(fs.existsSync(path.join(directories.characters, avatar))).toBe(true);
        expect(fs.existsSync(path.join(directories.characters, 'Alice.backup.png.png'))).toBe(false);
        expect(decodeCardChunks(fs.readFileSync(path.join(directories.characters, avatar))).every(chunk => chunk.card.creator === 'Somebody')).toBe(true);
    });

    test('does not alias a non-PNG filename onto another card', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(console, 'info').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        await createAlice();
        const alicePath = path.join(directories.characters, 'Alice.png');
        const aliceBefore = fs.readFileSync(alicePath);
        fs.copyFileSync(alicePath, path.join(directories.characters, 'Alice.jpg'));

        const response = await postJson('/api/characters/merge-attributes', {
            avatar: 'Alice.jpg',
            creator: 'Somebody',
        });

        expect(response.status).toBe(400);
        expect(fs.readFileSync(alicePath).equals(aliceBefore)).toBe(true);
    });

    test('refuses a protected card path that was replaced by a symlink', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(console, 'info').mockImplementation(() => {});
        await createAlice();
        const cardPath = path.join(directories.characters, 'Alice.png');
        const outsidePath = path.join(tempRoot, 'outside.png');
        fs.copyFileSync(cardPath, outsidePath);
        const outsideBefore = fs.readFileSync(outsidePath);
        fs.unlinkSync(cardPath);
        fs.symlinkSync(outsidePath, cardPath);

        const response = await postJson('/api/characters/merge-attributes', {
            avatar: 'Alice.png',
            creator: 'Somebody',
        });

        expect(response.status).toBe(400);
        expect(fs.lstatSync(cardPath).isSymbolicLink()).toBe(true);
        expect(fs.readFileSync(outsidePath).equals(outsideBefore)).toBe(true);
    });

    test('deletes chats under the existing dotted-card owner name', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(console, 'info').mockImplementation(() => {});
        const avatar = 'Alice.png.backup.png';
        await createCharacter('Alice.png.backup');
        const chatDirectory = path.join(directories.chats, 'Alice.backup.png');
        fs.mkdirSync(chatDirectory, { recursive: true });
        fs.writeFileSync(path.join(chatDirectory, 'chat.jsonl'), '{}\n');

        const response = await postJson('/api/characters/delete', {
            avatar_url: avatar,
            delete_chats: true,
        });

        expect(response.status).toBe(200);
        expect(fs.existsSync(path.join(directories.characters, avatar))).toBe(false);
        expect(fs.existsSync(chatDirectory)).toBe(false);
    });

    describePosix('POSIX character filenames', () => {
        test('deletes a character and its chats when the filename contains a pipe', async () => {
            const owner = 'Alice | Test';
            const avatar = `${owner}.png`;
            const avatarPath = path.join(directories.characters, avatar);
            const chatDirectory = path.join(directories.chats, owner);
            fs.writeFileSync(avatarPath, 'avatar');
            fs.mkdirSync(chatDirectory, { recursive: true });
            fs.writeFileSync(path.join(chatDirectory, 'chat.jsonl'), '{}\n');

            const response = await postJson('/api/characters/delete', {
                avatar_url: avatar,
                delete_chats: true,
            });

            expect(response.status).toBe(200);
            expect(fs.existsSync(avatarPath)).toBe(false);
            expect(fs.existsSync(chatDirectory)).toBe(false);
        });
    });

    describeWindows('Windows character filenames', () => {
        test('sanitises forbidden characters like pipes and question marks for Windows', () => {
            const sanitised = sanitiseFilenameForWindows('Alice | Test?');
            expect(sanitised).toBe('Alice _ Test_');
            expect(sanitised).not.toMatch(/[<>:"/\\|?*]/);
        });
    });

    test('does not delete the chats root for an unsafe character owner', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const avatar = '..png';
        const avatarPath = path.join(directories.characters, avatar);
        const sentinelPath = path.join(directories.chats, 'keep.jsonl');
        fs.writeFileSync(avatarPath, 'avatar');
        fs.writeFileSync(sentinelPath, '{}\n');

        const response = await postJson('/api/characters/delete', {
            avatar_url: avatar,
            delete_chats: true,
        });

        expect(response.status).toBe(403);
        expect(fs.existsSync(avatarPath)).toBe(true);
        expect(fs.existsSync(sentinelPath)).toBe(true);
    });

    function saveCharacter(character, avatarUrl = 'Alice.png') {
        return postJson('/api/characters/edit', {
            avatar_url: avatarUrl,
            ch_name: character.name,
            description: character.description,
            personality: character.personality,
            scenario: character.scenario,
            first_mes: character.first_mes,
            mes_example: character.mes_example,
            creator_notes: character.data.creator_notes,
            system_prompt: character.data.system_prompt,
            post_history_instructions: character.data.post_history_instructions,
            creator: character.data.creator,
            character_version: character.data.character_version,
            alternate_greetings: character.data.alternate_greetings,
            tags: character.tags.join(','),
            talkativeness: character.talkativeness,
            fav: String(character.fav),
            world: character.data.extensions.world,
            depth_prompt_prompt: character.data.extensions.depth_prompt.prompt,
            depth_prompt_depth: character.data.extensions.depth_prompt.depth,
            depth_prompt_role: character.data.extensions.depth_prompt.role,
            chat: character.chat,
            create_date: character.create_date,
            json_data: character.json_data,
        });
    }

    async function createAlice() {
        return createCharacter('Alice');
    }

    async function createCharacter(name) {
        const response = await postJson('/api/characters/create', {
            ch_name: name,
            file_name: name,
        });
        expect(response.status).toBe(200);
    }

    function postJson(resource, body = {}) {
        return fetch(`${baseUrl}${resource}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    let uploadSequence = 0;
    async function importCard(fileType, bytes) {
        const upload = `upload-${uploadSequence++}`;
        fs.writeFileSync(path.join(tempRoot, upload), bytes);
        const response = await postJson('/api/characters/import', { upload, file_type: fileType });
        expect(response.status).toBe(200);
        const result = await response.json();
        expect(result.error).toBeUndefined();
        return result.file_name;
    }

    async function zip(entries) {
        const archive = archiver('zip');
        const chunks = [];
        archive.on('data', chunk => chunks.push(chunk));
        for (const [name, bytes] of Object.entries(entries)) archive.append(bytes, { name });
        await archive.finalize();
        return Buffer.concat(chunks);
    }

    async function getCharacter(avatarUrl) {
        const response = await postJson('/api/characters/get', { avatar_url: avatarUrl });
        expect(response.status).toBe(200);
        return response.json();
    }

    function addAncillaryChunks(cardPath) {
        const chunks = extract(new Uint8Array(fs.readFileSync(cardPath)));
        const firstImageDataChunk = chunks.findIndex(chunk => chunk.name === 'IDAT');
        chunks.splice(firstImageDataChunk, 0, PNGtext.encode('Comment', 'preserve this metadata'));
        fs.writeFileSync(cardPath, Buffer.from(encode(chunks)));
    }

    function nonCardChunks(image) {
        return extract(new Uint8Array(image))
            .filter(chunk => !isCardChunk(chunk))
            .map(chunk => ({ name: chunk.name, data: Buffer.from(chunk.data) }));
    }

    function decodeCardChunks(image) {
        return extract(new Uint8Array(image))
            .filter(isCardChunk)
            .map(chunk => {
                const decoded = PNGtext.decode(chunk.data);
                return {
                    keyword: decoded.keyword.toLowerCase(),
                    card: JSON.parse(Buffer.from(decoded.text, 'base64').toString('utf8')),
                };
            });
    }

    function isCardChunk(chunk) {
        if (chunk.name !== 'tEXt') {
            return false;
        }
        const keyword = PNGtext.decode(chunk.data).keyword.toLowerCase();
        return keyword === 'chara' || keyword === 'ccv3';
    }

    function delay() {
        return new Promise(resolve => setTimeout(resolve, 25));
    }
});
