import '../src/fetch-patch.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import express from 'express';
import { Jimp } from '../src/jimp.js';
import { router as bkRouter, useBodyParsers } from '../src/endpoints/boxes-and-kitties.js';
import * as bk from '../src/boxes-and-kitties/service.js';
import { verifyArchive } from '../src/boxes-and-kitties/store/seal.js';
import { cleanAndEncodeSpriteWebp } from '../src/boxes-and-kitties/art/sprite-cleanup.js';
import { fixture } from './roleplay-transactions-fixture.js';

const { retainUploadedArchive } = await import('../src/operations/input-files.js');
const { captureAccountBackup } = await import('../src/operations/account-backup.js');
const { captureAccountImport } = await import('../src/operations/account-import.js');
const { admitOperation, readOperation } = await import('../src/operations/store.js');
const { runOperation } = await import('../src/operations/jobs.js');
const { openSavedBinary } = await import('../src/operations/binary-files.js');

async function makeImageBuffer(format, width, height, painter) {
    const img = new Jimp({ width, height, color: 0x000000ff });
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const [r, g, b, a] = painter(x, y, width, height);
            const idx = (y * width + x) * 4;
            img.bitmap.data[idx] = r;
            img.bitmap.data[idx + 1] = g;
            img.bitmap.data[idx + 2] = b;
            img.bitmap.data[idx + 3] = a;
        }
    }
    if (format === 'image/jpeg') {
        return img.getBuffer(format, { jpegColorSpace: 'rgb' });
    }
    return img.getBuffer(format);
}

async function makeChromaSpritePng(width = 120, height = 140) {
    return makeImageBuffer('image/png', width, height, (x, y) => {
        // Enclosed interior chroma-key pocket inside foreground ring.
        const inPocket = x >= 50 && x <= 70 && y >= 60 && y <= 82;
        if (inPocket) return [0, 255, 0, 255];
        const inBody = x >= 26 && x <= 94 && y >= 24 && y <= 122;
        if (inBody) return [184, 112, 64, 255];
        return [0, 255, 0, 255];
    });
}

async function makeLandscapeBuffer(mime, width = 160, height = 90) {
    return makeImageBuffer(mime, width, height, (x, y) => [
        (x * 2) % 255,
        (y * 3) % 255,
        96,
        255,
    ]);
}

function startHarness(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-uploads-'));
    const dataRoot = path.join(dir, 'data');
    const userRoot = path.join(dataRoot, 'default-user');
    fs.mkdirSync(userRoot, { recursive: true });
    const directories = { root: userRoot };
    const app = express();
    // The same parser mounting the server uses, so body limits are tested as shipped.
    useBodyParsers(app);
    app.use((req, _res, next) => {
        req.user = { directories };
        next();
    });
    app.use('/api/boxes-and-kitties', bkRouter);

    const server = app.listen(0);
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/boxes-and-kitties`;

    t.after(() => new Promise(resolve => {
        bk.testing.setQig(null);
        server.close(() => {
            fs.rmSync(dir, { recursive: true, force: true });
            resolve();
        });
    }));

    async function json(urlPath, { method = 'GET', body } = {}) {
        const res = await fetch(`${base}${urlPath}`, {
            method,
            headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const text = await res.text();
        let data = null;
        try { data = JSON.parse(text); } catch { data = text; }
        return { status: res.status, headers: res.headers, data };
    }

    async function raw(urlPath) {
        const res = await fetch(`${base}${urlPath}`);
        const buf = Buffer.from(await res.arrayBuffer());
        return { status: res.status, headers: res.headers, bytes: buf };
    }

    return { dir, userRoot, directories, json, raw };
}

async function createCampaign(h) {
    const created = await h.json('/begin', {
        method: 'POST',
        body: {
            scenarioId: 'the-lantern-below',
            tier: 'alley-cat',
            length: 'standard',
            character: { name: 'Pip', archetype: 'scout' },
            accept: true,
        },
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    await bk.testing.idle();
    return created.data.campaignId || created.data.campaign?.id || created.data.id;
}

test('upload accepts PNG, JPEG and WebP, normalises to WebP under campaigns/<id>/assets/ and serves them', async t => {
    const h = startHarness(t);
    const id = await createCampaign(h);

    const cases = [
        { mime: 'image/png', name: 'bg.png', slot: 'scene' },
        { mime: 'image/jpeg', name: 'bg.jpg', slot: 'location:roof' },
        { mime: 'image/webp', name: 'bg.webp', slot: 'gm:neutral' },
    ];

    for (const c of cases) {
        const buf = await makeLandscapeBuffer(c.mime);
        const res = await h.json(`/campaigns/${id}/assets/upload`, {
            method: 'POST',
            body: {
                kind: c.slot.startsWith('gm:') ? 'sprite' : 'background',
                slot: c.slot,
                label: c.name,
                mime: c.mime,
                data: `data:${c.mime};base64,${buf.toString('base64')}`,
                cutout: false,
                focal: { x: 42, y: 31 },
            },
        });
        assert.equal(res.status, 201, `${c.mime}: ${JSON.stringify(res.data)}`);
        assert.equal(res.data.asset.mime, 'image/webp');
        assert.deepEqual(res.data.asset.focal, { x: 42, y: 31 });

        const diskPath = path.join(h.userRoot, 'boxes-and-kitties', 'campaigns', id, 'assets', `${res.data.asset.id}.webp`);
        assert.equal(fs.existsSync(diskPath), true, 'saved inside campaigns/<id>/assets/');
        assert.equal(fs.existsSync(path.join(h.userRoot, 'user', 'images')), false, 'never writes into user/images');

        const served = await h.raw(`/campaigns/${id}/assets/${res.data.asset.id}`);
        assert.equal(served.status, 200);
        assert.equal(served.headers.get('content-type'), 'image/webp');
        assert.equal(served.bytes.subarray(0, 4).toString('ascii'), 'RIFF');
        assert.equal(served.bytes.subarray(8, 12).toString('ascii'), 'WEBP');
    }
});

test('upload rejects invalid MIME, forged magic bytes, oversized payloads and bad asset paths', async t => {
    const h = startHarness(t);
    const id = await createCampaign(h);

    // Unsupported MIME (SVG)
    const svgRes = await h.json(`/campaigns/${id}/assets/upload`, {
        method: 'POST',
        body: {
            kind: 'background',
            mime: 'image/svg+xml',
            data: Buffer.from('<svg></svg>').toString('base64'),
        },
    });
    assert.equal(svgRes.status, 400);

    // Forged magic bytes claiming image/png
    const fakeRes = await h.json(`/campaigns/${id}/assets/upload`, {
        method: 'POST',
        body: {
            kind: 'background',
            mime: 'image/png',
            data: Buffer.from('not really a png at all').toString('base64'),
        },
    });
    assert.equal(fakeRes.status, 415);
    assert.equal(fakeRes.data.error, 'unsupported_media_type');

    // Oversized (> 6 MiB)
    const huge = Buffer.alloc(6 * 1024 * 1024 + 64, 0x41);
    const bigRes = await h.json(`/campaigns/${id}/assets/upload`, {
        method: 'POST',
        body: {
            kind: 'background',
            mime: 'image/png',
            data: huge.toString('base64'),
        },
    });
    assert.equal(bigRes.status, 413);
    assert.equal(bigRes.data.error, 'image_too_large');

    // Path traversal on asset fetch & delete
    const badFetch = await h.raw(`/campaigns/${id}/assets/..%2Fcampaign.json`);
    assert.equal(badFetch.status, 400);
    const badDel = await h.json(`/campaigns/${id}/assets/bad..id`, { method: 'DELETE' });
    assert.equal(badDel.status, 400);
});

test('P0-06: Workshop uploads above 256 KiB reach the upload route; other Workshop routes keep the small limit', async t => {
    const h = startHarness(t);
    let seed = 7;
    const noise = () => (seed = (seed * 1103515245 + 12345) % 2147483648) % 256;
    const png = await makeImageBuffer('image/png', 300, 300, () => [noise(), noise(), noise(), 255]);
    const data = `data:image/png;base64,${png.toString('base64')}`;
    assert.ok(Buffer.byteLength(JSON.stringify({ data })) > 256 * 1024, 'the request body is above the shared 256 KiB limit');

    const target = { kind: 'foe', owner: 'big moth', name: 'Big Moth' };
    const saved = await h.json('/workshop/upload', { method: 'POST', body: { campaignId: null, target, expression: 'grim', data, cutout: false } });
    assert.equal(saved.status, 201, JSON.stringify(saved.data).slice(0, 200));
    const picture = await h.raw(`/library/assets/${saved.data.assetId}`);
    assert.equal(picture.status, 200);
    assert.ok(picture.bytes.length > 0);

    const id = await createCampaign(h);
    const roster = await h.json(`/workshop?campaign=${id}`);
    const gm = roster.data.groups.flatMap(group => group.people).find(person => person.base === 'gm');
    const campaignSaved = await h.json('/workshop/upload', { method: 'POST', body: { campaignId: id, target: { name: gm.name, base: gm.base, lib: gm.lib, autoSave: gm.autoSave }, expression: 'grim', data, cutout: false } });
    assert.equal(campaignSaved.status, 201, JSON.stringify(campaignSaved.data).slice(0, 200));
    const after = await h.json(`/workshop?campaign=${id}`);
    assert.ok(after.data.groups.flatMap(group => group.people).find(person => person.base === 'gm').faces.grim, 'the stored face is listed after reload');

    const tooLarge = await h.json('/workshop/upload', { method: 'POST', body: { campaignId: null, target, expression: 'smug', data: Buffer.alloc(6 * 1024 * 1024 + 64, 0x41).toString('base64') } });
    assert.equal(tooLarge.status, 413, 'the decoded 6 MiB picture limit still applies');
    const bigGenerate = await h.json('/workshop/generate', { method: 'POST', body: { campaignId: null, target, expressions: ['grim'], details: 'x'.repeat(300 * 1024) } });
    assert.equal(bigGenerate.status, 413, 'routes other than upload keep the 256 KiB body limit');
});

test('one-click cut-out removes chroma border and interior pocket, and slot assign/revert/delete update live view', async t => {
    const h = startHarness(t);
    const id = await createCampaign(h);

    const spritePng = await makeChromaSpritePng();
    // Upload first WITHOUT cut-out so the image stays opaque green-backed.
    const uploaded = await h.json(`/campaigns/${id}/assets/upload`, {
        method: 'POST',
        body: {
            kind: 'sprite',
            slot: 'gm:pleased',
            label: 'miso-green.png',
            mime: 'image/png',
            data: spritePng.toString('base64'),
            cutout: false,
            focal: { x: 50, y: 24 },
        },
    });
    assert.equal(uploaded.status, 201);
    const assetId = uploaded.data.asset.id;

    // Now run one-click cut-out endpoint.
    const cut = await h.json(`/campaigns/${id}/assets/${assetId}/cutout`, {
        method: 'POST',
        body: {},
    });
    assert.equal(cut.status, 200, JSON.stringify(cut.data));
    assert.equal(cut.data.asset.cutout, true);
    assert.ok(cut.data.cutout.transparentRatio > 0.25);

    const served = await h.raw(`/campaigns/${id}/assets/${assetId}`);
    const decoded = await Jimp.read(served.bytes);
    const alphaAt = (x, y) => decoded.bitmap.data[(y * decoded.bitmap.width + x) * 4 + 3];
    assert.equal(alphaAt(2, 2), 0, 'outer green border is transparent');
    assert.equal(alphaAt(60, 70), 0, 'interior green pocket is transparent');
    assert.ok(alphaAt(36, 80) > 220, 'foreground character stays opaque');

    // Reassign to scene and party slot with custom focal point, verify live view, then revert to pack default.
    const bgBuf = await makeLandscapeBuffer('image/png');
    const bgUp = await h.json(`/campaigns/${id}/assets/upload`, {
        method: 'POST',
        body: {
            kind: 'background',
            slot: 'scene',
            mime: 'image/png',
            data: bgBuf.toString('base64'),
            focal: { x: 64, y: 28 },
        },
    });
    assert.equal(bgUp.status, 201);
    const bgId = bgUp.data.asset.id;

    let view = await h.json(`/campaigns/${id}`);
    assert.equal(view.status, 200);
    assert.equal(view.data.art.sceneBg, `api/boxes-and-kitties/campaigns/${id}/assets/${bgId}`);
    assert.deepEqual(view.data.art.sceneBgFocal, { x: 64, y: 28 });
    assert.equal(view.data.frozen.gm.sprites.pleased, `api/boxes-and-kitties/campaigns/${id}/assets/${assetId}`);

    // Update focal point via PATCH /assets/assign
    const moved = await h.json(`/campaigns/${id}/assets/assign`, {
        method: 'PATCH',
        body: { slot: 'scene', assetId: bgId, focal: { x: 20, y: 75 } },
    });
    assert.equal(moved.status, 200);
    assert.deepEqual(moved.data.campaign.art.sceneBgFocal, { x: 20, y: 75 });

    // Revert scene back to pack default
    const reverted = await h.json(`/campaigns/${id}/assets/assign`, {
        method: 'PATCH',
        body: { slot: 'scene', assetId: null },
    });
    assert.equal(reverted.status, 200);
    assert.notEqual(reverted.data.campaign.art.sceneBg, `api/boxes-and-kitties/campaigns/${id}/assets/${bgId}`);

    // Deleting gm:pleased asset removes the file and clears the slot override
    const removed = await h.json(`/campaigns/${id}/assets/${assetId}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    assert.notEqual(removed.data.campaign.frozen.gm.sprites.pleased, `api/boxes-and-kitties/campaigns/${id}/assets/${assetId}`);
    const afterDel = await h.raw(`/campaigns/${id}/assets/${assetId}`);
    assert.equal(afterDel.status, 404);
});

test('archived campaign freezes custom and QIG assets into Chronicle read-only and refuses mutations with 409 campaign_archived', async t => {
    const h = startHarness(t);
    const id = await createCampaign(h);

    const bgBuf = await makeLandscapeBuffer('image/png');
    const spriteBuf = await makeChromaSpritePng();

    // Custom upload for scene
    const bgUp = await h.json(`/campaigns/${id}/assets/upload`, {
        method: 'POST',
        body: {
            kind: 'background',
            slot: 'scene',
            mime: 'image/png',
            data: bgBuf.toString('base64'),
            focal: { x: 55, y: 45 },
        },
    });
    assert.equal(bgUp.status, 201);
    const bgId = bgUp.data.asset.id;

    // QIG sprite for gm:neutral
    bk.testing.setQig({
        settings: { enabled: true, provider: 'nanobanana', nanobananaModel: 'gemini-nano-banana-3', nanobananaKey: 'test-key' },
        runner: async () => ({ base64: spriteBuf.toString('base64'), format: 'png' }),
    });
    const qigSprite = await h.json(`/campaigns/${id}/assets/generate`, {
        method: 'POST',
        body: { kind: 'sprite', slot: 'gm:neutral', expression: 'neutral' },
    });
    assert.equal(qigSprite.status, 201);
    const spriteId = qigSprite.data.asset.id;

    // Forfeit/end campaign to seal into archive/
    const beforeSeal = await h.json(`/campaigns/${id}`);
    const ended = await h.json(`/campaigns/${id}/forfeit`, {
        method: 'POST',
        body: { seq: beforeSeal.data.state.seq, confirm: 'forfeit' },
    });
    assert.equal(ended.status, 202, JSON.stringify(ended.data));
    await bk.testing.idle();

    // Chronicle holds frozen asset refs and archive verifies deterministically
    const chronicleRes = await h.json(`/archive/${id}`);
    assert.equal(chronicleRes.status, 200);
    const frozenAssets = chronicleRes.data.chronicle.assets;
    assert.equal(frozenAssets.scene.assetId, bgId);
    assert.equal(frozenAssets['gm:neutral'].assetId, spriteId);
    assert.equal(frozenAssets['gm:neutral'].source, 'qig');

    const check = verifyArchive(path.join(h.userRoot, 'boxes-and-kitties'), id);
    assert.equal(check.verified, true, JSON.stringify(check));

    // Read-only serving still works after sealing
    const bgServed = await h.raw(`/campaigns/${id}/assets/${bgId}`);
    assert.equal(bgServed.status, 200);
    const spServed = await h.raw(`/campaigns/${id}/assets/${spriteId}`);
    assert.equal(spServed.status, 200);

    const listRes = await h.json(`/campaigns/${id}/assets`);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.data.archived, true);
    assert.equal(listRes.data.assets.length, 2);

    // Every mutation on archived campaign fails with 409 campaign_archived
    const mut1 = await h.json(`/campaigns/${id}/assets/upload`, {
        method: 'POST',
        body: { kind: 'background', mime: 'image/png', data: bgBuf.toString('base64') },
    });
    assert.equal(mut1.status, 409);
    assert.equal(mut1.data.error, 'campaign_archived');

    const mut2 = await h.json(`/campaigns/${id}/assets/generate`, {
        method: 'POST',
        body: { kind: 'background', slot: 'scene' },
    });
    assert.equal(mut2.status, 409);
    assert.equal(mut2.data.error, 'campaign_archived');

    const mut3 = await h.json(`/campaigns/${id}/assets/${spriteId}/cutout`, { method: 'POST', body: {} });
    assert.equal(mut3.status, 409);
    assert.equal(mut3.data.error, 'campaign_archived');

    const mut4 = await h.json(`/campaigns/${id}/assets/assign`, {
        method: 'PATCH',
        body: { slot: 'scene', assetId: null },
    });
    assert.equal(mut4.status, 409);
    assert.equal(mut4.data.error, 'campaign_archived');

    const mut5 = await h.json(`/campaigns/${id}/assets/${bgId}`, { method: 'DELETE' });
    assert.equal(mut5.status, 409);
    assert.equal(mut5.data.error, 'campaign_archived');
});

test('full account backup -> wipe -> import round-trip preserves live and archived B&K custom & QIG assets untouched', async t => {
    const source = fixture(t, false, 'bk-backup-source');
    const sourceBase = { owner: 'bk-backup-source', directories: source.scope.directories };
    fs.writeFileSync(path.join(sourceBase.directories.root, 'settings.json'), '{}');

    const accountRoot = sourceBase.directories.root;
    const live = await bk.beginCampaign(accountRoot, {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'standard',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    const archived = await bk.beginCampaign(accountRoot, {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'standard',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    await bk.testing.idle();
    const liveId = live.body?.campaign?.id || live.campaign?.id;
    const archivedId = archived.body?.campaign?.id || archived.campaign?.id;

    const bgBuf = await makeLandscapeBuffer('image/png');
    const spriteBuf = await makeChromaSpritePng();

    const liveUp = await bk.uploadCampaignArtAsset(accountRoot, liveId, {
        kind: 'background',
        slot: 'scene',
        mime: 'image/png',
        data: bgBuf.toString('base64'),
    });
    bk.testing.setQig({
        settings: { enabled: true, provider: 'nanobanana', nanobananaModel: 'gemini-nano-banana-3', nanobananaKey: 'test-key' },
        runner: async () => ({ base64: spriteBuf.toString('base64'), format: 'png' }),
    });
    t.after(() => bk.testing.setQig(null));

    const archQig = await bk.generateCampaignArtAsset(accountRoot, archivedId, {
        kind: 'sprite',
        slot: 'gm:neutral',
        expression: 'neutral',
    });
    const archState = await bk.getCampaign(accountRoot, archivedId);
    await bk.forfeit(accountRoot, archivedId, { seq: archState.state.seq, confirm: 'forfeit' });
    await bk.testing.idle();

    const liveAssetRel = path.join('boxes-and-kitties', 'campaigns', liveId, 'assets', `${liveUp.asset.id}.webp`);
    const liveManifestRel = path.join('boxes-and-kitties', 'campaigns', liveId, 'assets', 'manifest.json');
    const archAssetRel = path.join('boxes-and-kitties', 'archive', archivedId, 'assets', `${archQig.asset.id}.webp`);
    const witnesses = [liveAssetRel, liveManifestRel, archAssetRel];
    const expectedBytes = new Map(witnesses.map(rel => [rel, fs.readFileSync(path.join(sourceBase.directories.root, rel))]));

    // 1. Capture full account backup ZIP
    const backupPlan = captureAccountBackup(sourceBase, source.scope, { handle: sourceBase.owner }, { includeSecrets: false });
    const backup = admitOperation(sourceBase, source.scope, {
        key: 'bk-roundtrip-backup',
        kind: 'account-backup',
        input: {},
        plan: backupPlan,
        label: 'B&K round-trip backup',
    });
    await runOperation({ ...sourceBase, job: backup.job, signal: new AbortController().signal, progress: async () => {} });
    const output = openSavedBinary(sourceBase, 'bk-roundtrip-backup');
    let zipBytes;
    try { zipBytes = fs.readFileSync(output.fd); } finally { fs.closeSync(output.fd); }

    // 2. Wipe B&K data in a clean target account (simulating wipe + restore)
    const target = fixture(t, false, 'bk-backup-target');
    const targetBase = { owner: 'bk-backup-target', directories: target.scope.directories };
    const uploadDir = path.join(path.dirname(targetBase.directories.root), 'upload-zip');
    fs.mkdirSync(uploadDir, { recursive: true });
    const zipPath = path.join(uploadDir, 'account-backup.zip');
    fs.writeFileSync(zipPath, zipBytes);

    for (const rel of witnesses) {
        assert.equal(fs.existsSync(path.join(targetBase.directories.root, rel)), false, `clean target lacks ${rel}`);
    }

    // 3. Full account import from the ZIP
    const retained = await retainUploadedArchive(targetBase, target.scope, 'bk-roundtrip-import', zipPath);
    const input = { mode: 'zip', inputId: retained.id, content: 'all' };
    const plan = await captureAccountImport(targetBase, target.scope, input, { defaults: { directories: [], files: [] } });
    const accepted = admitOperation(targetBase, target.scope, {
        key: 'bk-roundtrip-import',
        kind: 'account-import',
        input,
        plan,
        label: 'B&K round-trip import',
        applyTarget: { kind: 'account', id: 'import' },
    });
    await runOperation({ ...targetBase, job: accepted.job, signal: new AbortController().signal, progress: async () => {} });

    const record = readOperation(targetBase, 'bk-roundtrip-import');
    assert.equal(record.state, 'completed');
    assert.equal(record.result.skippedCount, 0);

    // 4. Verify every custom upload & QIG asset byte-for-byte + archive seal integrity
    for (const rel of witnesses) {
        const restored = fs.readFileSync(path.join(targetBase.directories.root, rel));
        assert.deepEqual(restored, expectedBytes.get(rel), `restored ${rel} matches byte-for-byte`);
    }
    const targetBkRoot = path.join(targetBase.directories.root, 'boxes-and-kitties');
    assert.equal(verifyArchive(targetBkRoot, archivedId).verified, true);
    const servedLive = await bk.readCampaignArtAsset(targetBase.directories.root, liveId, liveUp.asset.id);
    assert.ok(servedLive && servedLive.bytes.equals(expectedBytes.get(liveAssetRel)));
    const servedArch = await bk.readCampaignArtAsset(targetBase.directories.root, archivedId, archQig.asset.id);
    assert.ok(servedArch && servedArch.bytes.equals(expectedBytes.get(archAssetRel)));
});

test('sprite cleanup trims excessive transparent vertical headroom so Persona sprites match GM scale', async () => {
    // 200x300 sprite with 120px (40%) empty transparent air above the figure and 30px (10%) below
    const padded = await makeImageBuffer('image/png', 200, 300, (x, y) => {
        if (y >= 120 && y < 270 && x >= 55 && x < 145) return [210, 150, 120, 255];
        return [0, 0, 0, 0];
    });
    const cleaned = await cleanAndEncodeSpriteWebp(padded, { removeBackground: true });
    assert.equal(cleaned.trimmedPadding, true);
    assert.equal(cleaned.hasAlpha, true);
    assert.ok(cleaned.height >= 150 && cleaned.height <= 162, `expected tightly packed height ~154, got ${cleaned.height}`);
    const decoded = await Jimp.read(cleaned.bytes);
    let minY = decoded.bitmap.height;
    let maxY = -1;
    for (let y = 0; y < decoded.bitmap.height; y++) {
        for (let x = 0; x < decoded.bitmap.width; x++) {
            const a = decoded.bitmap.data[(y * decoded.bitmap.width + x) * 4 + 3];
            if (a > 16) {
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
            }
        }
    }
    assert.ok(minY / decoded.bitmap.height <= 0.05, `expected headroom <= 5%, got ${(minY / decoded.bitmap.height * 100).toFixed(1)}%`);
    assert.equal(maxY, decoded.bitmap.height - 1, 'expected sprite base flush with bottom edge');
});
