import { Buffer } from 'node:buffer';
import path from 'node:path';
import fs from 'node:fs';

import express from 'express';
import sanitize from 'sanitize-filename';

import { writeFileAtomicSync as writeFileSyncAtomic } from '../atomic-file.js';
import { validateAssetFileName } from './assets.js';
import { clientRelativePath, isPathUnderParent } from '../util.js';
import { uiText } from '../../public/scripts/ui-text.js';

export const router = express.Router();

router.post('/sanitize-filename', async (request, response) => {
    try {
        const fileName = String(request.body.fileName);
        if (!fileName) {
            return response.status(400).send(uiText('No file name was given.'));
        }

        const sanitizedFilename = sanitize(fileName);
        return response.send({ fileName: sanitizedFilename });
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/upload', async (request, response) => {
    try {
        const account = request.get('X-Neconyan-Account');
        if (account && account !== request.user.profile.handle) return response.status(409).send({ error: 'account_changed' });
        if (!request.body.name) {
            return response.status(400).send(uiText('No file name was given.'));
        }

        if (!request.body.data) {
            return response.status(400).send(uiText('No file contents were sent.'));
        }

        // Validate filename
        const validation = validateAssetFileName(request.body.name);
        if (validation.error)
            return response.status(400).send(validation.message);

        const pathToUpload = path.join(request.user.directories.files, request.body.name);
        // Neconyan: Bun before 1.4 ignores fs.writeSync string encodings, so decode before the atomic write.
        writeFileSyncAtomic(pathToUpload, Buffer.from(String(request.body.data), 'base64'));
        const url = clientRelativePath(request.user.directories.root, pathToUpload);
        console.info(`Uploaded file: ${url} from ${request.user.profile.handle}`);
        return response.send({ path: url });
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/delete', async (request, response) => {
    try {
        if (!request.body.path || typeof request.body.path !== 'string') {
            return response.status(400).send(uiText('No file was chosen.'));
        }

        const filesRoot = path.resolve(request.user.directories.files);
        const pathToDelete = path.resolve(request.user.directories.root, request.body.path);
        if (pathToDelete === filesRoot || !isPathUnderParent(filesRoot, pathToDelete)) {
            return response.status(400).send(uiText('That file path is not allowed.'));
        }

        if (!fs.existsSync(pathToDelete)) {
            return response.status(404).send(uiText('That file could not be found.'));
        }

        fs.unlinkSync(pathToDelete);
        console.info(`Deleted file: ${request.body.path} from ${request.user.profile.handle}`);
        return response.sendStatus(200);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/verify', async (request, response) => {
    try {
        if (!Array.isArray(request.body.urls)) {
            return response.status(400).send('No links were given.');
        }

        const verified = {};
        const filesRoot = path.resolve(request.user.directories.files);

        for (const url of request.body.urls) {
            if (typeof url !== 'string' || !url) {
                continue;
            }
            const pathToVerify = path.resolve(request.user.directories.root, url);
            if (pathToVerify === filesRoot || !isPathUnderParent(filesRoot, pathToVerify)) {
                console.warn(`File verification: Invalid path: ${pathToVerify}`);
                continue;
            }
            const fileExists = fs.existsSync(pathToVerify);
            verified[url] = fileExists;
        }

        return response.send(verified);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});
