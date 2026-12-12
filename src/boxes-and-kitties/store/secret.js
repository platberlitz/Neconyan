import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { readJson, writeJsonAtomic } from './files.js';
import { StoreError, campaignFile } from './paths.js';

// The only module that reads or writes secret.json. Everything else asks it
// for a roll seed or a signature, so the seed never leaves the server before
// the seal reveals it.
export const SECRET_SCHEMA = 'bk.secret/1';
const SECRET_FILE = 'secret.json';
const HEX_64 = /^[0-9a-f]{64}$/;

export function secretPath(dir) {
    return campaignFile(dir, SECRET_FILE);
}

export function createSecret(dir) {
    const secret = {
        schema: SECRET_SCHEMA,
        seed: crypto.randomBytes(32).toString('hex'),
        signKey: crypto.randomBytes(32).toString('hex'),
    };
    writeJsonAtomic(secretPath(dir), secret, { mode: 0o600 });
    return secret;
}

export function readSecret(dir) {
    const secret = readJson(secretPath(dir), SECRET_SCHEMA);
    if (!HEX_64.test(String(secret.seed)) || !HEX_64.test(String(secret.signKey))) {
        throw new StoreError(500, 'bad_secret', 'The campaign secret is damaged.');
    }
    return secret;
}

export function hasSecret(dir) {
    return fs.existsSync(path.join(dir, SECRET_FILE));
}

export function campaignSeed(dir) {
    return readSecret(dir).seed;
}

export function signSeal(dir, headHash, chronicleHash) {
    const { signKey } = readSecret(dir);
    return crypto.createHmac('sha256', Buffer.from(signKey, 'hex')).update(`${headHash}|${chronicleHash}`).digest('hex');
}

export function verifySealSignature(dir, headHash, chronicleHash, signature) {
    const expected = Buffer.from(signSeal(dir, headHash, chronicleHash), 'hex');
    const given = Buffer.from(String(signature || ''), 'hex');
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}
