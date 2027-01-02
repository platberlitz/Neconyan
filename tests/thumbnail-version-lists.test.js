import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import '../src/fetch-patch.js';
import { setConfigFilePath } from '../src/util.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const originalWorkingDirectory = process.cwd();
const diskCacheEnvironmentKey = 'SILLYTAVERN_PERFORMANCE_USEDISKCACHE';
const originalDiskCacheSetting = process.env[diskCacheEnvironmentKey];
process.env[diskCacheEnvironmentKey] = 'false';
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

const { router: charactersRouter } = await import('../src/endpoints/characters.js');
const { router: avatarsRouter } = await import('../src/endpoints/avatars.js');
const { router: backgroundsRouter } = await import('../src/endpoints/backgrounds.js');
const { router: thumbnailRouter } = await import('../src/endpoints/thumbnails.js');
const { initialiseRoleplayAccount } = await import('../src/roleplay-store.js');

const LONG_LIFETIME = 'private, max-age=31536000, immutable';
const picture = path.join(repoRoot, 'default', 'content', 'assistants', 'miso-female', 'card.png');

describe('picture labels in list answers', () => {
    let baseUrl;
    let directories;
    let server;
    let tempRoot;

    beforeAll(async () => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-thumbnail-lists-'));
        const root = path.join(tempRoot, 'label-user');
        directories = {
            root,
            avatars: path.join(root, 'User Avatars'),
            backgrounds: path.join(root, 'backgrounds'),
            backups: path.join(root, 'backups'),
            characters: path.join(root, 'characters'),
            chats: path.join(root, 'chats'),
            groupChats: path.join(root, 'group chats'),
            groups: path.join(root, 'groups'),
            thumbnailsAvatar: path.join(root, 'thumbnails', 'avatar'),
            thumbnailsAvatarMobile: path.join(root, 'thumbnails', 'avatar', 'mobile'),
            thumbnailsBg: path.join(root, 'thumbnails', 'bg'),
            thumbnailsBgMobile: path.join(root, 'thumbnails', 'bg', 'mobile'),
            thumbnailsPersona: path.join(root, 'thumbnails', 'persona'),
            thumbnailsPersonaMobile: path.join(root, 'thumbnails', 'persona', 'mobile'),
            worlds: path.join(root, 'worlds'),
        };
        for (const directory of Object.values(directories)) {
            fs.mkdirSync(directory, { recursive: true });
        }
        initialiseRoleplayAccount({ owner: 'label-user', directories });
        fs.copyFileSync(picture, path.join(directories.characters, 'Mira.png'));
        fs.copyFileSync(picture, path.join(directories.avatars, 'me.png'));
        fs.copyFileSync(picture, path.join(directories.backgrounds, 'room.png'));
        jest.spyOn(console, 'info').mockImplementation(() => {});

        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = { profile: { handle: 'label-user' }, directories };
            next();
        });
        app.use('/api/characters', charactersRouter);
        app.use('/api/avatars', avatarsRouter);
        app.use('/api/backgrounds', backgroundsRouter);
        app.use('/thumbnail', thumbnailRouter);
        await new Promise(resolve => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(async () => {
        await new Promise(resolve => server.close(resolve));
        jest.restoreAllMocks();
        fs.rmSync(tempRoot, { recursive: true, force: true });
        if (originalDiskCacheSetting === undefined) {
            delete process.env[diskCacheEnvironmentKey];
        } else {
            process.env[diskCacheEnvironmentKey] = originalDiskCacheSetting;
        }
        process.chdir(originalWorkingDirectory);
    });

    async function post(route, body = {}) {
        const response = await fetch(`${baseUrl}${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        expect(response.status).toBe(200);
        return response.json();
    }

    // A label describes the stored thumbnail, so there has to be one before a list can name it for good.
    async function makeThumbnail(type, file) {
        await (await fetch(`${baseUrl}/thumbnail?type=${type}&file=${file}`)).arrayBuffer();
    }

    async function lifetime(type, file, version) {
        const response = await fetch(`${baseUrl}/thumbnail?type=${type}&file=${file}&v=${version}`);
        expect(response.status).toBe(200);
        await response.arrayBuffer();
        return response.headers.get('cache-control');
    }

    test('characters carry a label the picture address accepts, in first and repeated lists', async () => {
        await makeThumbnail('avatar', 'Mira.png');
        const [first] = await post('/api/characters/all');
        const [repeated] = await post('/api/characters/all');
        const single = await post('/api/characters/get', { avatar_url: 'Mira.png' });

        expect(first.thumbnail_version).toMatch(/^[\w-]{16}$/);
        expect(repeated.thumbnail_version).toBe(first.thumbnail_version);
        expect(single.thumbnail_version).toBe(first.thumbnail_version);
        expect(await lifetime('avatar', 'Mira.png', first.thumbnail_version)).toBe(LONG_LIFETIME);
    });

    test('a replaced picture gets a new label in the next list and retires the old one', async () => {
        const [before] = await post('/api/characters/all');
        const replacement = path.join(directories.characters, 'replacement.tmp');
        fs.copyFileSync(picture, replacement);
        fs.renameSync(replacement, path.join(directories.characters, 'Mira.png'));
        await makeThumbnail('avatar', 'Mira.png');
        const [after] = await post('/api/characters/all');

        expect(after.thumbnail_version).not.toBe(before.thumbnail_version);
        expect(await lifetime('avatar', 'Mira.png', before.thumbnail_version)).toBe('public, max-age=0');
        expect(await lifetime('avatar', 'Mira.png', after.thumbnail_version)).toBe(LONG_LIFETIME);
    });

    test('personas keep the plain list unless labels are asked for', async () => {
        expect(await post('/api/avatars/get')).toEqual(['me.png']);

        await makeThumbnail('persona', 'me.png');
        const { images, versions } = await post('/api/avatars/get?versions=1');
        expect(images).toEqual(['me.png']);
        expect(await lifetime('persona', 'me.png', versions['me.png'])).toBe(LONG_LIFETIME);
    });

    test('backgrounds carry a label the picture address accepts', async () => {
        await makeThumbnail('bg', 'room.png');
        const { images } = await post('/api/backgrounds/all');
        expect(images.map(image => image.filename)).toEqual(['room.png']);
        expect(await lifetime('bg', 'room.png', images[0].version)).toBe(LONG_LIFETIME);
    });
});
