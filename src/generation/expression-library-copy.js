import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sanitize from 'sanitize-filename';

import { findLibrarySet, libraryAssetUrl, putLibraryFaces, readLibraryObject } from '../boxes-and-kitties/art/library.js';
import { cleanAndEncodeSpriteWebp, MAX_IMAGE_BYTES } from '../boxes-and-kitties/art/sprite-cleanup.js';
import { decodeServerImage, encodeServerImage } from '../media-codecs.js';
import { LIBRARY_FACES, mapFromLibrary, mapToLibrary, similarRows } from '../../public/scripts/extensions/expressions/library-face-map.js';
import { detectImageFormat } from '../../public/scripts/extensions/quick-image-gen/lib/image-metadata.js';
import { expressionSpriteQueue } from './expression-sprite-queue.js';
import { listSpriteFiles, publicErrorMessage, readSpriteFile, saveSpriteFiles, spriteFileStates, spriteFolderParts } from './sprite-storage.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';
import { uiText } from '../../public/scripts/ui-text.js';

const DIRECTIONS = ['to-library', 'from-library'];
const COPY_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_ROWS = 64;
const MAX_PIXELS = 4096 * 4096;

export const LIBRARY_COPY_MEMBER = 'The Library keeps one set per card, so sets for a single character inside a shared card cannot be copied.';
export const LIBRARY_COPY_BUSY = uiText('Sprites for this character are still being drawn. Wait for them to finish, or cancel the queue first.');

const refuse = (message, { status = 400, code = 'LIBRARY_COPY_INVALID' } = {}) => {
    throw Object.assign(new Error(message), { status, code });
};

function record(value, field, allowed) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) refuse(`The ${field} is invalid.`);
    const unknown = Object.keys(value).find(key => !allowed.includes(key));
    if (unknown) refuse(`The ${field} has an unknown field: ${unknown.slice(0, 80)}.`);
    return value;
}

function flag(value, field) {
    if (value === undefined) return false;
    if (typeof value !== 'boolean') refuse(`The ${field} must be true or false.`);
    return value;
}

/** The sprite folder and Library owner, checked against the files they belong to. */
function target(directories, { name, owner }) {
    const parts = typeof name === 'string' ? spriteFolderParts(name) : null;
    if (!parts) refuse('The sprite folder name is invalid.');
    const folder = parts.join('/');
    record(owner, 'owner', ['kind', 'avatar', 'name']);
    const { kind, avatar } = owner;
    if (kind !== 'character' && kind !== 'persona') refuse('The owner must be a character or a persona.');
    if (typeof avatar !== 'string' || !avatar || avatar.length > 255 || sanitize(avatar) !== avatar) refuse('The owner picture is invalid.');
    if (owner.name !== undefined && (typeof owner.name !== 'string' || owner.name.length > 120)) refuse('The owner name must be text of at most 120 characters.');
    if (parts[0] === 'expression-sets') refuse(LIBRARY_COPY_MEMBER, { code: 'LIBRARY_COPY_MEMBER' });
    const personaFolder = `__personas/${createHash('sha256').update(avatar).digest('hex')}`;
    if (kind === 'persona' ? folder !== personaFolder : parts[0] === '__personas') refuse(uiText('That sprite folder belongs to someone else.'));
    const home = kind === 'persona' ? directories.avatars : directories.characters;
    if (!fs.statSync(path.join(home, avatar), { throwIfNoEntry: false })?.isFile()) {
        refuse(formatLocaleSlots(uiText('That ${0} no longer exists.'), kind), { status: 404, code: 'LIBRARY_COPY_OWNER_MISSING' });
    }
    return { folder, kind, avatar, ownerName: owner.name ?? '' };
}

async function libraryRoot(directories) {
    const { libraryRootFor } = await import('../boxes-and-kitties/service.js');
    return libraryRootFor(directories);
}

/** One picture for each expression: the file named after it, else its first extra picture. */
function chatPictures(directories, folder) {
    const paths = new Map(listSpriteFiles(directories, folder).map(item => [path.posix.basename(item.path.split('?')[0]), item.path]));
    const pictures = new Map();
    for (const file of spriteFileStates(directories, folder)) {
        if (!pictures.has(file.label) || file.stem === file.label) {
            pictures.set(file.label, { ...file, path: paths.get(encodeURIComponent(file.filename)) ?? paths.get(file.filename) ?? '' });
        }
    }
    return pictures;
}

/** A chat picture's bytes, with the reason it cannot go to the Library, or '' when it can. */
function chatPicture(directories, folder, file) {
    if (file?.size > MAX_IMAGE_BYTES) return { bytes: null, reason: 'file is larger than 6 MiB' };
    const bytes = file ? readSpriteFile(directories, folder, file.filename) : null;
    if (!bytes?.length) return { bytes, reason: 'the file is missing' };
    return { bytes, reason: COPY_MIMES.has(detectImageFormat(bytes)?.mime) ? '' : 'not a PNG, JPEG or WebP picture' };
}

const reasonOf = error => publicErrorMessage(error).replace(/\.$/, '');

export async function previewLibraryCopy(directories, body) {
    record(body, 'request', ['name', 'owner', 'labels']);
    const { folder, kind, avatar } = target(directories, body);
    const known = body.labels ?? [];
    if (!Array.isArray(known) || known.length > 500 || known.some(label => typeof label !== 'string' || label.length > 80)) refuse('The expression list is invalid.');
    const expressions = [...chatPictures(directories, folder).values()].map(file => {
        const { reason } = chatPicture(directories, folder, file);
        return { label: file.label, path: file.path, copyable: !reason, reason };
    });
    const { set } = findLibrarySet(await libraryRoot(directories), kind, avatar);
    const faces = LIBRARY_FACES.filter(face => set?.faces?.[face]?.assetId).map(face => {
        const { assetId, width, height } = set.faces[face];
        return { face, url: libraryAssetUrl(assetId), width, height };
    });
    return {
        expressions,
        faces,
        allFaces: [...LIBRARY_FACES],
        toLibrary: mapToLibrary(expressions.filter(item => item.copyable).map(item => item.label)),
        fromLibrary: mapFromLibrary(faces.map(item => item.face), [...known, ...expressions.map(item => item.label)]),
    };
}

function copyRows(map, direction) {
    if (!Array.isArray(map) || !map.length || map.length > MAX_ROWS) refuse(formatLocaleSlots(uiText('Choose between 1 and ${0} pictures to copy.'), MAX_ROWS));
    const slots = new Set();
    return map.map(row => {
        const { face, label } = record(row, 'copy list', ['face', 'label']);
        if (!LIBRARY_FACES.includes(face)) refuse('The copy list has a face that Boxes & Kitties does not use.');
        if (typeof label !== 'string' || !label || label.length > 80 || sanitize(`${label}.png`) !== `${label}.png`) refuse('The copy list has an invalid expression name.');
        const slot = direction === 'to-library' ? face : label;
        if (slots.has(slot)) refuse(formatLocaleSlots(uiText('Two pictures are set to go to ${0}. Choose one.'), slot));
        slots.add(slot);
        return { face, label };
    });
}

export async function copyWithLibrary(directories, body) {
    record(body, 'request', ['name', 'owner', 'direction', 'map', 'replace', 'fillSimilar']);
    if (!DIRECTIONS.includes(body.direction)) refuse(uiText('Choose which way to copy.'));
    const replace = flag(body.replace, 'replace choice');
    const fillSimilar = flag(body.fillSimilar, 'similar moods choice');
    const rows = copyRows(body.map, body.direction);
    const owner = target(directories, body);
    const assertIdle = () => {
        if (expressionSpriteQueue.list(directories, owner.folder).pending) refuse(LIBRARY_COPY_BUSY, { status: 409, code: 'LIBRARY_COPY_BUSY' });
    };
    assertIdle();
    const root = await libraryRoot(directories);
    return body.direction === 'to-library'
        ? toLibrary(directories, root, owner, rows, replace)
        : fromLibrary(directories, root, owner, rows, { replace, fillSimilar, assertIdle });
}

async function toLibrary(directories, root, { folder, kind, avatar, ownerName }, rows, replace) {
    const pictures = chatPictures(directories, folder);
    const existing = findLibrarySet(root, kind, avatar).set;
    const skipped = [];
    const kept = [];
    const faces = [];
    for (const { face, label } of rows) {
        if (!replace && existing?.faces?.[face]?.assetId) {
            kept.push(face);
            continue;
        }
        const { bytes, reason } = chatPicture(directories, folder, pictures.get(label));
        if (reason) {
            skipped.push({ face, label, reason });
            continue;
        }
        try {
            const encoded = await cleanAndEncodeSpriteWebp(bytes, { removeBackground: false, trimPadding: false });
            faces.push({ face, bytes: encoded.bytes, width: encoded.width, height: encoded.height });
        } catch (error) {
            skipped.push({ face, label, reason: reasonOf(error) });
        }
    }
    if (!faces.length) return { copied: 0, kept: kept.length, unchanged: 0, skipped };
    const result = await putLibraryFaces(root, { kind, owner: avatar, name: ownerName || existing?.name || '', faces, source: 'upload' });
    return { copied: result.saved.length, kept: kept.length + result.superseded.length, unchanged: result.unchanged.length, skipped };
}

async function fromLibrary(directories, root, { folder, kind, avatar }, rows, { replace, fillSimilar, assertIdle }) {
    const { set } = findLibrarySet(root, kind, avatar);
    const pictures = chatPictures(directories, folder);
    const plan = rows.map(row => ({ ...row, overwrite: replace }));
    if (fillSimilar) plan.push(...similarRows(rows, [...pictures.keys()]).map(row => ({ ...row, overwrite: false })));
    const encoded = new Map();
    const result = { copied: 0, kept: 0, unchanged: 0, skipped: [] };
    for (const { face, label, overwrite } of plan) {
        const current = pictures.get(label);
        if (current && !overwrite) {
            result.kept++;
            continue;
        }
        try {
            if (!encoded.has(face)) {
                const assetId = set?.faces?.[face]?.assetId;
                const object = assetId ? await readLibraryObject(root, assetId) : null;
                if (!object?.bytes?.length) refuse('the Library picture is missing');
                encoded.set(face, Buffer.from(await encodeServerImage(await decodeServerImage(object.bytes, MAX_PIXELS), 'png')));
            }
            const bytes = encoded.get(face);
            if (current?.stem === label && readSpriteFile(directories, folder, current.filename)?.equals(bytes)) {
                result.unchanged++;
                continue;
            }
            assertIdle();
            if (saveSpriteFiles(directories, folder, [{ filename: `${label}.png`, bytes }], { overwrite })) result.copied++;
            else result.kept++;
        } catch (error) {
            result.skipped.push({ face, label, reason: reasonOf(error) });
        }
    }
    return result;
}
