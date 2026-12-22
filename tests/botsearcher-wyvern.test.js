/* global globalThis */
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Buffer } from 'node:buffer';
import { fileURLToPath } from 'node:url';

import express from 'express';
import { Response } from 'node-fetch';
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

const outbound = jest.fn();
await jest.unstable_mockModule('node-fetch', () => ({ default: outbound, Response }));

// BotSearcher creates its data folder as it loads.
const privateData = fs.mkdtempSync(path.join(os.tmpdir(), 'botsearcher-wyvern-'));
const previousRoot = globalThis.DATA_ROOT;
const previousFetch = globalThis.fetch;
globalThis.DATA_ROOT = privateData;

await import('../src/fetch-patch.js');
const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { wyvern, parseWyvernUrl } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/server/sources/wyvern.js');
const { describeSources } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/server/registry.js');
const { createRouter } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/server/router.js');
const { intakeErrorMessage } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/client/copy.js');
const { read: readCard } = await import('../src/character-card-parser.js');
const { Jimp, JimpMime } = await import('../src/jimp.js');
const { router: contentRouter } = await import('../src/endpoints/content-manager.js');

const ID = '_1McBhggC3MXLTmACMxPFD';
const PAGE = `https://app.wyvern.chat/characters/${ID}`;
const PROFILE_PAGE = `https://app.wyvern.chat/profiles/MRX/characters/${ID}`;
const API_URL = `https://app.wyvern.chat/api/characters/${ID}`;
const AVATAR_URL = 'https://imagedelivery.net/account/image/public';

const character = {
    id: ID,
    name: 'Maiden Angel',
    description: 'A description',
    first_mes: 'Hello',
    pre_history_instructions: 'System text',
    character_note: 'Depth note',
    creator: { vanityUrl: 'MRX', displayName: 'Mr. Braverose' },
    tags: ['fantasy'],
    avatar: AVATAR_URL,
    lorebooks: [{ entries: [{ keys: ['halo'], content: 'A bright halo', enabled: true }] }],
    regex_scripts: [{ scriptName: 'Swap', findRegex: '/a/g', replaceString: 'b', disabled: false }],
};

let server;
let base;
let png;

/** Serves canned upstream replies and refuses any other address. */
function serve(replies) {
    outbound.mockImplementation(async (url) => {
        const reply = replies[String(url)];
        if (!reply) {
            throw new Error(`Unexpected request: ${url}`);
        }
        return reply();
    });
}

const json = (body, status = 200) => () => new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
});
const image = (buffer, type) => () => new Response(buffer, { status: 200, headers: { 'Content-Type': type } });

function requested() {
    return outbound.mock.calls.map(([url]) => String(url));
}

function post(route, body) {
    return previousFetch(`${base}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

beforeAll(async () => {
    png = await new Jimp({ width: 4, height: 4, color: 0xff0000ff }).getBuffer(JimpMime.png);

    const botSearcherRouter = express.Router();
    createRouter(botSearcherRouter, { startedAt: Date.now(), accounts: {}, saucepan: {}, jannyBrowser: { capability: () => ({}) } });
    const app = express();
    app.use(express.json());
    app.use('/botsearcher', botSearcherRouter);
    app.use('/content', contentRouter);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
    outbound.mockReset();
    jest.spyOn(dns.promises, 'lookup').mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'info').mockImplementation(() => {});
});

afterAll(async () => {
    jest.restoreAllMocks();
    await new Promise((resolve) => server.close(resolve));
    if (previousRoot === undefined) {
        delete globalThis.DATA_ROOT;
    } else {
        globalThis.DATA_ROOT = previousRoot;
    }
    fs.rmSync(privateData, { recursive: true, force: true });
});

const REJECTED = [
    ['another host', `https://example.com/characters/${ID}`],
    ['the bare domain', `https://wyvern.chat/characters/${ID}`],
    ['a subdomain', `https://www.app.wyvern.chat/characters/${ID}`],
    ['a lookalike host', `https://app.wyvern.chat.example.com/characters/${ID}`],
    ['http', `http://app.wyvern.chat/characters/${ID}`],
    ['another port', `https://app.wyvern.chat:8443/characters/${ID}`],
    ['a query string', `${PAGE}?tab=about`],
    ['an empty query string', `${PAGE}?`],
    ['a fragment', `${PAGE}#about`],
    ['credentials', `https://user:pass@app.wyvern.chat/characters/${ID}`],
    ['an extra segment', `${PAGE}/edit`],
    ['an extra profile segment', `https://app.wyvern.chat/profiles/MRX/more/characters/${ID}`],
    ['two trailing slashes', `${PAGE}//`],
    ['a profile page', 'https://app.wyvern.chat/profiles/MRX'],
    ['no id', 'https://app.wyvern.chat/characters/'],
    ['a short id', 'https://app.wyvern.chat/characters/abcde'],
    ['a long id', `https://app.wyvern.chat/characters/${'a'.repeat(65)}`],
    ['an id with other characters', 'https://app.wyvern.chat/characters/abc.defgh'],
    ['an empty handle', `https://app.wyvern.chat/profiles//characters/${ID}`],
    ['a . handle', `https://app.wyvern.chat/profiles/./characters/${ID}`],
    ['a .. handle', `https://app.wyvern.chat/profiles/../characters/${ID}`],
    ['an encoded .. handle', `https://app.wyvern.chat/profiles/%2e%2e/characters/${ID}`],
    ['an encoded slash in the handle', `https://app.wyvern.chat/profiles/a%2Fb/characters/${ID}`],
    ['a backslash path', `https://app.wyvern.chat\\characters\\${ID}`],
    ['a long handle', `https://app.wyvern.chat/profiles/${'a'.repeat(65)}/characters/${ID}`],
    ['text that is not a URL', ID],
    ['an empty string', ''],
    ['oversized input', `${PAGE}${' '.repeat(513 - PAGE.length)}`],
    ['undefined', undefined],
    ['null', null],
    ['a number', 42],
    ['an object', { url: PAGE }],
];

describe('Wyvern character addresses', () => {
    test.each([
        ['a character page', PAGE],
        ['a trailing slash', `${PAGE}/`],
        ['a profile page', PROFILE_PAGE],
        ['a profile page with a trailing slash', `${PROFILE_PAGE}/`],
        ['the default port', `https://app.wyvern.chat:443/characters/${ID}`],
        ['surrounding spaces', `  ${PROFILE_PAGE}\n`],
        ['input of exactly 512 characters', `${PAGE}${' '.repeat(512 - PAGE.length)}`],
    ])('accepts %s', (_label, raw) => {
        expect(parseWyvernUrl(raw)).toEqual({ id: ID, url: PAGE });
        expect(wyvern.parseImportUrl(raw)).toEqual({ id: ID, url: PAGE });
    });

    test.each(REJECTED)('rejects %s', (_label, raw) => {
        expect(parseWyvernUrl(raw)).toBeNull();
    });
});

describe('Wyvern in BotSearcher', () => {
    test('reports URL import and keeps its other capabilities', () => {
        const source = describeSources(() => 'up', () => null).find(({ id }) => id === 'wyvern');
        expect(source.capabilities).toMatchObject({
            search: true,
            query: true,
            paging: 'page',
            sorts: ['default'],
            sfwToggle: false,
            detail: true,
            urlImport: true,
        });
        expect(source.clientHosts).toContain('app.wyvern.chat');
        expect(wyvern.nativeImport).toBe(false);
        expect(wyvern.getImportTarget()).toEqual({ kind: 'inline', expect: 'json' });
        expect(wyvern.allowedHosts).toEqual(['app.wyvern.chat', 'imagedelivery.net']);
    });

    test('builds a card from a pasted profile link', async () => {
        serve({ [API_URL]: json(character) });
        const response = await post('/botsearcher/url-card', { source: 'wyvern', url: PROFILE_PAGE });

        expect(response.status).toBe(200);
        expect(response.headers.get('x-sbbs-card-kind')).toBe('json');
        const card = await response.json();
        expect(card.spec).toBe('chara_card_v2');
        expect(card.data.name).toBe('Maiden Angel');
        expect(card.data.character_book.entries).toHaveLength(1);
        expect(card.data.extensions.depth_prompt).toEqual({ prompt: 'Depth note' });
        expect(card.data.extensions.regex_scripts[0].disabled).toBe(true);
        expect(requested()).toEqual([API_URL]);
    });

    test('refuses a bad link without contacting Wyvern', async () => {
        const response = await post('/botsearcher/url-card', { source: 'wyvern', url: 'https://app.wyvern.chat/profiles/MRX' });

        expect(response.status).toBe(400);
        expect((await response.json()).error).toBe('bad_import_url');
        expect(outbound).not.toHaveBeenCalled();
        expect(intakeErrorMessage(new Error('bad_import_url'), 'wyvern')).toMatch(/Wyvern/);
        expect(intakeErrorMessage(new Error('bad_import_url'), 'saucepan')).toMatch(/Saucepan\.ai/);
    });
});

describe('Wyvern in Import content from external URL', () => {
    test.each([['character', PAGE], ['profile', PROFILE_PAGE]])('returns a PNG card for a %s link', async (_label, url) => {
        serve({ [API_URL]: json(character), [AVATAR_URL]: image(png, 'image/png') });
        const response = await post('/content/importURL', { url });

        expect(response.status).toBe(200);
        expect(response.headers.get('x-custom-content-type')).toBe('character');
        expect(response.headers.get('content-type')).toBe('image/png');
        expect(response.headers.get('content-disposition')).toContain(`${ID}.png`);
        const card = JSON.parse(readCard(Buffer.from(await response.arrayBuffer())));
        expect(card.data.name).toBe('Maiden Angel');
        expect(card.data.system_prompt).toBe('System text');
        expect(card.data.character_book.entries[0].content).toBe('A bright halo');
        expect(card.data.extensions.regex_scripts[0].disabled).toBe(true);
        expect(requested()).toEqual([API_URL, AVATAR_URL]);
    });

    test('converts a JPEG portrait to PNG', async () => {
        const jpeg = await new Jimp({ width: 4, height: 4, color: 0x00ff00ff }).getBuffer(JimpMime.jpeg, { jpegColorSpace: 'ycbcr' });
        serve({ [API_URL]: json({ character }), [AVATAR_URL]: image(jpeg, 'image/jpeg') });
        const response = await post('/content/importURL', { url: PAGE });

        expect(response.headers.get('content-type')).toBe('image/png');
        const card = JSON.parse(readCard(Buffer.from(await response.arrayBuffer())));
        expect(card.data.name).toBe('Maiden Angel');
    });

    test.each([
        ['is missing', undefined],
        ['is on another host', 'https://example.com/avatar.png'],
        ['cannot be downloaded', AVATAR_URL],
    ])('returns a JSON card when the portrait %s', async (_label, avatar) => {
        serve({
            [API_URL]: json({ ...character, avatar }),
            [AVATAR_URL]: () => new Response('gone', { status: 410 }),
        });
        const response = await post('/content/importURL', { url: PAGE });

        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('application/json');
        expect(response.headers.get('content-disposition')).toContain(`${ID}.json`);
        expect((await response.json()).data.name).toBe('Maiden Angel');
        expect(requested()).not.toContain('https://example.com/avatar.png');
    });

    test('reports an unknown character as not found', async () => {
        serve({ [API_URL]: json({ error: 'Character not found' }, 404) });
        expect((await post('/content/importURL', { url: PAGE })).status).toBe(404);
    });

    test.each([
        ['an upstream failure', json({ error: 'broken' }, 500)],
        ['a reply for another character', json({ ...character, id: 'different_id' })],
        ['a reply that is not JSON', () => new Response('<html>', { status: 200 })],
    ])('reports %s as a failed download', async (_label, reply) => {
        serve({ [API_URL]: reply });
        const response = await post('/content/importURL', { url: PAGE });
        expect(response.status).toBe(500);
        expect(await response.text()).toBe('Failed to download character');
    });

    test.each(REJECTED.filter(([, url]) => typeof url === 'string' && url.includes('wyvern.chat')))('refuses %s without a request', async (_label, url) => {
        expect((await post('/content/importURL', { url })).status).toBe(404);
        expect(outbound).not.toHaveBeenCalled();
    });
});
