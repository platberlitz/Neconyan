import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { fixture } from './roleplay-transactions-fixture.js';

const { createExpressionSpriteQueue, SPRITE_QUEUE_BASE_MISSING, SPRITE_QUEUE_BASE_REPEATED, SPRITE_QUEUE_KEY_LEFT, SPRITE_QUEUE_REPEATED } = await import('../src/generation/expression-sprite-queue.js');
const { decodeServerImage, encodeServerImage } = await import('../src/media-codecs.js');
const { listJobs } = await import('../src/jobs/store.js');
const { router } = await import('../src/endpoints/sprites.js');
const { buildExpressionSpritePrompt, getExpressionSpriteNegative } = await import('../public/scripts/extensions/expressions/sprite-prompts.js');

const EDITING = { provider: 'nanobanana', nanobananaKey: 'secret' };
const DRAWING = { provider: 'together', togetherKey: 'secret', togetherModel: 'fixture-image', seed: 7, width: 640, height: 960 };

function painted({ backdrop = [0, 255, 0, 255], figure = [200, 40, 60, 255], left = 8, size = 32 } = {}) {
    const data = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) data.set(x >= left && x < left + 10 && y >= 6 && y < 28 ? figure : backdrop, (y * size + x) * 4);
    }
    return { width: size, height: size, data };
}

const picture = async options => Buffer.from(await encodeServerImage(painted(options)));

async function setup(t, { settings = EDITING, run, ...options } = {}) {
    const f = fixture(t);
    const directories = f.scope.directories;
    directories.userImages = path.join(directories.root, 'user', 'images');
    fs.mkdirSync(directories.userImages, { recursive: true });
    const bytes = await picture();
    const calls = [];
    const queue = createExpressionSpriteQueue({
        readSettings: () => settings,
        runImage: async request => {
            calls.push(request);
            return await run?.(request, calls.length) ?? bytes;
        },
        ...options,
    });
    const folder = path.join(directories.characters, 'Nova');
    const put = (name, content) => { fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, name), content); };
    const draw = body => queue.enqueue(directories, f.scope.owner, {
        name: 'Nova', labels: ['joy'], context: { characterName: 'Nova', characterCard: 'Red coat.' }, options: { pose: 'lively' }, ...body,
    });
    const control = (action, extra) => queue.control(directories, { name: 'Nova', action, ...extra });
    const statuses = () => Object.fromEntries(queue.list(directories, 'Nova').jobs.map(job => [job.spriteName, job.status]));
    return { ...f, directories, queue, calls, bytes, folder, put, draw, control, statuses, idle: () => queue.idle(directories) };
}

function gate() {
    let open;
    const opened = new Promise(resolve => { open = resolve; });
    return { open, opened };
}

const until = async check => { while (!check()) await new Promise(resolve => setTimeout(resolve, 2)); };

test('neutral is drawn first and every other face is redrawn from the saved base', async t => {
    const f = await setup(t);
    const accepted = f.draw({ labels: ['joy', 'neutral', 'anger'], cues: 'silver earrings', globalCues: 'soft ink' });
    assert.match(accepted.groupId, /^expr_[0-9a-f]{12}$/);
    assert.deepEqual([accepted.requests, accepted.reference], [3, 'base']);
    assert.deepEqual(accepted.jobs.map(job => [job.label, job.isBase, job.baseJobId]), [
        ['neutral', true, null], ['joy', false, accepted.jobs[0].jobId], ['anger', false, accepted.jobs[0].jobId]]);
    await f.idle();
    assert.deepEqual(f.statuses(), { neutral: 'done', joy: 'done', anger: 'done' });
    assert.equal(f.calls[0].editReference, undefined);
    assert.match(f.calls[0].prompt, /Expression to show: neutral/);
    const base = `data:image/png;base64,${fs.readFileSync(path.join(f.folder, 'neutral.png')).toString('base64')}`;
    for (const call of f.calls.slice(1)) {
        assert.equal(call.editReference, base);
        assert.match(call.prompt, /Redraw the character in the reference picture/);
    }
    for (const call of f.calls) assert.match(call.prompt, /silver earrings\. soft ink/);
    const saved = await decodeServerImage(fs.readFileSync(path.join(f.folder, 'joy.png')));
    assert.deepEqual([saved.width, saved.height, saved.data[3], saved.data[(16 * 32 + 12) * 4 + 3]], [32, 32, 0, 255]);
});

test('a lively figure stays where it was drawn and a steady one is centred', async t => {
    const off = await picture({ left: 4 });
    const opaque = async pose => {
        const f = await setup(t, { run: () => off });
        f.draw({ options: { pose } });
        await f.idle();
        const image = await decodeServerImage(fs.readFileSync(path.join(f.folder, 'joy.png')));
        return Array.from({ length: 32 }, (_, x) => x).filter(x => image.data[(16 * 32 + x) * 4 + 3] > 200)[0];
    };
    const lively = await opaque('lively');
    assert.ok(lively <= 5, `lively starts at ${lively}`);
    assert.ok(await opaque('steady') > lively + 3);
});

test('an existing neutral is the reference, and no neutral means the description alone', async t => {
    const f = await setup(t);
    assert.equal(f.draw().reference, 'description');
    await f.idle();
    assert.equal(f.calls[0].editReference, undefined);
    f.put('neutral-2.png', await picture({ figure: [1, 2, 200, 255] }));
    f.put('neutral.png', f.bytes);
    assert.equal(f.draw({ labels: ['anger'] }).reference, 'base');
    await f.idle();
    assert.equal(f.calls[1].editReference, `data:image/png;base64,${f.bytes.toString('base64')}`);
});

/** Paints several blocks [left, top, width, height, colour] on one flat backdrop. */
const blocks = async (list, backdrop = [0, 255, 0, 255]) => {
    const image = painted({ backdrop, figure: backdrop, size: 48 });
    for (const [left, top, width, height, colour] of list) {
        for (let y = top; y < top + height; y++) for (let x = left; x < left + width; x++) image.data.set(colour, (y * 48 + x) * 4);
    }
    return Buffer.from(await encodeServerImage(image));
};
const RED = [200, 40, 60, 255];
const BLUE = [30, 40, 200, 255];
const TWICE = [[5, 8, 14, 34, RED], [28, 8, 14, 34, RED]];

test('a base with the same figure twice is not saved and never pays for the faces that need it', async t => {
    const doubled = await blocks(TWICE);
    const f = await setup(t, { run: () => doubled });
    f.put('neutral.png', f.bytes);
    f.put('joy.png', f.bytes);
    f.draw({ labels: ['neutral', 'joy', 'anger'], replace: true });
    await f.idle();
    const { jobs } = f.queue.list(f.directories, 'Nova');
    assert.deepEqual(jobs.map(job => [job.label, job.status, job.error]), [
        ['neutral', 'failed', SPRITE_QUEUE_REPEATED], ['joy', 'failed', SPRITE_QUEUE_BASE_MISSING], ['anger', 'failed', SPRITE_QUEUE_BASE_MISSING]]);
    assert.equal(f.calls.length, 1);
    for (const name of ['neutral.png', 'joy.png']) assert.deepEqual(fs.readFileSync(path.join(f.folder, name)), f.bytes);
    assert.equal(fs.existsSync(path.join(f.folder, 'anger.png')), false);
});

test('a saved base with the same figure twice is refused before anything is paid for', async t => {
    const f = await setup(t);
    const saved = await blocks(TWICE, [0, 0, 0, 0]);
    f.put('neutral.png', saved);
    f.draw();
    await f.idle();
    assert.equal(f.calls.length, 0);
    assert.equal(f.queue.list(f.directories, 'Nova').jobs[0].error, SPRITE_QUEUE_BASE_REPEATED);
    assert.deepEqual(fs.readFileSync(path.join(f.folder, 'neutral.png')), saved);
});

test('loose hands, props, different companions and a custom prompt are not mistaken for a repeated figure', async t => {
    const valid = {
        hands: [[17, 8, 14, 34, RED], [5, 20, 4, 5, RED], [39, 20, 4, 5, RED]],
        prop: [[5, 8, 14, 34, RED], [28, 8, 14, 34, BLUE]],
        smaller: [[5, 8, 14, 34, RED], [28, 18, 14, 24, RED]],
        touching: [[5, 8, 14, 34, RED], [19, 8, 14, 34, RED]],
    };
    for (const [name, list] of Object.entries(valid)) {
        const drawn = await blocks(list);
        const f = await setup(t, { run: () => drawn });
        f.draw({ labels: ['neutral', 'joy'] });
        await f.idle();
        assert.deepEqual(f.statuses(), { neutral: 'done', joy: 'done' }, name);
    }
    const twins = await blocks(TWICE);
    const f = await setup(t, { run: () => twins });
    f.draw({ labels: ['neutral', 'joy'], options: { pose: 'steady', promptTemplate: 'Draw the twins side by side, {{expression}}.' } });
    await f.idle();
    assert.deepEqual(f.statuses(), { neutral: 'done', joy: 'done' });
});

test('PixAI only receives the base when that is asked for', async t => {
    const f = await setup(t, { settings: { provider: 'pixai', pixaiKey: 'secret', pixaiModel: 'tsubaki.3' } });
    f.put('neutral.png', f.bytes);
    f.draw();
    await f.idle();
    assert.equal(f.calls[0].editReference, undefined);
    assert.equal(f.calls[0].textOnly, true);
});

test('faces waiting for a failed base are not drawn, and Retry draws the base first', async t => {
    const f = await setup(t, { run: (_request, count) => { if (count === 1) throw new Error('Provider is busy.'); } });
    f.draw({ labels: ['joy', 'neutral'] });
    await f.idle();
    const { jobs } = f.queue.list(f.directories, 'Nova');
    assert.deepEqual(jobs.map(job => [job.label, job.status, job.error]), [
        ['neutral', 'failed', 'Provider is busy.'], ['joy', 'failed', SPRITE_QUEUE_BASE_MISSING]]);
    assert.equal(f.calls.length, 1);
    f.control('retry');
    await f.idle();
    assert.deepEqual(f.statuses(), { neutral: 'done', joy: 'done' });
    assert.match(f.calls[1].prompt, /Expression to show: neutral/);
    assert.ok(f.calls[2].editReference);
});

test('pause holds the queue, resume continues it and cancel stops the running call', async t => {
    const first = gate();
    const f = await setup(t, { run: ({ signal }, count) => count === 1 ? first.opened : count === 3
        ? new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))) : null });
    f.draw({ labels: ['joy', 'anger', 'fear', 'sadness'] });
    f.control('pause');
    first.open();
    await f.idle();
    assert.deepEqual(f.statuses(), { joy: 'done', anger: 'queued', fear: 'queued', sadness: 'queued' });
    f.control('resume');
    await until(() => f.calls.length === 3);
    f.control('cancel');
    await f.idle();
    assert.deepEqual(f.statuses(), { joy: 'done', anger: 'done', fear: 'cancelled', sadness: 'cancelled' });
    assert.equal(fs.existsSync(path.join(f.folder, 'fear.png')), false);
});

test('a picture saved while a face is drawn is kept, for missing faces and for redraws', async t => {
    const upload = Buffer.from(await picture({ figure: [9, 9, 200, 255] }));
    const f = await setup(t, { run: ({ prompt }) => { f.put(/: joy\./.test(prompt) ? 'joy.webp' : 'anger.png', upload); } });
    f.put('anger.png', await picture({ size: 40 }));
    f.draw({ labels: ['joy'] });
    f.draw({ labels: ['anger'], replace: true });
    await f.idle();
    assert.deepEqual(f.statuses(), { joy: 'superseded', anger: 'superseded' });
    assert.deepEqual(fs.readdirSync(f.folder).sort(), ['anger.png', 'joy.webp']);
    assert.deepEqual(fs.readFileSync(path.join(f.folder, 'anger.png')), upload);
});

test('a face that already has a picture is never paid for unless it is replaced', async t => {
    const f = await setup(t);
    f.put('joy.webp', f.bytes);
    f.draw();
    await f.idle();
    assert.equal(f.calls.length, 0);
    f.draw({ replace: true });
    await f.idle();
    assert.equal(f.calls.length, 1);
    assert.deepEqual(fs.readdirSync(f.folder), ['joy.png']);
});

test('a redraw targets the chosen extra picture and leaves the main one alone', async t => {
    const f = await setup(t);
    f.put('joy.png', f.bytes);
    f.put('joy-1.png', f.bytes);
    f.draw({ targets: [{ label: 'joy', spriteName: 'joy-1' }], replace: true });
    await f.idle();
    assert.deepEqual(fs.readFileSync(path.join(f.folder, 'joy.png')), f.bytes);
    assert.notDeepEqual(fs.readFileSync(path.join(f.folder, 'joy-1.png')), f.bytes);
});

test('asking twice draws a face once', async t => {
    const first = gate();
    const f = await setup(t, { run: (_request, count) => count === 1 ? first.opened : null });
    f.draw({ labels: ['neutral'] });
    const again = f.draw({ labels: ['neutral', 'joy'] });
    assert.equal(again.requests, 1);
    first.open();
    await f.idle();
    assert.equal(f.calls.length, 2);
    assert.ok(f.calls[1].editReference);
});

test('a backdrop that cannot be removed fails without touching the current picture', async t => {
    // A busy painted strip down one side keeps the cutout from clearing the border.
    let seed = 11;
    const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32 * 255;
    const strip = Array.from({ length: 64 }, () => [random(), random(), random()]);
    const image = { width: 240, height: 360, data: new Uint8ClampedArray(240 * 360 * 4) };
    for (let y = 0; y < 360; y++) for (let x = 0; x < 240; x++) {
        const figure = x >= 90 && x < 150 && y >= 60 && y < 345;
        const colour = figure ? [240, 240, 236] : x < 24 ? strip[Math.floor(y / 12) % 64] : [254, 28, 115];
        image.data.set([...colour.map(value => value + random() / 25 - 5), 255], (y * 240 + x) * 4);
    }
    const bad = Buffer.from(await encodeServerImage(image));
    const f = await setup(t, { run: () => bad });
    f.put('joy.png', f.bytes);
    f.draw({ replace: true });
    await f.idle();
    const [job] = f.queue.list(f.directories, 'Nova').jobs;
    assert.equal(job.status, 'failed');
    assert.equal(job.error, SPRITE_QUEUE_KEY_LEFT);
    assert.deepEqual(fs.readFileSync(path.join(f.folder, 'joy.png')), f.bytes);
});

// Flat but dull green, as some providers draw it, straddling the colour steps the general remover groups by.
function dullBackdrop(colour) {
    const image = { width: 240, height: 360, data: new Uint8ClampedArray(240 * 360 * 4) };
    for (let y = 0; y < 360; y++) for (let x = 0; x < 240; x++) {
        const body = x >= 80 && x < 160 && y >= 60 && y < 330;
        const gap = x >= 100 && x < 120 && y >= 150 && y < 190;
        const noise = (x * 7 + y * 3) % 4 - 2;
        image.data.set(body && !gap ? [200, 90, 60, 255] : [...colour(x, y).map(value => value + noise), 255], (y * 240 + x) * 4);
    }
    return image;
}

test('a flat dull green backdrop is removed, gaps included', async t => {
    const bytes = Buffer.from(await encodeServerImage(dullBackdrop(() => [64, 114, 64])));
    const f = await setup(t, { run: () => bytes });
    f.draw();
    await f.idle();
    assert.equal(f.statuses().joy, 'done');
    const saved = await decodeServerImage(fs.readFileSync(path.join(f.folder, 'joy.png')));
    const alpha = (x, y) => saved.data[(y * saved.width + x) * 4 + 3];
    assert.deepEqual([alpha(2, 2), alpha(237, 357), alpha(110, 170), alpha(140, 200)], [0, 0, 0, 255]);
});

test('a soft glow painted around the figure is removed, and green clothing stays', async t => {
    const backdrop = [2, 136, 48];
    const glow = backdrop.map(value => Math.round(value + (255 - value) * 0.15));
    const image = { width: 240, height: 360, data: new Uint8ClampedArray(240 * 360 * 4) };
    const inside = (x, y, edge) => x >= 80 - edge && x < 160 + edge && y >= 60 - edge && y < 330 + edge;
    for (let y = 0; y < 360; y++) for (let x = 0; x < 240; x++) {
        const colour = inside(x, y, 0) ? (y > 150 && y < 260 ? [30, 90, 45] : [200, 90, 60]) : inside(x, y, 5) ? glow : backdrop;
        image.data.set([...colour, 255], (y * 240 + x) * 4);
    }
    const bytes = Buffer.from(await encodeServerImage(image));
    const f = await setup(t, { run: () => bytes });
    f.draw();
    await f.idle();
    assert.equal(f.statuses().joy, 'done');
    const saved = await decodeServerImage(fs.readFileSync(path.join(f.folder, 'joy.png')));
    const alpha = (x, y) => saved.data[(y * saved.width + x) * 4 + 3];
    assert.deepEqual([alpha(77, 200), alpha(162, 100), alpha(120, 57)], [0, 0, 0]);
    assert.deepEqual([alpha(83, 200), alpha(156, 200), alpha(120, 100)], [255, 255, 255]);
});

test('a picture that is still opaque after the cutout is refused', async t => {
    const bytes = Buffer.from(await encodeServerImage(dullBackdrop((x, y) => [40 + x % 160, 60 + y % 160, 90])));
    const f = await setup(t, { run: () => bytes });
    f.put('joy.png', f.bytes);
    f.draw({ replace: true });
    await f.idle();
    const [job] = f.queue.list(f.directories, 'Nova').jobs;
    assert.equal(job.status, 'failed');
    assert.equal(job.error, SPRITE_QUEUE_KEY_LEFT);
    assert.deepEqual(fs.readFileSync(path.join(f.folder, 'joy.png')), f.bytes);
});

test('matting runs before enlargement', async t => {
    const kinds = [];
    const f = await setup(t, { processModel: async (kind, image) => {
        kinds.push(kind);
        return kind === 'matting' ? { data: new Uint8Array(image.width * image.height).fill(255) }
            : { width: 64, height: 64, data: new Uint8ClampedArray(64 * 64 * 4).fill(255) };
    } });
    f.draw({ options: { matting: true, upscale: 2 } });
    await f.idle();
    assert.deepEqual(kinds, ['matting', 'upscale']);
    assert.equal((await decodeServerImage(fs.readFileSync(path.join(f.folder, 'joy.png')))).width, 64);
});

test('requests are checked strictly before anything is drawn', async t => {
    const f = await setup(t);
    for (const body of [{ extra: 1 }, { name: '../Nova' }, { labels: [] }, { labels: ['x'.repeat(81)] }, { labels: ['a/b'] },
        { labels: Array.from({ length: 65 }, (_, i) => `l${i}`) }, { targets: [{ label: 'anger', spriteName: 'anger' }] },
        { options: { framing: 'wide' } }, { options: { colour: 'red' } }, { options: { upscale: 3 } }, { cues: 'x'.repeat(401) }, { replace: 'yes' }]) {
        assert.throws(() => f.draw(body), { status: 400 }, JSON.stringify(body).slice(0, 80));
    }
    assert.throws(() => f.control('explode'), { status: 400 });
    const unset = await setup(t, { settings: {} });
    assert.throws(() => unset.draw(), error => error.status === 409 && /Quick Image Gen is not ready/.test(error.message));
    assert.equal(unset.queue.list(unset.directories, 'Nova').qig.available, false);
});

test('finished pictures leave the list after a minute and failures stay readable', async t => {
    let time = 1_000_000;
    const f = await setup(t, { now: () => time, run: ({ prompt }) => { if (/: anger\./.test(prompt)) throw Object.assign(new Error('/srv/secret'), { syscall: 'open' }); } });
    f.draw({ labels: ['joy', 'anger'] });
    await f.idle();
    time += 61_000;
    const { jobs } = f.queue.list(f.directories, 'Nova');
    assert.deepEqual(jobs.map(job => [job.label, job.status]), [['anger', 'failed']]);
    assert.equal(jobs[0].error.includes('/srv'), false);
});

test('the provider receives the same prompt, negative prompt, model and size as a picture drawn from the page', async t => {
    const settings = { ...DRAWING, negativePrompt: 'blurry' };
    const requests = [];
    const f = await setup(t, { runImage: undefined, readSettings: undefined, fetchImpl: async (_url, init) => {
        requests.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ data: [{ b64_json: f.bytes.toString('base64') }] }), { headers: { 'Content-Type': 'application/json' } });
    } });
    fs.writeFileSync(path.join(f.directories.root, 'settings.json'), JSON.stringify({ extension_settings: { 'quick-image-gen': settings } }));
    f.draw();
    await f.idle();
    assert.deepEqual(f.statuses(), { joy: 'done' });
    const { generateQuickImageGenImage } = await import('../src/generation/quick-image-gen.js');
    const context = { characterName: 'Nova', characterCard: 'Red coat.', framing: 'bust', background: 'green', pose: 'lively' };
    await generateQuickImageGenImage({ directories: f.directories, prompt: buildExpressionSpritePrompt('joy', context),
        negative: `blurry, ${getExpressionSpriteNegative('green', 'lively')}`, settings, signal: new AbortController().signal,
        fetch: async (_url, init) => {
            requests.push(JSON.parse(init.body));
            return new Response(JSON.stringify({ data: [{ b64_json: f.bytes.toString('base64') }] }), { headers: { 'Content-Type': 'application/json' } });
        } });
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0], requests[1]);
    assert.deepEqual(listJobs(f.directories, { owner: f.scope.owner }), []);
});

test('the routes answer 202 for a draw and a named error otherwise', async t => {
    const f = await setup(t);
    const app = express();
    app.use(express.json(), (request, _response, next) => {
        request.user = { directories: f.directories, profile: { handle: f.scope.owner } };
        next();
    }, router);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const call = async (url, body) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, body
            ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
        return [response.status, await response.json()];
    };
    const [refused, reason] = await call('/draw', { name: 'Nova', labels: ['joy'] });
    assert.deepEqual([refused, reason.code], [409, 'QIG_NOT_READY']);
    const [listed, state] = await call('/draw/jobs?name=Nova');
    assert.deepEqual([listed, state.jobs, state.pending, state.qig.available], [200, [], 0, false]);
    assert.equal((await call('/draw/control', { name: 'Nova', action: 'pause' }))[0], 200);
    assert.equal((await call('/draw/control', { name: 'Nova', action: 'no' }))[0], 400);
    assert.equal((await call('/draw/jobs'))[0], 400);
    fs.writeFileSync(path.join(f.directories.root, 'settings.json'), JSON.stringify({ extension_settings: { 'quick-image-gen': DRAWING } }));
    f.put('joy.png', f.bytes);
    // The face exists already, so this accepted request ends without a paid call.
    assert.equal((await call('/draw', { name: 'Nova', labels: ['joy'] }))[0], 202);
});
