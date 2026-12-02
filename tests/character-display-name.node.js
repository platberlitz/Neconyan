/* global globalThis */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { fixture, png as fixturePng } from './roleplay-transactions-fixture.js';
import { read, write } from '../src/character-card-parser.js';
import {
    charaFormatData,
    diskCache,
    mergeCharacterUpdate,
    router as characterRouter,
    toShallow,
} from '../src/endpoints/characters.js';
import {
    downloadChubCharacter,
    enrichChubCharacterCardPng,
    getAttachmentContentDisposition,
    resolveChubCharacterNames,
    router as contentRouter,
} from '../src/endpoints/content-manager.js';
import { searchAccount } from '../src/account-search.js';
import { readContextSourcesSync } from '../src/mewmory/sources.js';
import { createCreatorDraft, creatorCardV3, setCreatorField } from '../public/scripts/creator/model.js';
import { saveCreatorDraft } from '../src/creator/store.js';
import { publishCreatorDraft } from '../src/creator/publish.js';
import { creatorCharacterSource } from '../src/creator/resources.js';
import { withRoleplayAccount } from '../src/roleplay-store.js';
import { captureRoleplayWorldInfo } from '../src/generation/world-info.js';
import { captureRoleplayGroupSpeakers } from '../src/generation/roleplay-workflow-groups.js';

const { getCharacterData } = await import('../src/endpoints/conversation-generation.js');
const { readConversationTarget } = await import('../src/generation/conversation-effects.js');
const { resolveConversationPartners, buildConversationParticipantPlan } = await import('../src/generation/conversation-participants.js');
const { cancelAutoSaves } = await import('../src/endpoints/settings.js');

const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
);

// The character disk cache lives under the data root, so give it a throwaway one.
const previousDataRoot = globalThis.DATA_ROOT;
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'character-display-name-'));
globalThis.DATA_ROOT = dataRoot;
after(() => {
    diskCache.dispose();
    cancelAutoSaves();
    globalThis.DATA_ROOT = previousDataRoot;
    fs.rmSync(dataRoot, { recursive: true, force: true });
});

/** Reads the file name an import client takes from a Content-Disposition header. */
function clientFileName(header) {
    const match = /filename\*=(?:UTF-8'')?([^;]+)|filename="?([^";]+)"?/i.exec(header);
    return decodeURIComponent(match[1] || match[2]);
}

describe('Character Display name & Character name ({{char}}) server storage', () => {
    it('round-trips data.nickname in PNG V2+V3 chunks, toShallow, charaFormatData, and mergeCharacterUpdate', async (t) => {
        const f = fixture(t);
        const dirs = f.scope.directories;
        const card = charaFormatData({
            ch_name: 'Kris | The One Who Purrs',
            ch_nickname: '  Kris  ',
            description: 'Sleeps on keyboards.',
            first_mes: 'Hi, I am {{char}}.',
        }, dirs);
        assert.equal(card.name, 'Kris | The One Who Purrs');
        assert.equal(card.data.name, 'Kris | The One Who Purrs');
        assert.equal(card.data.nickname, 'Kris');
        assert.equal(card.nickname, undefined);

        const png = write(TINY_PNG, JSON.stringify(card));
        const decoded = JSON.parse(read(png));
        assert.equal(decoded.data.name, 'Kris | The One Who Purrs');
        assert.equal(decoded.data.nickname, 'Kris');

        const shallow = toShallow({ ...decoded, avatar: 'Kris.png' });
        assert.equal(shallow.name, 'Kris | The One Who Purrs');
        assert.equal(shallow.data.name, 'Kris | The One Who Purrs');
        assert.equal(shallow.data.nickname, 'Kris');

        const cleared = charaFormatData({
            json_data: JSON.stringify(card),
            ch_name: 'Kris | The One Who Purrs',
            ch_nickname: '   ',
            description: 'Sleeps on keyboards.',
            first_mes: 'Hi, I am {{char}}.',
        }, dirs);
        assert.equal(cleared.data.nickname, undefined);
        assert.equal(toShallow({ ...cleared, avatar: 'Kris.png' }).data.nickname, undefined);

        const avatarPath = path.join(dirs.characters, 'MergeKris.png');
        fs.writeFileSync(avatarPath, write(TINY_PNG, JSON.stringify(cleared)));
        const fakeReq = { user: { directories: dirs, profile: { handle: f.scope.owner } } };
        const merged = await mergeCharacterUpdate(avatarPath, 'MergeKris.png', { data: { nickname: '  Kitty  ' } }, fakeReq);
        assert.equal(merged.ok, true);
        assert.equal(JSON.parse(read(fs.readFileSync(avatarPath))).data.nickname, 'Kitty');

        const unmerged = await mergeCharacterUpdate(avatarPath, 'MergeKris.png', { data: { nickname: '' } }, fakeReq);
        assert.equal(unmerged.ok, true);
        assert.equal(JSON.parse(read(fs.readFileSync(avatarPath))).data.nickname, undefined);
    });

    it('matches both Display name and Character name in account search while displaying Display name', async (t) => {
        const f = fixture(t);
        const dirs = f.scope.directories;
        const card = charaFormatData({
            ch_name: 'Kris | The One Who Purrs',
            ch_nickname: 'Silverpaw',
            description: 'Gentle butler.',
        }, dirs);
        fs.writeFileSync(path.join(dirs.characters, 'Kris.png'), write(TINY_PNG, JSON.stringify(card)));

        const byNickname = await searchAccount(f.scope, 'Silverpaw');
        const nickHit = byNickname.results.find(item => item.id === 'character:Kris.png');
        assert.ok(nickHit);
        assert.equal(nickHit.title, 'Kris | The One Who Purrs');

        const byDisplay = await searchAccount(f.scope, 'One Who Purrs');
        const displayHit = byDisplay.results.find(item => item.id === 'character:Kris.png');
        assert.ok(displayHit);
        assert.equal(displayHit.title, 'Kris | The One Who Purrs');
    });

    it('uses Character name in server World Info, Mewmory, Conversation mode, and Catelier publish', async (t) => {
        const f = fixture(t);
        const dirs = f.scope.directories;
        const card = charaFormatData({
            ch_name: 'Kris | The One Who Purrs',
            ch_nickname: 'Kris',
            description: 'A butler who purrs.',
            first_mes: 'Welcome home, {{user}}.',
        }, dirs);
        fs.writeFileSync(path.join(dirs.characters, 'Nova.png'), write(TINY_PNG, JSON.stringify(card)));

        const worldInfo = captureRoleplayWorldInfo(f.scope, f.scope, f.source(), {
            avatar: 'Nova.png',
            maxContext: 4096,
        });
        assert.equal(worldInfo.speakerNames.character, 'Kris');

        const mewmorySources = readContextSourcesSync(dirs, f.locator, null);
        const mewmoryChar = mewmorySources.find(item => item.type === 'character' && String(item.entityId || '').startsWith('npc:'));
        assert.ok(mewmoryChar);
        assert.equal(mewmoryChar.name, 'Kris');
        assert.ok(mewmoryChar.entityId.startsWith('npc:'));

        const convChar = await getCharacterData({ user: { directories: dirs } }, 'Nova.png');
        assert.equal(convChar.name, 'Kris');
        assert.equal(convChar.displayName, 'Kris | The One Who Purrs');
        assert.equal(convChar.nickname, 'Kris');

        const locked = op => withRoleplayAccount(f.scope, f.scope, op);
        const draft = createCreatorDraft({
            id: 'draft-publish-kris',
            card: creatorCardV3({
                data: {
                    name: 'Kris | The One Who Purrs',
                    nickname: 'Kris',
                    description: 'Friendly cat.',
                    first_mes: 'Hello from {{char}}.',
                },
            }),
        });
        const saved = locked(lease => saveCreatorDraft(lease, draft, null));
        const published = locked(lease => publishCreatorDraft(lease, {
            id: draft.id,
            expectedRevision: saved.revision,
            operationId: 'publish-kris',
        }));
        assert.equal(published.state, 'done');
        const source = locked(lease => creatorCharacterSource(lease, published.avatar));
        assert.equal(source.card.data.name, 'Kris | The One Who Purrs');
        assert.equal(source.card.data.nickname, 'Kris');
    });

    it('publishes a cleared Catelier Character name without the root-level copy older cards carry', async (t) => {
        const f = fixture(t);
        const locked = op => withRoleplayAccount(f.scope, f.scope, op);
        const legacy = { name: 'Kris | The One Who Purrs', nickname: 'Kris', data: { name: 'Kris | The One Who Purrs', description: 'Friendly cat.' } };
        const draft = setCreatorField(createCreatorDraft({ id: 'draft-clear-kris', card: legacy }), 'nickname', '');
        const saved = locked(lease => saveCreatorDraft(lease, draft, null));
        const published = locked(lease => publishCreatorDraft(lease, { id: draft.id, expectedRevision: saved.revision, operationId: 'publish-clear-kris' }));
        assert.equal(published.state, 'done');
        const source = locked(lease => creatorCharacterSource(lease, published.avatar));
        assert.equal(Object.hasOwn(source.card, 'nickname'), false);
        assert.equal(Object.hasOwn(source.card.data, 'nickname'), false);
        const character = await getCharacterData({ user: { directories: f.scope.directories } }, published.avatar);
        assert.equal(character.name, 'Kris | The One Who Purrs');
        assert.equal(character.nickname, undefined);
    });

    it('resolves group speakers by Character name and matches mentions against nickname and display name', (t) => {
        const gf = fixture(t, true);
        const dirs = gf.scope.directories;
        const krisCard = charaFormatData({
            ch_name: 'Kris | The One Who Purrs',
            ch_nickname: 'Kris',
            description: 'Brings tea.',
        }, dirs);
        const mochiCard = charaFormatData({
            ch_name: 'Mochi | Sleepy Baker',
            ch_nickname: 'Mochi',
            description: 'Bakes bread.',
        }, dirs);
        fs.writeFileSync(path.join(dirs.characters, 'Nova.png'), write(TINY_PNG, JSON.stringify(krisCard)));
        fs.writeFileSync(path.join(dirs.characters, 'Mochi.png'), write(TINY_PNG, JSON.stringify(mochiCard)));
        fs.writeFileSync(path.join(dirs.groups, 'group.json'), JSON.stringify({
            id: 'group',
            name: 'Cat Club',
            members: ['Nova.png', 'Mochi.png'],
            disabled_members: [],
            activation_strategy: 0,
            allow_self_responses: false,
            chats: ['Source'],
        }));
        fs.writeFileSync(gf.filename, [
            JSON.stringify({ chat_metadata: {} }),
            JSON.stringify({ is_user: true, name: 'Alex', mes: 'Hey Kris, bring the tea!' }),
        ].join('\n'));
        const groupInfo = captureRoleplayGroupSpeakers(gf.scope, gf.scope, gf.source(), {
            effect: 'append',
            generationId: 1,
        });
        assert.equal(groupInfo.speakers.length, 1);
        assert.equal(groupInfo.speakers[0].avatar, 'Nova.png');
        assert.equal(groupInfo.speakers[0].name, 'Kris');

        const worldInfo = captureRoleplayWorldInfo(gf.scope, gf.scope, gf.source(), {
            avatar: 'Nova.png',
            maxContext: 4096,
        });
        assert.equal(worldInfo.speakerNames.character, 'Kris');
        assert.deepEqual(worldInfo.groupMembers.map(member => member.name), ['Kris', 'Mochi']);
    });

    it('lets a Conversation group mention pick a member by Display name and keeps both names on partners', async (t) => {
        const f = fixture(t);
        const { directories, owner } = f.scope;
        const card = (name, nickname) => write(fixturePng, JSON.stringify({
            spec: 'chara_card_v2',
            spec_version: '2.0',
            name,
            data: { name, ...(nickname ? { nickname } : {}), description: name },
        }));
        fs.writeFileSync(path.join(directories.characters, 'Kit.png'), card('Captain Solenne Vega', 'Mari'));
        fs.writeFileSync(path.join(directories.characters, 'Zed.png'), card('Zed'));
        const members = ['Nova.png', 'Kit.png', 'Zed.png'];
        const messages = [
            { id: 'm1', role: 'user', name: 'User', mes: 'Hello all', created_at: 1, extra: {} },
            { id: 'm2', role: 'character', name: 'Nova', mes: 'Hi there', created_at: 2, extra: {} },
            { id: 'm3', role: 'user', name: 'User', mes: 'Captain Solenne Vega, are you there?', created_at: 3, extra: {} },
        ];
        const store = {
            version: 1, settings: {}, automation: { mode: 'off', timeZone: 'UTC' }, reminders: [], legacyThreadPersonaAssignments: {},
            groups: [{ id: 'G', personaId: '', name: 'Crew', members, disabled_members: [], conversation_settings: { multi_char: true }, createdAt: 5, updatedAt: 5 }],
            characters: { 'group:G:Nova.png': { threadAvatar: 'Nova.png', groupId: 'G', settings: { multi_char: true }, activeBranchId: 'main', branches: { main: { id: 'main', name: 'Main', createdAt: 1, lastActivity: 3, messages } } } },
        };
        fs.writeFileSync(path.join(directories.root, 'settings.json'), JSON.stringify({ _version: 0, extension_settings: { neconyan_conversation: store } }));
        const request = { user: { directories, profile: { handle: owner } } };
        const target = { avatar: 'Nova.png', groupId: 'G', personaId: '', branchId: 'main' };
        const current = readConversationTarget(request, target);

        const partners = await resolveConversationPartners(request, current, target);
        const kit = partners.find(partner => partner.avatar === 'Kit.png');
        assert.equal(kit.name, 'Mari');
        assert.equal(kit.displayName, 'Captain Solenne Vega');
        assert.equal(kit.nickname, 'Mari');

        const plan = await buildConversationParticipantPlan(request, current, target, { random: () => 0.99 });
        assert.equal(plan[0]?.avatar, 'Kit.png');
    });

    it('rejects blank or dot-only Display names on create, rename and edit, and trims the rest', async (t) => {
        const f = fixture(t);
        const { directories } = f.scope;
        const avatarPath = path.join(directories.characters, 'Nova.png');
        fs.writeFileSync(avatarPath, write(fixturePng, JSON.stringify(charaFormatData({
            ch_name: 'Nova',
            ch_nickname: 'Kris',
            description: 'A ginger cat.',
        }, directories))));
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            req.user = { profile: { handle: f.scope.owner }, directories };
            next();
        });
        app.use('/api/characters', characterRouter);
        const server = await new Promise(resolve => {
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });
        t.after(() => new Promise(resolve => {
            server.closeAllConnections();
            server.close(resolve);
        }));
        const post = (route, body) => fetch(`http://127.0.0.1:${server.address().port}/api/characters${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        const editBody = name => ({
            avatar_url: 'Nova.png',
            ch_name: name,
            ch_nickname: 'Kris',
            description: 'A ginger cat.',
            json_data: read(fs.readFileSync(avatarPath)),
        });
        t.mock.method(console, 'warn', () => {});

        for (const name of ['   ', '.', '...', ' . . ', ' | ', '\t']) {
            const bytes = fs.readFileSync(avatarPath);
            assert.equal((await post('/edit', editBody(name))).status, 400, `edit ${JSON.stringify(name)}`);
            assert.equal((await post('/create', { ch_name: name })).status, 400, `create ${JSON.stringify(name)}`);
            assert.equal((await post('/rename', { avatar_url: 'Nova.png', new_name: name })).status, 400, `rename ${JSON.stringify(name)}`);
            assert.deepEqual(fs.readFileSync(avatarPath), bytes);
        }

        const edited = await post('/edit', editBody('  Kris | The One Who Purrs  '));
        assert.equal(edited.status, 200, await edited.text());
        const saved = JSON.parse(read(fs.readFileSync(avatarPath)));
        assert.equal(saved.name, 'Kris | The One Who Purrs');
        assert.equal(saved.data.name, 'Kris | The One Who Purrs');
        assert.equal(saved.data.nickname, 'Kris');
    });
});

describe('Chub character import Display name + Character name ({{char}})', () => {
    const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

    it('resolves distinct listing title and definition name cleanly', () => {
        assert.deepEqual(resolveChubCharacterNames({
            name: 'Kris | The One Who Purrs',
            definition: { name: 'Kris' },
        }, 'fallback'), {
            name: 'Kris | The One Who Purrs',
            nickname: 'Kris',
        });

        assert.deepEqual(resolveChubCharacterNames({
            name: 'Kris',
            definition: { name: 'Kris' },
        }, 'fallback'), {
            name: 'Kris',
            nickname: '',
        });

        assert.deepEqual(resolveChubCharacterNames({
            name: 'Kris | Listing',
            definition: { name: 'Kris Full', nickname: 'Kri' },
        }, 'fallback'), {
            name: 'Kris | Listing',
            nickname: 'Kri',
        });
    });

    it('enriches direct Chub PNG with listing title and preserves explicit PNG nicknames', async () => {
        const rawPngCard = write(TINY_PNG, JSON.stringify({
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: { name: 'Kris', description: 'Purrs.' },
        }));

        const fetchBoth = async (url) => {
            if (url.includes('avatars.charhub.io')) {
                return new Response(rawPngCard, { status: 200, headers: { 'content-type': 'image/png' } });
            }
            return new Response(JSON.stringify({
                node: {
                    name: 'Kris | The One Who Purrs',
                    definition: { name: 'Kris', personality: 'Purrs.' },
                },
            }), { status: 200, headers: { 'content-type': 'application/json' } });
        };

        const enriched = await downloadChubCharacter('author/kris-bot', {
            fetchImpl: fetchBoth,
            lookupAddresses: publicLookup,
        });
        assert.ok(enriched);
        const decoded = JSON.parse(read(enriched.buffer));
        assert.equal(decoded.data.name, 'Kris | The One Who Purrs');
        assert.equal(decoded.data.nickname, 'Kris');

        const withExplicitNick = write(TINY_PNG, JSON.stringify({
            spec: 'chara_card_v3',
            spec_version: '3.0',
            data: { name: 'Kris | Existing', nickname: 'Kri', description: 'Purrs.' },
        }));
        const untouched = enrichChubCharacterCardPng(
            { buffer: withExplicitNick, fileName: 'kris.png', fileType: 'image/png' },
            { name: 'Different Listing', definition: { name: 'Other' } },
        );
        const decodedUntouched = JSON.parse(read(untouched.buffer));
        assert.equal(decodedUntouched.data.name, 'Kris | Existing');
        assert.equal(decodedUntouched.data.nickname, 'Kri');
    });

    it('does not break PNG-only Chub import when Chub API metadata fails, and maps JSON fallback cleanly', async (t) => {
        const chubErrors = t.mock.method(console, 'error', () => {});
        const rawPngCard = write(TINY_PNG, JSON.stringify({
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: { name: 'Kris', description: 'Purrs.' },
        }));

        const fetchApiFails = async (url) => {
            if (url.includes('avatars.charhub.io')) {
                return new Response(rawPngCard, { status: 200, headers: { 'content-type': 'image/png' } });
            }
            return new Response('unavailable', { status: 503 });
        };
        const pngOnly = await downloadChubCharacter('author/kris-bot', {
            fetchImpl: fetchApiFails,
            lookupAddresses: publicLookup,
        });
        assert.ok(pngOnly);
        assert.equal(JSON.parse(read(pngOnly.buffer)).data.name, 'Kris');

        const fetchJsonFallback = async (url) => {
            if (url.includes('avatars.charhub.io')) {
                return new Response('not found', { status: 404 });
            }
            if (url.includes('api.chub.ai')) {
                return new Response(JSON.stringify({
                    node: {
                        name: 'Kris | The One Who Purrs',
                        max_res_url: 'https://avatars.charhub.io/avatars/author/kris-bot/avatar.png',
                        definition: {
                            name: 'Kris',
                            personality: 'Gentle cat.',
                            first_message: 'Hello {{user}}!',
                        },
                    },
                }), { status: 200, headers: { 'content-type': 'application/json' } });
            }
            return new Response(TINY_PNG, { status: 200, headers: { 'content-type': 'image/png' } });
        };
        const jsonResult = await downloadChubCharacter('author/kris-bot', {
            fetchImpl: fetchJsonFallback,
            lookupAddresses: publicLookup,
        });
        assert.ok(jsonResult);
        const card = JSON.parse(read(jsonResult.buffer));
        assert.equal(card.data.name, 'Kris | The One Who Purrs');
        assert.equal(card.data.nickname, 'Kris');
        assert.ok(chubErrors.mock.calls.every(call => call.arguments[0] === 'Chub returned error'));
    });

    it('builds an ASCII-only download header that import clients read back to the exact file name', () => {
        for (const name of ['Kris.png', 'Kris ✦ 猫のクリス.png', 'Kris; "quoted" \'and\' (more)*.png', 'Kris 🐈‍⬛.png', 'Kris \uD800.png', '']) {
            const header = getAttachmentContentDisposition(name);
            assert.doesNotThrow(() => http.validateHeaderValue('Content-Disposition', header), header);
            assert.match(header, /^[\x20-\x7e]+$/);
            assert.equal(clientFileName(header), String(name).toWellFormed() || 'file');
        }
    });

    it('imports a Chub character with a non-ASCII Display name through /importUUID', async (t) => {
        const displayName = 'Kris ✦ 猫のクリス | The One Who Purrs';
        const cardPng = write(TINY_PNG, JSON.stringify({
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: { name: 'Kris', description: 'Purrs.' },
        }));
        const chub = http.createServer((request, response) => {
            if (request.url === '/avatars/author/kris-bot/chara_card_v2.png') {
                response.writeHead(200, { 'content-type': 'image/png' });
                return response.end(cardPng);
            }
            if (request.url === '/api/characters/author/kris-bot?full=true') {
                response.writeHead(200, { 'content-type': 'application/json' });
                return response.end(JSON.stringify({ node: { name: displayName, definition: { name: 'Kris' } } }));
            }
            response.writeHead(404);
            response.end();
        });
        await new Promise(resolve => chub.listen(0, '127.0.0.1', resolve));
        t.after(() => chub.close());
        const chubPort = /** @type {import('node:net').AddressInfo} */ (chub.address()).port;

        // Chub's public hosts resolve to a public address and every HTTPS request lands on the local stand-in.
        t.mock.method(dns.promises, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
        t.mock.method(https, 'request', (_url, options) => http.request({
            host: '127.0.0.1',
            port: chubPort,
            path: options.path,
            method: options.method,
            headers: options.headers,
        }));
        t.mock.method(console, 'info', () => {});

        const app = express();
        app.use(express.json());
        app.use('/api/content', contentRouter);
        const server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        t.after(() => server.close());
        const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;

        const response = await fetch(`http://127.0.0.1:${port}/api/content/importUUID`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ url: 'author/kris-bot' }),
        });
        assert.equal(response.status, 200);
        const header = response.headers.get('content-disposition');
        assert.match(header, /^attachment; filename\*=UTF-8''/);
        assert.equal(clientFileName(header), 'Kris ✦ 猫のクリス  The One Who Purrs.png');
        const imported = JSON.parse(read(Buffer.from(await response.arrayBuffer())));
        assert.equal(imported.data.name, displayName);
        assert.equal(imported.data.nickname, 'Kris');
    });
});
