/* global globalThis */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import Handlebars from 'handlebars';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import extract from 'png-chunks-extract';
import textChunk from 'png-chunk-text';
import { fileURLToPath } from 'node:url';

import '../src/fetch-patch.js';
import { read as readCard, write as writeCard } from '../src/character-card-parser.js';
import { setConfigFilePath } from '../src/util.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = path.join(repoRoot, 'default/content/home-characters/manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const diskCacheEnvironmentKey = 'SILLYTAVERN_PERFORMANCE_USEDISKCACHE';
const originalDiskCacheSetting = process.env[diskCacheEnvironmentKey];
process.env[diskCacheEnvironmentKey] = 'false';
jest.setTimeout(30000);
setConfigFilePath(path.join(repoRoot, 'default/config.yaml'));

const { initialiseRoleplayAccount } = await import('../src/roleplay-store.js');
const { isValidWorldInfoData } = await import('../src/endpoints/worldinfo.js');
const { router: charactersRouter, unsetPrivateFields } = await import('../src/endpoints/characters.js');
const {
    HOME_CHARACTER_EXPRESSION_NAMES,
    HOME_CHARACTER_MARKER,
    HOME_CHARACTER_SPRITE_ROOT,
    loadHomeCharacterManifest,
    provisionHomeCharacterSpritePack,
} = await import('../src/home-characters.js');

const readPublic = (...segments) => fs.readFileSync(path.join(repoRoot, 'public', ...segments), 'utf8');

function extractFunctionSource(source, signature) {
    const start = source.indexOf(signature);
    if (start < 0) throw new Error(`Missing signature: ${signature}`);
    const bodyStart = source.indexOf('{', start);
    let depth = 0;
    for (let index = bodyStart; index < source.length; index++) {
        if (source[index] === '{') depth++;
        else if (source[index] === '}') {
            depth--;
            if (depth === 0) return source.slice(start, index + 1);
        }
    }
    throw new Error(`Unterminated function: ${signature}`);
}

describe('Bundled Home roleplay character: Mecha-Kris', () => {
    describe('bundled package, card integrity and non-assistant boundary', () => {
        test('manifest, card.png, card.json and lorebook.json preserve all roleplay fields without assistant metadata', () => {
            const loaded = loadHomeCharacterManifest();
            expect(loaded.version).toBe(1);
            expect(loaded.characters).toHaveLength(1);

            const entry = loaded.byId.get('mecha-kris');
            expect(entry).toBeDefined();
            expect(entry.name).toBe('Mecha-Kris');
            expect(entry.version).toBe('1.0');
            expect(entry.lorebookName).toBe('Mecha-Kris\u2019 World');
            expect(entry.lorebookEntryCount).toBe(49);
            expect(entry.purrksCount).toBe(6);
            expect(entry.alternateGreetingCount).toBe(8);
            expect(entry.tags).toHaveLength(9);

            const cardJson = JSON.parse(fs.readFileSync(entry.cardJsonPath, 'utf8'));
            const pngBuffer = fs.readFileSync(entry.cardPath);
            const pngCard = JSON.parse(readCard(pngBuffer));

            // Non-assistant verification across both PNG and JSON payloads
            expect(pngCard.data.extensions.neconyan_assistant).toBeUndefined();
            expect(cardJson.data.extensions.neconyan_assistant).toBeUndefined();
            expect(JSON.stringify(pngCard)).not.toContain('neconyan_assistant');
            expect(JSON.stringify(cardJson)).not.toContain('neconyan_assistant');

            // Home character marker and cleared personal runtime fields
            expect(pngCard.data.extensions.neconyan_home_character).toEqual({ id: 'mecha-kris', version: '1.0' });
            expect(pngCard.chat).toBe('');
            expect(pngCard.fav).toBe(false);
            expect(pngCard.data.extensions.fav).toBe(false);
            expect(pngCard.create_date).toBe('');

            // Roleplay fields, Purrks, alternate greetings, depth prompt, tags, and 49-entry character_book
            expect(pngCard.name).toBe('Mecha-Kris');
            expect(pngCard.data.name).toBe('Mecha-Kris');
            expect(pngCard.data.creator).toBe('purachina');
            expect(pngCard.data.character_version).toBeTruthy();
            expect(pngCard.data.description.length).toBeGreaterThan(200);
            expect(pngCard.data.personality.length).toBeGreaterThan(20);
            expect(pngCard.data.scenario.length).toBeGreaterThan(20);
            expect(pngCard.data.first_mes.length).toBeGreaterThan(200);
            expect(pngCard.data.mes_example.length).toBeGreaterThan(200);
            expect(pngCard.data.creator_notes.length).toBeGreaterThan(50);
            expect(pngCard.data.alternate_greetings).toHaveLength(8);
            expect(pngCard.data.tags).toEqual([
                'Male',
                'Robot',
                'Synthetic',
                'Cyberpunk',
                'Magical Realism',
                'Sci-Fi',
                'Slice of Life',
                'Original Character',
                'AnyPOV',
            ]);
            expect(pngCard.data.extensions.depth_prompt).toEqual(expect.objectContaining({
                depth: 4,
                role: 'system',
                prompt: expect.any(String),
            }));
            expect(pngCard.data.extensions.world).toBe('Mecha-Kris\u2019 World');
            expect(pngCard.data.extensions.neconyan_purrks.enabled).toBe(true);
            expect(pngCard.data.extensions.neconyan_purrks.items).toHaveLength(6);
            expect(pngCard.data.extensions.neconyan_purrks.items.map(item => item.id)).toEqual([
                'chassis-voice-stims',
                'deadpan-absurd-lies',
                'patient-tutor-mode',
                'hair-trigger-cruel-snap',
                'branching-media-rants',
                'tether-surge-spiral',
            ]);
            expect(pngCard.data.character_book.name).toBe('Mecha-Kris\u2019 World');
            expect(pngCard.data.character_book.entries).toHaveLength(49);
            expect(pngCard.data.character_book.entries[0].comment).toBe('The Dream Haze');

            // Both CCv2 (chara) and CCv3 (ccv3) tEXt chunks exist and match card.json
            const chunks = extract(pngBuffer).filter(chunk => chunk.name === 'tEXt').map(chunk => textChunk.decode(chunk.data));
            const charaChunk = chunks.find(chunk => chunk.keyword === 'chara');
            const ccv3Chunk = chunks.find(chunk => chunk.keyword === 'ccv3');
            expect(charaChunk).toBeDefined();
            expect(ccv3Chunk).toBeDefined();
            const parsedChara = JSON.parse(Buffer.from(charaChunk.text, 'base64').toString('utf8'));
            const parsedCcv3 = JSON.parse(Buffer.from(ccv3Chunk.text, 'base64').toString('utf8'));
            expect(parsedChara.data.extensions.neconyan_home_character).toEqual({ id: 'mecha-kris', version: '1.0' });
            expect(parsedCcv3.spec).toBe('chara_card_v3');
            expect(parsedCcv3.data.extensions.neconyan_home_character).toEqual({ id: 'mecha-kris', version: '1.0' });
            expect(parsedChara.data.character_book.entries).toHaveLength(49);
            expect(parsedCcv3.data.character_book.entries).toHaveLength(49);
            expect(parsedChara.data.extensions.neconyan_purrks.items).toEqual(cardJson.data.extensions.neconyan_purrks.items);

            // Standalone lorebook integrity
            const lorebook = JSON.parse(fs.readFileSync(entry.lorebookPath, 'utf8'));
            expect(isValidWorldInfoData(lorebook)).toBe(true);
            expect(lorebook.name).toBe('Mecha-Kris\u2019 World');
            expect(Object.keys(lorebook.entries)).toHaveLength(49);
            expect(lorebook.entries['0'].comment).toBe('The Dream Haze');

            // All 28 canonical WebP expression sprites are bundled and valid WebP files
            expect(fs.existsSync(entry.expressionsPath)).toBe(true);
            const bundledExpressions = fs.readdirSync(entry.expressionsPath).sort();
            expect(bundledExpressions).toEqual(HOME_CHARACTER_EXPRESSION_NAMES.map(name => `${name}.webp`).sort());
            for (const file of bundledExpressions) {
                const header = fs.readFileSync(path.join(entry.expressionsPath, file)).subarray(0, 12);
                expect(header.subarray(0, 4).toString('ascii')).toBe('RIFF');
                expect(header.subarray(8, 12).toString('ascii')).toBe('WEBP');
            }
        });

        test('unsetPrivateFields strips forged neconyan_home_character metadata unless explicitly preserved', () => {
            const forged = {
                name: 'Spoofed',
                fav: true,
                chat: 'old chat',
                data: {
                    extensions: {
                        fav: true,
                        neconyan_assistant: { id: 'miso-female', version: 2 },
                        neconyan_home_character: { id: 'mecha-kris', version: '1.0' },
                    },
                },
            };

            const stripped = structuredClone(forged);
            unsetPrivateFields(stripped);
            expect(stripped.fav).toBe(false);
            expect(stripped.chat).toBeUndefined();
            expect(stripped.data.extensions.neconyan_assistant).toBeUndefined();
            expect(stripped.data.extensions.neconyan_home_character).toBeUndefined();

            const preserved = structuredClone(forged);
            unsetPrivateFields(preserved, { preserveHomeCharacterMetadata: true });
            expect(preserved.data.extensions.neconyan_assistant).toBeUndefined();
            expect(preserved.data.extensions.neconyan_home_character).toEqual({ id: 'mecha-kris', version: '1.0' });
        });
    });

    describe('lazy-on-open API, stays-deleted behaviour and managed sprite pack', () => {
        let baseUrl;
        let directories;
        let server;
        let tempRoot;

        beforeAll(async () => {
            jest.spyOn(console, 'info').mockImplementation(() => {});
            const app = express();
            app.use(express.json({ limit: '10mb' }));
            app.use((request, _response, next) => {
                request.user = { profile: { handle: 'home-character-test' }, directories };
                next();
            });
            app.use('/api/characters', charactersRouter);
            await new Promise((resolve, reject) => {
                server = app.listen(0, '127.0.0.1', resolve);
                server.once('error', reject);
            });
            baseUrl = `http://127.0.0.1:${server.address().port}`;
            server.keepAliveTimeout = 0;
        });

        beforeEach(() => {
            tempRoot = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-home-character-')), 'home-character-test');
            globalThis.DATA_ROOT = tempRoot;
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
            Object.values(directories).forEach(directory => fs.mkdirSync(directory, { recursive: true }));
            initialiseRoleplayAccount({ owner: 'home-character-test', directories });
        });

        afterEach(() => {
            if (tempRoot) fs.rmSync(path.dirname(tempRoot), { recursive: true, force: true });
            delete globalThis.DATA_ROOT;
        });

        afterAll(async () => {
            if (server?.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
            jest.restoreAllMocks();
            if (originalDiskCacheSetting === undefined) delete process.env[diskCacheEnvironmentKey];
            else process.env[diskCacheEnvironmentKey] = originalDiskCacheSetting;
        });

        test('fresh account has no Mecha-Kris card or lorebook until deliberately opened', async () => {
            const catalogResponse = await fetch(`${baseUrl}/api/characters/home`);
            expect(catalogResponse.status).toBe(200);
            const catalog = await catalogResponse.json();
            expect(catalog.version).toBe(manifest.version);
            expect(catalog.characters).toHaveLength(1);
            expect(catalog.characters[0]).toEqual(expect.objectContaining({
                id: 'mecha-kris',
                name: 'Mecha-Kris',
                installed: false,
                installedAvatar: null,
                spriteCount: 28,
                lorebookName: 'Mecha-Kris\u2019 World',
                lorebookEntryCount: 49,
                purrksCount: 6,
                alternateGreetingCount: 8,
            }));

            // Zero boot-time or catalog-time seeding
            expect(fs.readdirSync(directories.characters)).toEqual([]);
            expect(fs.readdirSync(directories.worlds)).toEqual([]);

            // Portrait endpoint serves bundled PNG and rejects unknown IDs
            const portraitResponse = await fetch(`${baseUrl}/api/characters/home/mecha-kris/portrait`);
            expect(portraitResponse.status).toBe(200);
            expect(portraitResponse.headers.get('content-type')).toContain('image/png');
            expect((await portraitResponse.arrayBuffer()).byteLength).toBeGreaterThan(1024);

            const missingPortrait = await fetch(`${baseUrl}/api/characters/home/unknown-id/portrait`);
            expect(missingPortrait.status).toBe(404);
        });

        test('lazy install creates card + 49-entry lorebook, re-open reuses edited/renamed card, delete stays deleted, deliberate re-open recreates card without duplicating lorebook', async () => {
            // 1. First deliberate open
            const firstResponse = await fetch(`${baseUrl}/api/characters/home/install`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: 'mecha-kris' }),
            });
            expect(firstResponse.status).toBe(200);
            const first = await firstResponse.json();
            expect(first).toEqual(expect.objectContaining({
                id: 'mecha-kris',
                version: '1.0',
                created: true,
                lorebookCreated: true,
                lorebookName: 'Mecha-Kris\u2019 World',
                spriteFolder: `${HOME_CHARACTER_SPRITE_ROOT}/mecha-kris`,
                spriteCount: 28,
            }));
            expect(first.avatar).toMatch(/\.png$/);

            const provisionedSprites = fs.readdirSync(path.join(directories.characters, first.spriteFolder))
                .filter(name => name.endsWith('.webp'))
                .sort();
            expect(provisionedSprites).toEqual(HOME_CHARACTER_EXPRESSION_NAMES.map(name => `${name}.webp`).sort());
            const spriteMarker = JSON.parse(fs.readFileSync(path.join(directories.characters, first.spriteFolder, HOME_CHARACTER_MARKER), 'utf8'));
            expect(spriteMarker).toEqual(expect.objectContaining({ id: 'mecha-kris', version: '1.0', spriteCount: 28 }));

            const characterFiles = fs.readdirSync(directories.characters).filter(name => name.endsWith('.png'));
            expect(characterFiles).toEqual([first.avatar]);

            const worldFiles = fs.readdirSync(directories.worlds).filter(name => name.endsWith('.json'));
            expect(worldFiles).toEqual(['Mecha-Kris\u2019 World.json']);
            const createdLorebook = JSON.parse(fs.readFileSync(path.join(directories.worlds, worldFiles[0]), 'utf8'));
            expect(Object.keys(createdLorebook.entries)).toHaveLength(49);

            const installedCardPath = path.join(directories.characters, first.avatar);
            const installedCard = JSON.parse(readCard(fs.readFileSync(installedCardPath)));
            expect(installedCard.data.extensions.neconyan_home_character).toEqual({ id: 'mecha-kris', version: '1.0' });
            expect(installedCard.data.extensions.neconyan_assistant).toBeUndefined();
            expect(installedCard.data.extensions.world).toBe('Mecha-Kris\u2019 World');
            expect(installedCard.data.extensions.neconyan_purrks.items).toHaveLength(6);
            expect(installedCard.data.alternate_greetings).toHaveLength(8);
            expect(installedCard.data.character_book.entries).toHaveLength(49);

            // 2. Edit card + rename file + edit lorebook, then re-open -> reuses existing card without clobbering
            installedCard.data.description = 'User-customised Mecha-Kris description.';
            const renamedAvatar = 'My Renamed Kris.png';
            const renamedCardPath = path.join(directories.characters, renamedAvatar);
            fs.writeFileSync(renamedCardPath, writeCard(fs.readFileSync(installedCardPath), JSON.stringify(installedCard)));
            fs.unlinkSync(installedCardPath);

            createdLorebook.entries['0'].content = 'User-customised Dream Haze lore.';
            fs.writeFileSync(path.join(directories.worlds, worldFiles[0]), JSON.stringify(createdLorebook, null, 2));

            const secondResponse = await fetch(`${baseUrl}/api/characters/home/install`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: 'mecha-kris' }),
            });
            expect(secondResponse.status).toBe(200);
            const second = await secondResponse.json();
            expect(second).toEqual(expect.objectContaining({
                id: 'mecha-kris',
                avatar: renamedAvatar,
                created: false,
                lorebookCreated: false,
                lorebookName: 'Mecha-Kris\u2019 World',
            }));
            expect(fs.readdirSync(directories.characters).filter(name => name.endsWith('.png'))).toEqual([renamedAvatar]);
            const afterReopenCard = JSON.parse(readCard(fs.readFileSync(renamedCardPath)));
            expect(afterReopenCard.data.description).toBe('User-customised Mecha-Kris description.');
            const afterReopenLorebook = JSON.parse(fs.readFileSync(path.join(directories.worlds, worldFiles[0]), 'utf8'));
            expect(afterReopenLorebook.entries['0'].content).toBe('User-customised Dream Haze lore.');

            // 3. Delete character -> stays deleted across subsequent catalog reads (never auto-recreated)
            fs.unlinkSync(renamedCardPath);
            const afterDeleteCatalog = await (await fetch(`${baseUrl}/api/characters/home`)).json();
            expect(afterDeleteCatalog.characters[0].installed).toBe(false);
            expect(afterDeleteCatalog.characters[0].installedAvatar).toBeNull();
            expect(fs.readdirSync(directories.characters).filter(name => name.endsWith('.png'))).toEqual([]);
            expect(fs.readdirSync(directories.worlds).filter(name => name.endsWith('.json'))).toEqual(['Mecha-Kris\u2019 World.json']);

            // 4. Deliberate re-open after delete recreates card without duplicating or overwriting existing lorebook
            const thirdResponse = await fetch(`${baseUrl}/api/characters/home/install`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: 'mecha-kris' }),
            });
            expect(thirdResponse.status).toBe(200);
            const third = await thirdResponse.json();
            expect(third.created).toBe(true);
            expect(third.lorebookCreated).toBe(false);
            expect(fs.readdirSync(directories.characters).filter(name => name.endsWith('.png'))).toEqual([third.avatar]);
            expect(fs.readdirSync(directories.worlds).filter(name => name.endsWith('.json'))).toEqual(['Mecha-Kris\u2019 World.json']);
            const preservedLorebook = JSON.parse(fs.readFileSync(path.join(directories.worlds, 'Mecha-Kris\u2019 World.json'), 'utf8'));
            expect(preservedLorebook.entries['0'].content).toBe('User-customised Dream Haze lore.');
        });

        test('concurrent first-install calls share the per-account lock and never create duplicates', async () => {
            const [resA, resB] = await Promise.all([
                fetch(`${baseUrl}/api/characters/home/install`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ id: 'mecha-kris' }),
                }),
                fetch(`${baseUrl}/api/characters/home/install`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ id: 'mecha-kris' }),
                }),
            ]);
            expect(resA.status).toBe(200);
            expect(resB.status).toBe(200);
            const bodyA = await resA.json();
            const bodyB = await resB.json();
            expect(bodyA.avatar).toBe(bodyB.avatar);
            expect([bodyA.created, bodyB.created].sort()).toEqual([false, true]);
            expect(fs.readdirSync(directories.characters).filter(name => name.endsWith('.png'))).toEqual([bodyA.avatar]);
            expect(fs.readdirSync(directories.worlds).filter(name => name.endsWith('.json'))).toEqual(['Mecha-Kris\u2019 World.json']);
        });

        test('managed sprite pack provisions canonical WebP sprites, preserves unmarked user folders and syncs added sprites', async () => {
            const fakeBundleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-home-sprites-'));
            try {
                const spritesDir = path.join(fakeBundleRoot, 'expressions');
                fs.mkdirSync(spritesDir, { recursive: true });
                const entry = {
                    id: 'mecha-kris',
                    version: '1.0',
                    expressionsPath: spritesDir,
                };

                // Empty expressions folder during development degrades cleanly without creating an empty user folder
                const emptyResult = await provisionHomeCharacterSpritePack(directories, entry);
                expect(emptyResult).toEqual({
                    path: '',
                    created: false,
                    spriteCount: 0,
                    complete: false,
                });
                expect(fs.existsSync(path.join(directories.characters, HOME_CHARACTER_SPRITE_ROOT))).toBe(false);

                // Pre-existing unmarked user folder must NEVER be overwritten
                const unmarkedDir = path.join(directories.characters, HOME_CHARACTER_SPRITE_ROOT, 'mecha-kris');
                fs.mkdirSync(unmarkedDir, { recursive: true });
                fs.writeFileSync(path.join(unmarkedDir, 'neutral.webp'), Buffer.from('user-custom-sprite'));

                // Drop in bundled sprites and provision -> allocates mecha-kris-1 with marker
                for (const name of ['neutral', 'joy', 'anger']) {
                    fs.writeFileSync(path.join(spritesDir, `${name}.webp`), Buffer.from(`bundled-${name}`));
                }
                const provisioned = await provisionHomeCharacterSpritePack(directories, entry);
                expect(provisioned).toEqual({
                    path: `${HOME_CHARACTER_SPRITE_ROOT}/mecha-kris-1`,
                    created: true,
                    spriteCount: 3,
                    complete: false,
                });
                expect(fs.readFileSync(path.join(unmarkedDir, 'neutral.webp'), 'utf8')).toBe('user-custom-sprite');

                const managedDir = path.join(directories.characters, provisioned.path);
                const marker = JSON.parse(fs.readFileSync(path.join(managedDir, HOME_CHARACTER_MARKER), 'utf8'));
                expect(marker).toEqual(expect.objectContaining({ id: 'mecha-kris', version: '1.0', spriteCount: 3 }));

                // Adding remaining sprites up to 28 syncs into the same managed folder without deleting user additions
                fs.writeFileSync(path.join(managedDir, 'user-extra.webp'), Buffer.from('keep-me'));
                for (const name of HOME_CHARACTER_EXPRESSION_NAMES) {
                    fs.writeFileSync(path.join(spritesDir, `${name}.webp`), Buffer.from(`bundled-${name}`));
                }
                const synced = await provisionHomeCharacterSpritePack(directories, entry);
                expect(synced).toEqual({
                    path: `${HOME_CHARACTER_SPRITE_ROOT}/mecha-kris-1`,
                    created: false,
                    spriteCount: 28,
                    complete: true,
                });
                expect(fs.readFileSync(path.join(managedDir, 'user-extra.webp'), 'utf8')).toBe('keep-me');
                expect(fs.readFileSync(path.join(managedDir, 'surprise.webp'), 'utf8')).toBe('bundled-surprise');
            } finally {
                fs.rmSync(fakeBundleRoot, { recursive: true, force: true });
            }
        });
    });

    describe('Home UI template, CSS and client activation contracts', () => {
        test('welcomePanelOnboarding renders Featured roleplay character distinctly below Assistants and supports collapse', () => {
            const template = Handlebars.compile(readPublic('scripts/templates/welcomePanelOnboarding.html'));
            const html = template({
                empty: true,
                welcomePanelMode: 'full',
                homeCharactersCollapsed: false,
                homeCharacters: [{
                    id: 'mecha-kris',
                    name: 'Mecha-Kris',
                    tagline: 'Bespoke Rain-Shadow synthetic with eleven loud cats',
                    summary: 'Blunt, literal, quick-tempered synthetic in an oversized green hoodie.',
                    portrait: '/api/characters/home/mecha-kris/portrait?v=abc',
                    portraitAlt: 'Mecha-Kris',
                    lorebookSummary: 'Mecha-Kris\u2019 World (49 entries)',
                    purrksSummary: '6 Purrks',
                    greetingsSummary: '9 greetings',
                    displayTags: ['Male', 'Robot', 'Synthetic', 'Cyberpunk', 'Magical Realism', 'Sci-Fi'],
                    tagsAriaLabel: 'Character tags',
                    openLabel: 'Open',
                    openAriaLabel: 'Open Mecha-Kris in Roleplay',
                    installed: false,
                    installedAvatar: '',
                }],
            });

            expect(html).toContain('data-home-character-picker');
            expect(html).toContain('Featured roleplay character');
            expect(html).toContain('Roleplay character');
            expect(html).toContain('data-action="collapse-home-characters"');
            expect(html).toContain('data-home-character-open data-home-character-id="mecha-kris"');
            // Open is the same Home action button as 'Choose a character', primary under the same condition.
            const actionButtonClasses = source => [...source.matchAll(/<button type="button" class="([^"]+)"[^>]*(data-action="open-characters-menu"|data-home-character-open)/g)]
                .map(match => [match[2], match[1].trim().split(/\s+/).sort().join(' ')]);
            expect(actionButtonClasses(html)).toEqual([
                ['data-action="open-characters-menu"', 'menu_button neconyan-home-primary welcomeActionButton'],
                ['data-home-character-open', 'menu_button neconyan-home-primary welcomeActionButton'],
            ]);
            const withActiveChat = template({ empty: true, welcomePanelMode: 'full', hasActiveChat: true, homeCharacters: [{ id: 'mecha-kris', name: 'Mecha-Kris' }] });
            expect(actionButtonClasses(withActiveChat).map(([, classes]) => classes)).toEqual([
                'menu_button welcomeActionButton',
                'menu_button welcomeActionButton',
            ]);
            expect(readPublic('scripts/startup-templates.js')).toContain('{{#unless @root.hasActiveChat}}neconyan-home-primary{{/unless}}" data-home-character-open');
            expect(html).toMatch(/<div class="neconyan-home-actions neconyan-home-character-actions">\s*<button[^>]*data-home-character-open/);
            expect(html).toContain('Mecha-Kris\u2019 World (49 entries)');
            expect(html).toContain('6 Purrks');
            expect(html).toContain('9 greetings');
            expect(html).toContain('aria-label="Character tags"');
            expect(html.indexOf('neconyan-assistant-picker')).toBeLessThan(html.indexOf('neconyan-home-characters'));
            expect(html.indexOf('neconyan-home-characters')).toBeLessThan(html.indexOf('welcomeRecentShell'));
            // The tag list label is translated like every other caption, and the built bundle matches the template.
            const welcomeSource = readPublic('scripts/welcome-screen.js');
            expect(welcomeSource).toContain('tagsAriaLabel: t`Character tags`');
            expect(html).toContain('deleting them later keeps them deleted.');
            expect(readPublic('scripts/startup-templates.js')).toContain('deleting them later keeps them deleted.');

            const collapsedHtml = template({
                empty: true,
                welcomePanelMode: 'full',
                homeCharactersCollapsed: true,
                homeCharacters: [{ id: 'mecha-kris', name: 'Mecha-Kris' }],
            });
            expect(collapsedHtml).toContain('neconyan-home-characters neconyan-cat-panel is-collapsed');
            expect(collapsedHtml).toContain('aria-expanded="false"');

            const withoutCharacters = template({ empty: true, welcomePanelMode: 'full', homeCharacters: [] });
            expect(withoutCharacters).not.toContain('data-home-character-picker');
        });

        test('Home character CSS uses accent-aware tokens, zero hex colours, zero !important and hides in listOnly mode', () => {
            const homeCss = readPublic('css/neconyan-home.css');
            const compactCss = readPublic('css/neconyan-home-compact.css');
            const bgCss = readPublic('css/neconyan-background-controls.css');

            const sectionStart = homeCss.indexOf('.neconyan-home-character-choices {');
            const sectionEnd = homeCss.indexOf('@media (prefers-reduced-motion: reduce)', sectionStart);
            expect(sectionStart).toBeGreaterThan(-1);
            expect(sectionEnd).toBeGreaterThan(sectionStart);
            const sectionCss = homeCss.slice(sectionStart, sectionEnd);

            expect(sectionCss).not.toMatch(/#[0-9a-f]{3,8}\b/i);
            expect(sectionCss).not.toContain('!important');
            expect(sectionCss).not.toContain('//');
            expect(sectionCss).toContain('var(--neco-ginger)');
            expect(sectionCss).toContain('var(--neco-ginger-hover)');
            // Open borrows the Home action button, so no stylesheet keeps a look of its own for it.
            expect(sectionCss).toContain('.neconyan-home-character-card > .neconyan-home-character-actions { grid-area: action;');
            for (const sheet of [homeCss, compactCss, readPublic('css/neconyan-calico.css')]) {
                expect(sheet).not.toContain('neconyan-home-character-open');
            }
            expect(homeCss).toContain('.welcomePanel--listOnly > :is(.neconyan-assistant-picker, .neconyan-home-characters) { display: none; }');
            expect(compactCss).toContain('.welcomePanel--compact .neconyan-home-characters');
            expect(bgCss).toContain('.neconyan-home-characters');
        });

        test('activateInstalledHomeCharacter wires Roleplay selection, World Info refresh and optional sprite override without touching assistant state', async () => {
            const source = readPublic('scripts/welcome-screen.js');
            const fnSource = extractFunctionSource(source, 'async function activateInstalledHomeCharacter(');
            expect(fnSource).not.toContain('syncNeconyanAssistantTools');
            expect(fnSource).not.toContain('assistantAvatarKey');
            expect(fnSource).not.toContain('assistantVariantKey');
            expect(fnSource).toContain('updateWorldInfoList');

            const calls = [];
            const storage = new Map();
            const extension_settings = { expressionOverrides: [] };
            let activeMode = 'conversation';
            let savedExpression = null;
            const context = vm.createContext({
                extension_settings,
                accountStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
                characters: [{ avatar: 'Mecha-Kris.png', name: 'Mecha-Kris' }],
                chat: [{ name: 'Mecha-Kris', is_user: false, is_system: false, mes: 'Hey.' }],
                this_chid: -1,
                getCurrentUserHandle: () => 'default-user',
                getSavedMessageExpression: () => savedExpression,
                assertHomeCharacterOpeningCurrent: () => {},
                flushCharacterSaveDebounced: async () => { calls.push('flush'); },
                getCharacters: async () => { calls.push('getCharacters'); },
                saveSettings: async () => { calls.push('saveSettings'); return true; },
                saveSettingsDebounced: () => { calls.push('saveSettingsDebounced'); },
                selectCharacterById: async (index, options) => {
                    calls.push(['selectCharacterById', index, options]);
                    context.this_chid = index;
                    return true;
                },
                setActiveCharacter: avatar => { calls.push(['setActiveCharacter', avatar]); },
                activateNeconyanModeFromWelcome: async mode => { activeMode = mode; calls.push(['activateNeconyanModeFromWelcome', mode]); },
                hideWelcomeHome: () => { calls.push('hideWelcomeHome'); },
                focusSendTextarea: () => { calls.push('focusSendTextarea'); },
                document: { getElementById: () => null },
                NeconyanShell: {
                    getActiveMode: () => activeMode,
                    closeWorkspace: () => { calls.push('closeWorkspace'); },
                },
                t: strings => strings.join(''),
                uiText: text => text,
                console,
                // Stubs throw outer-realm errors, so instanceof Error inside the VM must see that same constructor.
                Error,
            });

            // Replace dynamic imports with injected stubs in VM
            const vmSource = fnSource
                .replace(
                    'await import(\'./world-info.js\')',
                    '({ updateWorldInfoList: async () => { calls.push("updateWorldInfoList"); } })',
                )
                .replace(
                    'await import(\'./extensions/expressions/index.js\')',
                    '({ sendExpressionCall: async (folder, label, opts) => { calls.push(["sendExpressionCall", folder, label, opts]); return true; } })',
                );
            context.calls = calls;
            vm.runInContext(vmSource, context);

            // Case 1: with spriteFolder provisioned -> links override and displays initial neutral sprite
            await context.activateInstalledHomeCharacter(
                { avatar: 'Mecha-Kris.png', spriteFolder: 'Neconyan Characters/mecha-kris', created: true },
                { account: 'default-user', generation: 1, isCurrent: () => true },
            );
            expect(extension_settings.expressionOverrides).toEqual([
                { name: 'Mecha-Kris', path: 'Neconyan Characters/mecha-kris' },
            ]);
            expect(calls).toEqual([
                'flush',
                'getCharacters',
                'saveSettings',
                'updateWorldInfoList',
                ['selectCharacterById', 0, { switchMenu: false }],
                ['setActiveCharacter', 'Mecha-Kris.png'],
                'saveSettingsDebounced',
                ['activateNeconyanModeFromWelcome', 'roleplay'],
                'closeWorkspace',
                'hideWelcomeHome',
                ['sendExpressionCall', 'Neconyan Characters/mecha-kris', 'neutral', { force: true }],
                'focusSendTextarea',
            ]);

            // Case 2: re-open when expression override and saved expression already exist -> does NOT duplicate override or overwrite expression
            savedExpression = { src: '/characters/Neconyan%20Characters/mecha-kris/joy.webp' };
            calls.length = 0;
            await context.activateInstalledHomeCharacter(
                { avatar: 'Mecha-Kris.png', spriteFolder: 'Neconyan Characters/mecha-kris', created: false },
                { account: 'default-user', generation: 2, isCurrent: () => true },
            );
            expect(extension_settings.expressionOverrides).toHaveLength(1);
            expect(calls).not.toContain('saveSettings');
            expect(calls).toContain('updateWorldInfoList');
            expect(calls.some(entry => Array.isArray(entry) && entry[0] === 'sendExpressionCall')).toBe(false);

            // Case 3: without spriteFolder -> adds no expression override and does not call sendExpressionCall
            savedExpression = null;
            extension_settings.expressionOverrides = [];
            calls.length = 0;
            await context.activateInstalledHomeCharacter(
                { avatar: 'Mecha-Kris.png', spriteFolder: '', created: true },
                { account: 'default-user', generation: 3, isCurrent: () => true },
            );
            expect(extension_settings.expressionOverrides).toEqual([]);
            expect(calls).not.toContain('saveSettings');
            expect(calls.some(entry => Array.isArray(entry) && entry[0] === 'sendExpressionCall')).toBe(false);

            // Case 4: a non-Error rejection while the recovery save also fails -> both reasons still surface as an Error
            const saveResults = [];
            context.saveSettings = async () => {
                const saved = saveResults.shift() ?? true;
                calls.push(['saveSettings', saved]);
                return saved;
            };
            context.selectCharacterById = async () => { throw 'workspace swapped'; };
            saveResults.push(true, false);
            extension_settings.expressionOverrides = [];
            calls.length = 0;
            const stringFailure = await context.activateInstalledHomeCharacter(
                { avatar: 'Mecha-Kris.png', spriteFolder: 'Neconyan Characters/mecha-kris', created: true },
                { account: 'default-user', generation: 4, isCurrent: () => true },
            ).then(() => null, reason => reason);
            expect(stringFailure).toBeInstanceOf(Error);
            expect(stringFailure.message).toBe('workspace swapped Expression settings could not be restored; retry before reloading.');
            expect([...stringFailure.messageParts]).toEqual(['workspace swapped', 'Expression settings could not be restored; retry before reloading.']);
            expect(extension_settings.expressionOverrides).toEqual([]);
            expect(calls.filter(entry => Array.isArray(entry) && entry[0] === 'saveSettings')).toEqual([
                ['saveSettings', true],
                ['saveSettings', false],
            ]);

            // Case 5: an Error rejection keeps its identity and gains the same note
            const workspaceError = new Error('workspace swapped');
            context.selectCharacterById = async () => { throw workspaceError; };
            saveResults.push(true, false);
            extension_settings.expressionOverrides = [];
            calls.length = 0;
            const errorFailure = await context.activateInstalledHomeCharacter(
                { avatar: 'Mecha-Kris.png', spriteFolder: 'Neconyan Characters/mecha-kris', created: true },
                { account: 'default-user', generation: 5, isCurrent: () => true },
            ).then(() => null, reason => reason);
            expect(errorFailure).toBe(workspaceError);
            expect(errorFailure.message).toBe('workspace swapped Expression settings could not be restored; retry before reloading.');
            expect([...errorFailure.messageParts]).toEqual(['workspace swapped', 'Expression settings could not be restored; retry before reloading.']);
            expect(extension_settings.expressionOverrides).toEqual([]);
            expect(calls.filter(entry => Array.isArray(entry) && entry[0] === 'saveSettings')).toEqual([
                ['saveSettings', true],
                ['saveSettings', false],
            ]);
        });
    });
});
