import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import archiver from 'archiver';
import sanitize from 'sanitize-filename';
import { getImageBuffers } from '../util.js';
import { deleteSpriteFiles, exportSpriteFiles, listSpriteFiles, publicErrorMessage, saveSpriteFiles } from '../generation/sprite-storage.js';
import { roleplayAccountBase, roleplayAccountStamp } from '../roleplay-store.js';
import { installSpriteModel, processSpriteModel, spriteModelStatus } from '../generation/sprite-models.js';
import { uiText } from '../../public/scripts/ui-text.js';

/** Import optional Risu images through the same protected writer as uploaded sprites. */
export function importRisuSprites(directories, data) {
    const name = data?.data?.name;
    const risu = data?.data?.extensions?.risuai;
    if (!risu || !name) return;
    const images = [...(Array.isArray(risu.additionalAssets) ? risu.additionalAssets : []),
        ...(Array.isArray(risu.emotions) ? risu.emotions : [])];
    if (!images.length) return;
    const selected = new Map();
    for (const [label, encoded] of images) {
        if (!selected.has(label)) selected.set(label, { filename: `${label}.png`, bytes: Buffer.from(String(encoded), 'base64') });
    }
    saveSpriteFiles(directories, name, [...selected.values()], { overwrite: false });
    delete risu.additionalAssets;
    delete risu.emotions;
}

const ZIP_SPRITE_LIMIT = 256;
const ZIP_SPRITE_BYTES = 25 * 1024 * 1024;
const ZIP_SPRITE_TOTAL_BYTES = 256 * 1024 * 1024;

/**
 * Keeps one usable image per sprite name from a ZIP, so a stray duplicate or odd filename
 * skips that file instead of refusing the whole pack.
 * @param {[string, Buffer][]} images Filename and bytes pairs, in archive order
 * @returns {{ filename: string, bytes: Buffer }[]}
 */
export function selectZipSprites(images) {
    const selected = new Map();
    for (const [filename, bytes] of images) {
        const stem = path.parse(filename).name.toLowerCase();
        if (!stem || filename !== sanitize(filename) || /\.svgz?$/i.test(filename) || selected.has(stem)) continue;
        if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > ZIP_SPRITE_BYTES) continue;
        selected.set(stem, { filename, bytes });
    }
    return [...selected.values()].slice(0, ZIP_SPRITE_LIMIT);
}

export const router = express.Router();

router.get('/models', async (_request, response) => {
    try { response.json(await spriteModelStatus()); } catch (error) { response.status(error.status ?? 500).json({ error: error.message }); }
});

router.post('/models/install', async (request, response) => {
    const controller = new AbortController();
    response.on('close', () => { if (!response.writableEnded) controller.abort(); });
    try {
        await installSpriteModel(request.body?.kind, { signal: controller.signal });
        response.json({ ok: true });
    } catch (error) { if (!response.destroyed) response.status(error.status ?? 500).json({ error: error.message }); }
});

router.post('/process', express.raw({ type: 'application/octet-stream', limit: '16mb' }), async (request, response) => {
    const controller = new AbortController();
    response.on('close', () => { if (!response.writableEnded) controller.abort(); });
    try {
        const result = await processSpriteModel(request.query.kind, { data: request.body,
            width: Number(request.query.width), height: Number(request.query.height), scale: Number(request.query.scale || 2),
        }, { signal: controller.signal });
        response.type('application/octet-stream').send(Buffer.from(result.data));
    } catch (error) { if (!response.destroyed) response.status(error.status ?? 500).json({ error: error.message }); }
});

router.get('/get', (request, response) => {
    try { return response.send(listSpriteFiles(request.user.directories, request.query.name)); } catch (error) {
        // A plain status hides why the list was refused; name the problem without server paths.
        return response.status(error.status ?? 500).json({ error: publicErrorMessage(error), code: error.code ?? null });
    }
});

function drawRoute(status, operation) {
    return async (request, response) => {
        try {
            const { expressionSpriteQueue } = await import('../generation/expression-sprite-queue.js');
            return response.status(status).json(operation(expressionSpriteQueue, request));
        } catch (error) {
            return response.status(error.status ?? 500).json({ error: publicErrorMessage(error), code: error.code ?? null });
        }
    };
}

router.post('/draw', drawRoute(202, (queue, request) => queue.enqueue(request.user.directories, request.user.profile.handle, request.body)));
router.get('/draw/jobs', drawRoute(200, (queue, request) => queue.list(request.user.directories, request.query.name)));
router.post('/draw/control', drawRoute(200, (queue, request) => queue.control(request.user.directories, request.body)));

function libraryRoute(operation) {
    return async (request, response) => {
        try {
            const library = await import('../generation/expression-library-copy.js');
            return response.json(await operation(library, request));
        } catch (error) {
            return response.status(error.status ?? 500).json({ error: publicErrorMessage(error), code: error.code ?? null });
        }
    };
}

router.post('/library/preview', libraryRoute((library, request) => library.previewLibraryCopy(request.user.directories, request.body)));
router.post('/library/copy', libraryRoute((library, request) => library.copyWithLibrary(request.user.directories, request.body)));

function answerError(response, error) {
    return response.status(error.status ?? 500).json({ error: publicErrorMessage(error), code: error.code ?? 'SPRITE_REQUEST_FAILED' });
}

function refuse(status, code, message) {
    throw Object.assign(new Error(message), { status, code });
}

router.post('/export', async (request, response) => {
    try {
        const files = exportSpriteFiles(request.user.directories, request.body.name);
        if (!files.length) refuse(404, 'SPRITES_EMPTY', 'There are no expression pictures to export yet. Add one first.');
        const archive = archiver('zip', { zlib: { level: 6 } });
        archive.on('error', error => response.destroy(error));
        response.on('close', () => archive.abort());
        response.attachment(`${request.body.name.replaceAll('/', '-')}-expressions.zip`);
        archive.pipe(response);
        for (const file of files) archive.append(file.bytes, { name: file.filename });
        await archive.finalize();
    } catch (error) {
        if (response.headersSent) response.destroy(error);
        else answerError(response, error);
    }
});

router.post('/delete', (request, response) => {
    try {
        if (!request.body.name || !(request.body.spriteName || request.body.label)) refuse(400, 'SPRITE_REQUEST_INVALID', uiText('Choose the expression picture to delete, then try again.'));
        deleteSpriteFiles(request.user.directories, request.body.name, request.body.spriteName || request.body.label);
        return response.sendStatus(200);
    } catch (error) { return answerError(response, error); }
});

router.post('/upload-zip', async (request, response) => {
    const uploaded = request.file && path.join(request.file.destination, request.file.filename);
    try {
        if (!uploaded || !request.body.name) refuse(400, 'SPRITE_REQUEST_INVALID', uiText('Choose a character and a ZIP file, then try again.'));
        const base = roleplayAccountBase(request.user.directories);
        if (!base) refuse(409, 'SPRITE_ACCOUNT_UNAVAILABLE', uiText('Your account data is not ready yet. Reload the page, then try again.'));
        const account = roleplayAccountStamp(base);
        const images = selectZipSprites(await getImageBuffers(uploaded, { maxEntryBytes: ZIP_SPRITE_BYTES, maxFiles: ZIP_SPRITE_LIMIT * 2, maxTotalBytes: ZIP_SPRITE_TOTAL_BYTES }));
        const count = images.length ? saveSpriteFiles(request.user.directories, request.body.name, images, { account }) : 0;
        return response.send({ ok: true, count });
    } catch (error) { return answerError(response, error); } finally { if (uploaded) fs.rmSync(uploaded, { force: true }); }
});

router.post('/upload', (request, response) => {
    const uploaded = request.file && path.join(request.file.destination, request.file.filename);
    try {
        if (!uploaded || !request.body.label || !request.body.name) refuse(400, 'SPRITE_REQUEST_INVALID', uiText('Choose an expression and a picture, then try again.'));
        const spriteName = request.body.spriteName || request.body.label;
        if (fs.statSync(uploaded).size > 25 * 1024 * 1024) refuse(413, 'SPRITE_TOO_LARGE', uiText('That picture is larger than 25 MiB. Choose a smaller one, then try again.'));
        saveSpriteFiles(request.user.directories, request.body.name,
            [{ filename: spriteName + path.extname(request.file.originalname), bytes: fs.readFileSync(uploaded) }]);
        return response.send({ ok: true });
    } catch (error) { return answerError(response, error); } finally { if (uploaded) fs.rmSync(uploaded, { force: true }); }
});
