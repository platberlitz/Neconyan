/* global globalThis */
/* eslint playwright/expect-expect: off -- These checks use node:assert, not Playwright assertions. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-qig-pixai-edit-'));
globalThis.DATA_ROOT = root;
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));

const { PIXAI_API_BASE, PIXAI_CREATE_URL } = await import('../public/scripts/extensions/quick-image-gen/lib/pixai.js');
const { PIXAI_INPAINT_URL, PIXAI_REGISTER_URL, PIXAI_UPLOAD_URL_URL } = await import('../public/scripts/extensions/quick-image-gen/lib/pixai-editing.js');
const { supportsQuickImageEditing, withQuickImageEdit } = await import('../src/generation/quick-image-gen-edit.js');
const { captureQuickImageReferenceSources } = await import('../src/generation/quick-image-gen-reference.js');
const { buildQueuedImageRequest, generateQueuedImageJob } = await import('../src/generation/quick-image-gen-queued.js');
const { resolveQueuedPixaiMediaIds } = await import('../src/generation/quick-image-gen-pixai-edit.js');
const { readArtifact } = await import('../src/jobs/artifacts.js');
const { acceptJob } = await import('../src/jobs/store.js');
const { roleplayHash } = await import('../src/roleplay-store.js');

const TSUBAKI_3 = '2024383379556065549';
const TSUBAKI_35 = '2084181602237314823';
const TSUBAKI_2 = '1983308862240288769';
const EXTERNAL_ID = '3f1c9a52-6a1e-4d0b-9c0a-2f0d5e7b1c33';
const OUTPUT_URL = 'https://images-ng.pixai.art/images/orig/0f6a0d1c-2a39-4f10-9b9e-4c3f1d2e5a7b';
const LORA = '1234567890123456789';

/** A complete, valid PNG of one dark colour; the first pixel carries the tint that tells two pictures apart. */
function pngBytes(width, height, tint = 0) {
    const crc32 = bytes => {
        let crc = 0xffffffff;
        for (const byte of bytes) {
            crc ^= byte;
            for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
        }
        return (crc ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
        const out = Buffer.alloc(12 + data.length);
        out.writeUInt32BE(data.length, 0);
        body.copy(out, 4);
        out.writeUInt32BE(crc32(body), 8 + data.length);
        return out;
    };
    const size = Buffer.alloc(13);
    size.writeUInt32BE(width, 0);
    size.writeUInt32BE(height, 4);
    size[8] = 8;
    size[9] = 6;
    const pixels = Buffer.alloc((width * 4 + 1) * height);
    pixels.set([tint, tint, tint], 1);
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', size), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

const dataUrl = (width = 848, height = 1280, tint = 0) => `data:image/png;base64,${pngBytes(width, height, tint).toString('base64')}`;

/** Three different pictures of one size: the base, the mask and the masked image of a painted edit. */
const paintedEdit = () => ({
    kind: 'inpaint',
    base: { source: dataUrl(848, 1280) },
    mask: { source: dataUrl(848, 1280, 2) },
    masked: { source: dataUrl(848, 1280, 4) },
});

const json = body => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

const account = name => {
    const userRoot = path.join(root, name);
    fs.mkdirSync(userRoot, { recursive: true });
    return { root: userRoot };
};

/** PixAI's answers for one or more queued jobs: free uploads, then the paid submission, then a finished task. */
function scriptedPixai({ onPost } = {}) {
    const calls = [];
    const posts = [];
    let uploads = 0;
    const fetchImpl = async (url, init = {}) => {
        calls.push({ url, init });
        if (url === PIXAI_UPLOAD_URL_URL) {
            uploads += 1;
            return json({ uploadUrl: `https://pixai-uploads.example.com/put/${uploads}`, externalId: EXTERNAL_ID });
        }
        if (url.startsWith('https://pixai-uploads.example.com/')) {
            assert.deepEqual(Object.keys(init.headers ?? {}), ['Content-Type']);
            assert.equal(init.headers['Content-Type'], 'image/png');
            return new Response(null, { status: 200 });
        }
        if (url === PIXAI_REGISTER_URL) return json({ id: String(100 + uploads), type: 'IMAGE', width: 0, height: 0 });
        if (url === PIXAI_INPAINT_URL || url === PIXAI_CREATE_URL) {
            posts.push({ url, body: JSON.parse(init.body), auth: init.headers?.Authorization });
            return onPost ? onPost(url, init) : json({ id: `task-${posts.length}` });
        }
        const task = url.match(/^https:\/\/api\.pixai\.art\/v2\/task\/(task-\d+)$/);
        if (task) return json({ id: task[1], status: 'completed', outputs: { mediaIds: ['99001'], mediaUrls: [OUTPUT_URL] } });
        throw new Error(`Unexpected request to ${url}`);
    };
    return { calls, posts, fetchImpl, uploads: () => uploads };
}

const queued = (directories, owner, key) => {
    const { job } = acceptJob(directories, { owner, type: 'conversation.reply', submissionKey: key, intent: {} });
    return { directories, job, signal: new AbortController().signal };
};

test('PixAI takes an edit image on the models that list reference images', () => {
    const settings = { provider: 'pixai', pixaiKey: 'k', pixaiModel: TSUBAKI_3, pixaiRefImages: ['/user/images/one.png', '/user/images/two.png'] };
    assert.equal(supportsQuickImageEditing(settings), true);
    assert.equal(supportsQuickImageEditing({ ...settings, pixaiModel: TSUBAKI_35 }), true);
    assert.equal(supportsQuickImageEditing({ ...settings, pixaiModel: TSUBAKI_2 }), false);
    assert.equal(supportsQuickImageEditing({ ...settings, pixaiModel: '987' }), false);
    assert.equal(supportsQuickImageEditing({ provider: 'nanobanana' }), true);

    // The image to edit is the first reference; the saved references follow, three at most.
    const edited = withQuickImageEdit(settings, '/user/images/new.png');
    assert.deepEqual(edited.pixaiRefImages, ['/user/images/new.png', '/user/images/one.png', '/user/images/two.png']);
    assert.deepEqual(settings.pixaiRefImages, ['/user/images/one.png', '/user/images/two.png']);
    const capped = withQuickImageEdit({ ...settings, pixaiRefImages: ['a', 'b', 'c'] }, 'new');
    assert.deepEqual(capped.pixaiRefImages, ['new', 'a', 'b']);
    assert.equal(withQuickImageEdit(settings, undefined), settings);

    assert.throws(() => withQuickImageEdit({ ...settings, pixaiModel: TSUBAKI_2 }, 'new'),
        error => error.code === 'QIG_EDIT_UNSUPPORTED' && error.status === 409
            && error.message === 'This Quick Image Gen provider or model does not support Scratchpad image editing. Choose a provider with image input.');
});

test('the queued PixAI request carries the edit and nothing PixAI refuses beside it', () => {
    const base = { provider: 'pixai', pixaiKey: 'k', pixaiModel: TSUBAKI_35, pixaiMode: 'pro',
        pixaiPromptHelper: 'disable', pixaiLoras: `${LORA}:0.5`, seed: 3 };

    // Reference pictures: their IDs are unknown until the free uploads ran, so a placeholder checks the rest.
    const references = buildQueuedImageRequest('pixai', { ...base, pixaiRefImages: ['/user/images/one.png'] }, 'a cat', 'blurry');
    assert.equal(references.modelVersionId, TSUBAKI_35);
    assert.equal(references.prompt, 'a cat');
    assert.equal(references.seed, 3);
    assert.deepEqual(references.contextImages, ['upload-0']);
    for (const field of ['loras', 'negativePrompt', 'style', 'modelFocus', 'colorPalette', 'size', 'promptHelper']) {
        assert.equal(field in references, false, field);
    }
    const plain = buildQueuedImageRequest('pixai', base, 'a cat', 'blurry');
    assert.equal('contextImages' in plain, false);
    assert.ok(Array.isArray(plain.loras));

    // A painted edit: no model of its own, and an empty prompt box is not a refusal.
    const painted = buildQueuedImageRequest('pixai', { ...base, pixaiModel: TSUBAKI_2, pixaiPromptHelper: 'low', pixaiEdit: paintedEdit() }, '', '');
    assert.deepEqual(painted, { modelPreset: 'v1', fillType: 'inpaint', baseImageMediaId: 'upload-0', maskMediaId: 'upload-1',
        maskedImageMediaId: 'upload-2', promptHelper: 'low', seed: 3 });

    // A Toolbox edit: the prompt is required although PixAI ignores it.
    const toolbox = buildQueuedImageRequest('pixai', { ...base, pixaiEdit: {
        kind: 'toolbox', toolbox: { key: 'restyle', mode: 'default', values: { style: { option: 'chibi' } } }, subject: { source: dataUrl() },
    } }, '', '');
    assert.equal(toolbox.modelVersionId, TSUBAKI_35);
    assert.ok(toolbox.prompt.length > 0);
    assert.deepEqual(toolbox.toolbox, { key: 'restyle', mode: 'default', values: { style: { option: 'chibi' } }, subject: 'upload-0' });
    assert.equal('negativePrompt' in toolbox, false);
    assert.equal('loras' in toolbox, false);

    assert.throws(() => buildQueuedImageRequest('pixai', { ...base, pixaiModel: TSUBAKI_2, pixaiRefImages: ['/user/images/one.png'] }, 'a cat', ''),
        error => error.code === 'QIG_INVALID_INPUT' && error.status === 409 && /Tsubaki 3\.5/.test(error.message));
    assert.throws(() => buildQueuedImageRequest('pixai', { ...base, pixaiEdit: { kind: 'inpaint', base: { source: '/user/images/one.png' } } }, '', ''),
        error => error.code === 'QIG_INVALID_INPUT');
});

test('the account pictures of a PixAI edit are captured like other references', () => {
    const directories = account('alice');
    fs.mkdirSync(path.join(directories.root, 'user', 'images'), { recursive: true });
    fs.writeFileSync(path.join(directories.root, 'user', 'images', 'one.png'), pngBytes(848, 1280));
    fs.writeFileSync(path.join(directories.root, 'user', 'images', 'two.png'), pngBytes(1024, 1024));

    const captured = captureQuickImageReferenceSources(directories, { provider: 'pixai',
        pixaiRefImages: ['/user/images/one.png', dataUrl(848, 1280, 2)],
        pixaiEdit: { kind: 'outpaint', base: { source: '/user/images/two.png' },
            mask: { source: dataUrl(1344, 1024, 2) }, masked: { source: dataUrl(1344, 1024, 4) } } });
    assert.deepEqual(captured.map(entry => entry.relative), ['user/images/one.png', 'user/images/two.png']);
    assert.ok(captured.every(entry => /^[a-f0-9]{64}$/.test(entry.sourceHash) && /^[a-f0-9]{64}$/.test(entry.rawHash)));

    assert.throws(() => captureQuickImageReferenceSources(directories, { provider: 'pixai', pixaiRefImages: ['/user/images/missing.png'] }),
        error => error.code === 'QIG_INVALID_REFERENCE');
});

test('a queued painted edit uploads its pictures, posts once, and a lost answer is never bought again', async () => {
    const context = queued(account('bob'), 'bob', 'pixai-inpaint');
    const settings = { provider: 'pixai', pixaiKey: 'k', pixaiModel: TSUBAKI_2, pixaiPromptHelper: 'low', seed: 3, pixaiEdit: paintedEdit() };
    const fingerprint = roleplayHash(settings);
    const wire = scriptedPixai({ onPost: () => { throw new TypeError('fetch failed'); } });
    const options = { effectId: 'inpaint-1', input: { provider: 'pixai', seed: 3, prompt: 'a red scarf', negative: '' },
        settings, fingerprint, fetchImpl: wire.fetchImpl, readSettings: () => settings,
        materializeSource: async source => ({ base64: 'AAAA', format: 'png', source }), wait: async () => {},
        withAccount: fn => fn(), readSettingsLocked: () => settings };

    await assert.rejects(generateQueuedImageJob(context, options), error => error.code === 'QIG_PROVIDER_ERROR' && error.message === 'PixAI could not be reached.');
    // Three pictures: an upload ticket, an upload and a registration for each, then one paid submission.
    assert.equal(wire.uploads(), 3);
    assert.equal(wire.posts.length, 1);
    assert.equal(wire.posts[0].url, PIXAI_INPAINT_URL);
    assert.equal(wire.posts[0].auth, 'Bearer k');
    assert.deepEqual(wire.posts[0].body, { modelPreset: 'v1', fillType: 'inpaint', baseImageMediaId: '101', maskMediaId: '102',
        maskedImageMediaId: '103', prompt: 'a red scarf', promptHelper: 'low', seed: 3 });

    // The media IDs are saved first, so a resumed job sends the request it already accepted instead of new uploads.
    const saved = readArtifact(context.directories, context.job.id, 'input:quick-image:inpaint-1:pixai-media');
    assert.deepEqual(saved.mediaIds.map(entry => entry.mediaId), ['101', '102', '103']);
    assert.deepEqual(Object.keys(readArtifact(context.directories, context.job.id, 'input:quick-image:inpaint-1:queued')).sort(),
        ['body', 'hash', 'provider', 'sourceHash']);

    const callsBefore = wire.calls.length;
    await assert.rejects(generateQueuedImageJob(context, options), error => error.code === 'QIG_RESULT_RECOVERY');
    assert.equal(wire.posts.length, 1);
    assert.equal(wire.uploads(), 3);
    assert.equal(wire.calls.length, callsBefore);
});

test('a queued request with reference pictures uploads them and posts to the image address', async () => {
    const context = queued(account('carol'), 'carol', 'pixai-references');
    const settings = { provider: 'pixai', pixaiKey: 'k', pixaiModel: TSUBAKI_35, pixaiMode: 'pro',
        pixaiPromptHelper: 'disable', pixaiLoras: `${LORA}:0.5`, pixaiRefImages: [dataUrl()], seed: 5 };
    const wire = scriptedPixai();
    const materialized = [];
    const result = await generateQueuedImageJob(context, { effectId: 'references-1',
        input: { provider: 'pixai', seed: 5, prompt: 'a cat in a hat', negative: 'blurry' },
        settings, fingerprint: roleplayHash(settings), fetchImpl: wire.fetchImpl, readSettings: () => settings,
        materializeSource: async (source, fetchImpl, signal, provider, apiKey) => {
            materialized.push({ source, provider, apiKey });
            return { base64: 'AAAA', format: 'png' };
        },
        wait: async () => {}, withAccount: fn => fn(), readSettingsLocked: () => settings });

    assert.equal(wire.uploads(), 1);
    assert.equal(wire.posts.length, 1);
    assert.equal(wire.posts[0].url, PIXAI_CREATE_URL);
    assert.equal(wire.posts[0].body.modelVersionId, TSUBAKI_35);
    assert.deepEqual(wire.posts[0].body.contextImages, ['101']);
    for (const field of ['loras', 'negativePrompt', 'size', 'promptHelper']) {
        assert.equal(field in wire.posts[0].body, false, field);
    }
    assert.deepEqual(materialized, [{ source: OUTPUT_URL, provider: 'pixai', apiKey: 'k' }]);
    assert.equal(result.base64, 'AAAA');

    // The key travels to PixAI's own address only: never to the upload target.
    const leaked = wire.calls.filter(call => !call.url.startsWith(PIXAI_API_BASE) && call.init?.headers?.Authorization);
    assert.deepEqual(leaked, []);
    // One upload ticket, one registration, one paid submission: all three carry the key.
    const authorized = wire.calls.filter(call => call.url.startsWith(PIXAI_API_BASE) && call.init?.method === 'POST');
    assert.equal(authorized.length, 3);
    assert.ok(authorized.every(call => call.init.headers.Authorization === 'Bearer k'));
});

test('the saved media IDs are reused while the settings stay the same', async () => {
    const context = queued(account('dave'), 'dave', 'pixai-media');
    const settings = { provider: 'pixai', pixaiKey: 'k', pixaiModel: TSUBAKI_2, seed: 1 };
    const options = { effectId: 'media-1', edit: paintedEdit(), apiKey: 'k', fingerprint: roleplayHash(settings),
        withAccount: fn => fn(), readSettingsLocked: () => settings };
    const wire = scriptedPixai();

    const first = await resolveQueuedPixaiMediaIds(context, { ...options, fetchImpl: wire.fetchImpl });
    assert.deepEqual([first.base.mediaId, first.mask.mediaId, first.masked.mediaId], ['101', '102', '103']);
    assert.deepEqual([first.base.width, first.base.height], [848, 1280]);
    const callsAfterUploads = wire.calls.length;
    assert.equal(callsAfterUploads, 9);

    // The same job and settings: no picture is uploaded twice, so the request keeps the IDs it was accepted with.
    const second = await resolveQueuedPixaiMediaIds(context, { ...options, fetchImpl: wire.fetchImpl });
    assert.deepEqual([second.base.mediaId, second.mask.mediaId, second.masked.mediaId], ['101', '102', '103']);
    assert.equal(wire.calls.length, callsAfterUploads);
    assert.equal(wire.posts.length, 0);
});
