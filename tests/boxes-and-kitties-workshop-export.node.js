import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';
import { unzipSync } from 'fflate';

import { router } from '../src/endpoints/boxes-and-kitties.js';
import { libraryKey, personaNoteOutfit, readLibrary } from '../src/boxes-and-kitties/art/library.js';
import {
    beginCampaign,
    readCampaignArtAsset,
    readLibraryAsset,
    testing,
    uploadCampaignArtAsset,
    workshopRoster,
    workshopUpload,
} from '../src/boxes-and-kitties/service.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';

const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
    'base64',
);
const DATA_URL = `data:image/png;base64,${PNG.toString('base64')}`;
const WREN = Object.freeze({ kind: 'persona', owner: 'wren.png', name: 'Wren' });

async function startServer(t, accountRoot) {
    const app = express();
    app.use(express.json({ limit: '256kb' }));
    app.use((request, _response, next) => {
        request.user = { profile: { handle: 'default-user' }, directories: { root: request.get('x-account') || accountRoot } };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(async () => {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    });
    return `http://127.0.0.1:${server.address().port}/api/boxes-and-kitties`;
}

function makeAccount(t, prefix = 'bk-ws-export-') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    t.after(async () => {
        await testing.idle();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return dir;
}

async function download(base, query, account = '') {
    const response = await fetch(`${base}/workshop/export?${new URLSearchParams(query)}`, {
        headers: account ? { 'x-account': account } : {},
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    return { status: response.status, headers: response.headers, bytes };
}

const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function fingerprint(dir) {
    const out = {};
    const walk = current => {
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) walk(full);
            else out[path.relative(dir, full)] = sha(fs.readFileSync(full));
        }
    };
    if (fs.existsSync(dir)) walk(dir);
    return out;
}

/** Every entry of a ZIP, after checking each one is stored without recompression. */
function readZip(bytes) {
    for (let at = 0; at < bytes.length - 4; at++) {
        if (bytes.readUInt32LE(at) !== 0x04034b50) continue;
        assert.equal(bytes.readUInt16LE(at + 8), 0, 'every ZIP entry is stored, not recompressed');
        break;
    }
    return Object.fromEntries(Object.entries(unzipSync(new Uint8Array(bytes))).map(([name, data]) => [name, Buffer.from(data)]));
}

function filenameOf(headers) {
    const header = headers.get('content-disposition') || '';
    const star = /filename\*=UTF-8''([^;]+)/i.exec(header);
    if (star) return decodeURIComponent(star[1]);
    return /filename="([^"]+)"/i.exec(header)?.[1] ?? '';
}

async function libraryBytes(root, key, face) {
    const assetId = readLibrary(featureRoot(root)).sets[key].faces[face].assetId;
    return Buffer.from((await readLibraryAsset(root, assetId)).bytes);
}

async function begin(root) {
    const res = await beginCampaign(root, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Mina', archetype: 'scout' },
        accept: true,
    });
    await testing.idle();
    return res.body.campaign;
}

const rowOf = async (root, campaignId, base) => (await workshopRoster(root, { campaignId })).groups
    .flatMap(group => group.people)
    .find(person => person.base === base);

test('Library exports hand back the original file, the chosen faces or every saved set', async t => {
    const root = makeAccount(t);
    const base = await startServer(t, root);
    for (const face of ['neutral', 'pleased', 'combat-ready']) {
        await workshopUpload(root, { target: WREN, expression: face, data: DATA_URL });
    }
    await workshopUpload(root, { target: { ...WREN, noteId: 'catboy', noteName: 'Catboy' }, expression: 'neutral', data: DATA_URL });
    await workshopUpload(root, { target: { kind: 'character', owner: 'mina.png', name: 'Mina' }, expression: 'worried', data: DATA_URL });

    const wrenKey = libraryKey('persona', 'wren.png');
    const noteKey = libraryKey('persona', 'wren.png', personaNoteOutfit('wren.png', 'catboy'));
    const before = fingerprint(featureRoot(root));

    const one = await download(base, { person: wrenKey, faces: 'pleased' });
    assert.equal(one.status, 200);
    assert.equal(one.headers.get('content-type'), 'image/webp');
    assert.equal(filenameOf(one.headers), `${filenameOf(one.headers).split(' - ')[0]} - Pleased.webp`);
    assert.match(filenameOf(one.headers), / - Pleased\.webp$/);
    assert.deepEqual(one.bytes, await libraryBytes(root, wrenKey, 'pleased'), 'a single export is the saved file byte for byte');

    const check = await (await fetch(`${base}/workshop/export?${new URLSearchParams({ person: wrenKey, faces: 'neutral,combat-ready', check: '1' })}`)).json();
    assert.equal(check.count, 2);
    assert.match(check.name, /\.zip$/);

    const picked = await download(base, { person: wrenKey, faces: 'neutral,combat-ready' });
    assert.equal(picked.status, 200);
    assert.equal(picked.headers.get('content-type'), 'application/zip');
    assert.equal(filenameOf(picked.headers), check.name);
    const pickedFiles = readZip(picked.bytes);
    const folder = check.name.replace(/\.zip$/, '');
    assert.deepEqual(Object.keys(pickedFiles).sort(), [`${folder}/Combat Ready.webp`, `${folder}/Neutral.webp`]);
    assert.deepEqual(pickedFiles[`${folder}/Neutral.webp`], await libraryBytes(root, wrenKey, 'neutral'));
    assert.deepEqual(pickedFiles[`${folder}/Combat Ready.webp`], await libraryBytes(root, wrenKey, 'combat-ready'));

    const all = await download(base, {});
    assert.equal(all.status, 200);
    assert.equal(filenameOf(all.headers), 'Workshop Library.zip');
    const files = readZip(all.bytes);
    const names = Object.keys(files).sort();
    assert.equal(names.length, 5, 'every saved Library face, including the note set, and nothing else');
    assert.ok(names.every(name => name.startsWith('Workshop Library/')));
    assert.equal(names.filter(name => name.startsWith('Workshop Library/Personas/')).length, 4);
    assert.equal(names.filter(name => name.startsWith('Workshop Library/Characters/')).length, 1);
    assert.ok(names.some(name => /\/Catboy\/Neutral\.webp$/.test(name)), 'note sets get their own folder');
    assert.equal(new Set(names.map(name => name.toLowerCase())).size, names.length, 'names stay distinct');
    assert.deepEqual(files[names.find(name => /\/Catboy\/Neutral\.webp$/.test(name))], await libraryBytes(root, noteKey, 'neutral'));
    assert.ok(!names.some(name => /Game Masters/.test(name)), 'bundled GM art is never packed');

    assert.equal((await download(base, { person: wrenKey, faces: 'grim' })).status, 404);
    assert.equal((await download(base, { person: 'not-a-set' })).status, 400);
    assert.equal((await download(base, { faces: 'nonsense' })).status, 400);
    assert.equal((await download(base, { everything: '1' })).status, 400);
    assert.deepEqual(fingerprint(featureRoot(root)), before, 'exports never write');
});

test('campaign exports cover sprites and backgrounds, stay inside the account and survive sealing', async t => {
    const root = makeAccount(t);
    const stranger = makeAccount(t, 'bk-ws-export-other-');
    const base = await startServer(t, root);
    const campaign = await begin(root);
    const gm = await rowOf(root, campaign.id, 'gm');
    await workshopUpload(root, { campaignId: campaign.id, target: gm, expression: 'neutral', data: DATA_URL });
    await workshopUpload(root, { campaignId: campaign.id, target: gm, expression: 'combat-struck', data: DATA_URL });
    const first = await uploadCampaignArtAsset(root, campaign.id, { kind: 'background', data: DATA_URL, label: 'Moon Gate' });
    await uploadCampaignArtAsset(root, campaign.id, { kind: 'background', data: DATA_URL, label: 'Moon Gate' });
    const fresh = await rowOf(root, campaign.id, 'gm');
    const before = fingerprint(featureRoot(root));
    const campaignBytes = async assetId => Buffer.from((await readCampaignArtAsset(root, campaign.id, assetId)).bytes);

    const all = await download(base, { campaign: campaign.id });
    assert.equal(all.status, 200);
    const files = readZip(all.bytes);
    const names = Object.keys(files).sort();
    const top = filenameOf(all.headers).replace(/\.zip$/, '');
    assert.match(top, / - Workshop$/);
    const gmFolder = `${top}/Sprites/${fresh.name}`;
    assert.ok(names.includes(`${gmFolder}/Neutral.webp`), names.join('\n'));
    assert.ok(names.includes(`${gmFolder}/Combat Struck.webp`));
    assert.ok(names.includes(`${top}/Backgrounds/Moon Gate.webp`));
    assert.ok(names.includes(`${top}/Backgrounds/Moon Gate (2).webp`), 'two backgrounds with one label get distinct names');
    assert.deepEqual(files[`${gmFolder}/Neutral.webp`], await campaignBytes(fresh.faces.neutral.assetId));
    assert.deepEqual(files[`${top}/Backgrounds/Moon Gate.webp`], await campaignBytes(first.asset.id));

    const one = await download(base, { campaign: campaign.id, asset: first.asset.id });
    assert.equal(one.status, 200);
    assert.equal(filenameOf(one.headers), 'Moon Gate.webp');
    assert.deepEqual(one.bytes, await campaignBytes(first.asset.id));

    const face = await download(base, { campaign: campaign.id, person: 'gm', faces: 'combat-struck' });
    assert.equal(filenameOf(face.headers), `${fresh.name} - Combat Struck.webp`);
    assert.deepEqual(face.bytes, await campaignBytes(fresh.faces['combat-struck'].assetId));

    const backs = readZip((await download(base, { campaign: campaign.id, part: 'backgrounds' })).bytes);
    assert.equal(Object.keys(backs).length, 2);
    assert.ok(Object.keys(backs).every(name => name.includes('/Backgrounds/')));

    assert.equal((await download(base, { campaign: campaign.id }, stranger)).status, 404, 'another account cannot reach this campaign');
    assert.equal((await download(base, {}, stranger)).status, 404, 'an empty Library has nothing to export');
    assert.equal((await download(base, { campaign: '../../etc' })).status, 400);
    assert.deepEqual(fingerprint(featureRoot(root)), before, 'exports never write');

    const view = await (await fetch(`${base}/campaigns/${campaign.id}`)).json();
    const forfeit = await fetch(`${base}/campaigns/${campaign.id}/forfeit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ seq: view.state.seq, confirm: 'forfeit' }),
    });
    assert.equal(forfeit.status, 202);
    await testing.idle();
    const sealed = readZip((await download(base, { campaign: campaign.id })).bytes);
    assert.ok(Object.keys(sealed).some(name => name.endsWith('/Backgrounds/Moon Gate.webp')), 'a sealed campaign still exports its saved backgrounds');
});
