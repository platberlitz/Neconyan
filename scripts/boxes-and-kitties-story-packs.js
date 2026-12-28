#!/usr/bin/env node

// Builds and checks the story picture packs of Boxes & Kitties, and the Romance backgrounds.
//
//   node scripts/boxes-and-kitties-story-packs.js --pictures <folder> --out <folder>
//       Zips the finished pictures, one pack per story, and rewrites the story rows of the
//       art manifest and its checksum. Pictures that are not drawn yet are counted and left out.
//       Names, roles and head positions of the kamige characters and the words for the Romance
//       backgrounds come from boxes-and-kitties-pack-details.json.
//   node scripts/boxes-and-kitties-story-packs.js --check <folder>
//       Compares every story pack in the folder with the manifest, file by file.
//
// Nothing here touches the network, and the packs of the published release keep their rows.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { imageSize } from 'image-size';

import { ARCHIVE_MAX_BYTES, extractVerifiedZip } from '../src/boxes-and-kitties/assets/archive-stream.js';

const ART_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/boxes-and-kitties/art');
const MANIFEST_FILE = path.join(ART_DIR, 'manifest-v1.json');
const MANIFEST_MODULE = path.join(ART_DIR, 'manifest.js');
const STORY_FILE = path.join(ART_DIR, 'story-pictures.json');
const DETAILS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'boxes-and-kitties-pack-details.json');

export const STORY_CHAPTER = /^(?:story-[a-z0-9-]+|covers-stories|genre-romance)$/;
const NEUTRAL_ALT = 'Story picture';
const FILE_NAME = /^[a-z0-9][a-z0-9-]*\.webp$/;
const KIB = 1024;

export const PICTURE_SHAPES = Object.freeze({
    'story-background': { wide: { w: 1280, h: 720, max: 200 * KIB }, upright: { w: 720, h: 1280, max: 160 * KIB } },
    'story-cg': { wide: { w: 1600, h: 900, max: 210 * KIB }, upright: { w: 900, h: 1600, max: 200 * KIB } },
    'cover': { wide: { w: 1280, h: 720, max: 200 * KIB }, upright: { w: 720, h: 1280, max: 160 * KIB } },
    'background': { wide: { w: 1280, h: 720, max: 200 * KIB }, upright: { w: 720, h: 1280, max: 160 * KIB } },
});
const SPRITE_SHAPE = Object.freeze({ w: 768, h: 1024, max: 210 * KIB });
const SPRITE_BOX = Object.freeze({ x: 0.2, y: 0.04, w: 0.6, h: 0.92 });

const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

/** The same files always give the same archive: stored, sorted by name, with one fixed date. */
export function storedZip(files) {
    const parts = [];
    const directory = [];
    let offset = 0;
    for (const { name, data } of [...files].sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const fileName = Buffer.from(name, 'utf8');
        const fields = Buffer.alloc(26);
        fields.writeUInt16LE(20, 0);
        fields.writeUInt16LE(0x21, 8);
        fields.writeUInt32LE(zlib.crc32(data), 10);
        fields.writeUInt32LE(data.length, 14);
        fields.writeUInt32LE(data.length, 18);
        fields.writeUInt16LE(fileName.length, 22);
        const tail = Buffer.alloc(14);
        tail.writeUInt32LE((0o100644 << 16) >>> 0, 6);
        tail.writeUInt32LE(offset, 10);
        parts.push(Buffer.from('PK\x03\x04', 'latin1'), fields, fileName, data);
        directory.push(Buffer.from('PK\x01\x02\x14\x03', 'latin1'), fields, tail, fileName);
        offset += 30 + fileName.length + data.length;
    }
    const index = Buffer.concat(directory);
    const end = Buffer.alloc(22);
    end.write('PK\x05\x06', 0, 'latin1');
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(index.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...parts, index, end]);
}

function readPicture(file, shape) {
    const data = fs.readFileSync(file);
    const { width, height, type } = imageSize(data);
    const name = path.basename(file);
    if (type !== 'webp') throw new Error(`${name} is not a WebP picture.`);
    if (width !== shape.w || height !== shape.h) throw new Error(`${name} is ${width}x${height}, not ${shape.w}x${shape.h}.`);
    if (data.length > shape.max) throw new Error(`${name} has ${data.length} bytes; the limit is ${shape.max}.`);
    return { name, data, row: { w: width, h: height, bytes: data.length, sha256: sha256(data) } };
}

/** One character: the neutral drawing and a drawing for each mood, or null while one is missing. */
function characterRows({ id, name, role, focus, head }, { chapter, scenario, genre, expressions, findFile }) {
    const drawings = ['', ...expressions].map(mood => ({ mood, file: findFile(`${id}${mood && `-${mood}`}.webp`) }));
    if (drawings.some(({ file }) => !file)) return null;
    const alt = `${name}, ${role}`;
    const tags = ['scenario-sprite', genre, 'ally', 'kittyless-safe'];
    const shared = { scenario, names: [name], role: 'cast' };
    return drawings.map(({ mood, file }) => {
        const picture = readPicture(file, SPRITE_SHAPE);
        const { w, h, bytes, sha256: digest } = picture.row;
        const asset = mood
            ? {
                id: `${id}-${mood}`, baseAssetId: id, expression: mood, kind: 'scenario-sprite-expression', chapter, file: picture.name,
                width: w, height: h, fit: 'contain', bytes, sha256: digest, ...shared, tags: [...tags, 'expression', mood],
                alt: `${alt} (${mood})`, focus, head, safeBox: SPRITE_BOX,
            }
            : {
                id, kind: 'scenario-sprite', subkind: null, genre, chapter, file: picture.name, renditions: [],
                w, h, alpha: true, fit: 'contain', focus, head, safeBox: SPRITE_BOX, bytes, sha256: digest, alt, tags, ...shared,
            };
        return { picture, asset };
    });
}

/** The rows for one pack: the manifest entries, the archive, and the pictures still missing. */
export function buildStoryChapter({ id, title, genre = null, scenario = null, pictures, people = [], expressions = [], findFile, baseUrl, version }) {
    const archive = `bk-art-${id}-v${version}.zip`;
    const assets = [];
    const entries = [];
    const files = [];
    const missing = [];
    for (const picture of [...pictures].sort((a, b) => (a.id < b.id ? -1 : 1))) {
        const shapes = PICTURE_SHAPES[picture.kind];
        const size = `${shapes.upright.w}x${shapes.upright.h}`;
        const wideFile = findFile(`${picture.id}.webp`);
        const uprightFile = findFile(`${picture.id}-${size}.webp`);
        if (!wideFile || !uprightFile) {
            missing.push(picture.id);
            continue;
        }
        const wide = readPicture(wideFile, shapes.wide);
        const upright = readPicture(uprightFile, shapes.upright);
        entries.push(wide, upright);
        files.push(
            { file: wide.name, id: picture.id, variant: 'full', ...wide.row },
            { file: upright.name, id: picture.id, variant: 'phone-portrait', ...upright.row },
        );
        assets.push({
            id: picture.id,
            kind: picture.kind,
            subkind: null,
            genre,
            chapter: id,
            file: wide.name,
            renditions: [{ variant: 'phone-portrait', size, chapter: id, file: upright.name, ...upright.row, focus: { x: 0.5, y: 0.4 } }],
            ...wide.row,
            alpha: false,
            fit: 'cover',
            focus: { x: 0.5, y: 0.42 },
            alt: picture.alt ?? NEUTRAL_ALT,
            tags: picture.tags ?? [],
        });
    }
    for (const person of people) {
        const rows = characterRows(person, { chapter: id, scenario: scenario.id, genre: scenario.genre, expressions, findFile });
        if (!rows) {
            missing.push(person.id);
            continue;
        }
        for (const { picture, asset } of rows) {
            entries.push(picture);
            files.push({ file: picture.name, id: asset.id, variant: 'full', ...picture.row });
            assets.push(asset);
        }
    }
    if (!entries.length) return { assets, chapter: null, zip: null, missing };
    const zip = storedZip(entries);
    if (zip.length > ARCHIVE_MAX_BYTES) throw new Error(`${archive} has ${zip.length} bytes; the limit is ${ARCHIVE_MAX_BYTES}.`);
    const digest = sha256(zip);
    const chapter = {
        id,
        title,
        ...(genre && { genre }),
        archive,
        url: `${baseUrl}/${archive}`,
        format: 'zip',
        bytes: zip.length,
        sha256: digest,
        assetCount: assets.length,
        fileCount: files.length,
        files: files.sort((a, b) => (a.file < b.file ? -1 : 1)),
        zipBytes: zip.length,
        zipSha256: digest,
        uncompressedBytes: files.reduce((sum, file) => sum + file.bytes, 0),
        totalBytes: zip.length,
    };
    return { assets, chapter, zip, missing };
}

export function storyChapterPlans(storyPictures, details = {}) {
    const plans = Object.entries(storyPictures.stories).map(([storyId, story]) => ({
        id: `story-${storyId}`,
        title: story.title,
        pictures: [
            ...story.backgrounds.map(({ id }) => ({ id, kind: 'story-background' })),
            ...story.cgs.map(({ id }) => ({ id, kind: 'story-cg' })),
        ],
        people: details.people?.[storyId],
        expressions: details.expressions,
        scenario: { id: storyId, genre: details.genres?.[storyId] },
    }));
    plans.push({
        id: 'covers-stories',
        title: 'Story covers',
        pictures: Object.values(storyPictures.stories).filter(story => story.cover).map(story => ({ id: story.cover.id, kind: 'cover' })),
    });
    for (const [genre, { title, pictures }] of Object.entries(details.backgrounds ?? {})) {
        plans.push({ id: `genre-${genre}`, title, genre, pictures: pictures.map(picture => ({ ...picture, kind: 'background' })) });
    }
    return plans;
}

/** A manifest with its story rows replaced; every other row and the release details stay as they are. */
export function manifestWithStories(manifest, built) {
    const chapters = manifest.chapters.filter(chapter => !STORY_CHAPTER.test(chapter.id));
    const assets = manifest.assets.filter(asset => !STORY_CHAPTER.test(asset.chapter));
    for (const { chapter, assets: rows } of built) {
        if (!chapter) continue;
        chapters.push(chapter);
        assets.push(...rows);
    }
    const files = chapters.flatMap(chapter => chapter.files);
    const byKind = { ...manifest.counts.byKind };
    delete byKind['story-background'];
    delete byKind['story-cg'];
    for (const kind of ['background', 'cover', 'scenario-sprite', 'story-background', 'story-cg']) {
        const count = assets.filter(asset => asset.kind === kind).length;
        if (count) byKind[kind] = count;
    }
    return {
        ...manifest,
        counts: {
            ...manifest.counts,
            assets: assets.length,
            chapters: chapters.length,
            chapterAssets: chapters.reduce((sum, chapter) => sum + new Set(chapter.files.map(file => file.id)).size, 0),
            chapterFiles: files.length,
            phonePortraitRenditions: assets.flatMap(asset => asset.renditions || []).filter(item => item.variant === 'phone-portrait').length,
            byKind,
        },
        chapters,
        assets,
    };
}

function fileFinder(root) {
    const found = new Map();
    for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
        if (entry.isFile() && FILE_NAME.test(entry.name)) found.set(entry.name, path.join(entry.parentPath, entry.name));
    }
    return name => found.get(name) || null;
}

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

function build(picturesDir, outDir) {
    const manifest = readJson(MANIFEST_FILE);
    const findFile = fileFinder(picturesDir);
    const built = storyChapterPlans(readJson(STORY_FILE), readJson(DETAILS_FILE)).map(plan => buildStoryChapter({
        ...plan,
        findFile,
        baseUrl: manifest.baseUrl,
        version: manifest.artVersion,
    }));
    fs.mkdirSync(outDir, { recursive: true });
    for (const { chapter, zip, missing } of built) {
        if (!chapter) continue;
        fs.writeFileSync(path.join(outDir, chapter.archive), zip);
        console.log(`${chapter.archive}: ${chapter.fileCount} files, ${chapter.bytes} bytes${missing.length ? `, ${missing.length} pictures or characters not drawn yet: do not publish` : ''}`);
    }
    const text = JSON.stringify(manifestWithStories(manifest, built), null, 2) + '\n';
    const digest = sha256(text);
    const source = fs.readFileSync(MANIFEST_MODULE, 'utf8');
    const pinned = source.replace(/(ART_MANIFEST_SHA256 = ')[0-9a-f]{64}'/, `$1${digest}'`);
    if (!pinned.includes(digest)) throw new Error('The manifest checksum in manifest.js was not found.');
    fs.writeFileSync(MANIFEST_FILE, text);
    fs.writeFileSync(MANIFEST_MODULE, pinned);
    console.log(`Manifest ${digest}`);
}

async function check(packDir) {
    const manifest = readJson(MANIFEST_FILE);
    let failed = 0;
    for (const chapter of manifest.chapters.filter(item => STORY_CHAPTER.test(item.id))) {
        const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-story-pack-'));
        try {
            const zip = fs.readFileSync(path.join(packDir, chapter.archive));
            if (zip.length !== chapter.bytes || sha256(zip) !== chapter.sha256) throw new Error('size or checksum differs from the manifest');
            await extractVerifiedZip(zip, { files: chapter.files, namePattern: FILE_NAME, codePrefix: 'art', label: 'art pack' }, stage);
            console.log(`ok ${chapter.archive}`);
        } catch (error) {
            failed += 1;
            console.error(`FAILED ${chapter.archive}: ${error.message}`);
        } finally {
            fs.rmSync(stage, { recursive: true, force: true });
        }
    }
    process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const option = name => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
    if (option('--check')) await check(option('--check'));
    else if (option('--pictures') && option('--out')) build(option('--pictures'), option('--out'));
    else {
        console.error('Usage: --pictures <folder> --out <folder>, or --check <folder>');
        process.exitCode = 1;
    }
}
