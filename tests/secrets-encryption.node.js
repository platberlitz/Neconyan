import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const { encrypt, decrypt, isEncrypted, getEncryptionPassphrase } = await import('../src/encryption.js');
const { SECRET_KEYS, SecretManager, readSecret, migrateFlatSecrets, stripNeverExportedSecrets } = await import('../src/endpoints/secrets.js');

const MAGIC_HEADER = Buffer.from('STENC01');
const SALT_LENGTH = 32;
const IV_LENGTH = 16;
const AUTH_TAG_LENGTH = 16;
const SCRYPT_PARAMS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function createDirectories(t) {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-secrets-enc-'));
    const root = path.join(baseDir, 'root');
    const backups = path.join(baseDir, 'backups');
    fs.mkdirSync(root, { recursive: true });
    fs.mkdirSync(backups, { recursive: true });
    t.after(() => {
        fs.rmSync(baseDir, { recursive: true, force: true });
    });
    return { root, backups };
}

function withEncryptionEnv(t, { enabled, passphrase }) {
    const keys = ['SILLYTAVERN_ENCRYPTSECRETS_ENABLED', 'SILLYTAVERN_ENCRYPTSECRETS_PASSPHRASE'];
    const prior = new Map();
    for (const key of keys) {
        prior.set(key, {
            present: Object.hasOwn(process.env, key),
            value: process.env[key],
        });
    }
    t.after(() => {
        for (const [key, entry] of prior.entries()) {
            if (entry.present) {
                process.env[key] = entry.value;
            } else {
                delete process.env[key];
            }
        }
    });

    process.env.SILLYTAVERN_ENCRYPTSECRETS_ENABLED = String(enabled);
    if (passphrase === undefined) {
        delete process.env.SILLYTAVERN_ENCRYPTSECRETS_PASSPHRASE;
    } else {
        process.env.SILLYTAVERN_ENCRYPTSECRETS_PASSPHRASE = passphrase;
    }
}

test('encrypt / isEncrypted / decrypt round-trip and rejection checks', () => {
    const passphrase = 'test-passphrase-value';

    const encryptedEmpty = encrypt('{}', passphrase);
    assert.equal(isEncrypted(encryptedEmpty), true);
    assert.equal(decrypt(encryptedEmpty, passphrase), '{}');

    const multiKey = JSON.stringify({
        [SECRET_KEYS.OPENAI]: [{ id: '1', value: 'sk-test-12345', label: 'Primary', active: true }],
        [SECRET_KEYS.CLAUDE]: [{ id: '2', value: 'sk-ant-67890', label: 'Backup', active: true }],
    });
    const encryptedMulti = encrypt(multiKey, passphrase);
    assert.equal(isEncrypted(encryptedMulti), true);
    assert.equal(decrypt(encryptedMulti, passphrase), multiKey);

    assert.throws(() => decrypt(encryptedEmpty, 'wrong-passphrase'));
    assert.throws(() => decrypt(Buffer.from('{}'), passphrase));
    assert.equal(isEncrypted(Buffer.from('{}')), false);
    assert.equal(isEncrypted(Buffer.from('STENC01')), false);
});

test('two-way KDF and STENC01 wire-format compatibility with NFC/NFD normalisation', () => {
    const sample = JSON.stringify({ hello: 'world' });
    const nfcPassphrase = 'caf\u00e9-passphrase';
    const nfdPassphrase = 'cafe\u0301-passphrase';

    // (a) encrypt() output -> manual scrypt + AES-256-GCM decrypt
    const encrypted = encrypt(sample, nfcPassphrase);
    assert.equal(encrypted.subarray(0, MAGIC_HEADER.length).equals(MAGIC_HEADER), true);
    let offset = MAGIC_HEADER.length;
    const salt = encrypted.subarray(offset, offset + SALT_LENGTH); offset += SALT_LENGTH;
    const iv = encrypted.subarray(offset, offset + IV_LENGTH); offset += IV_LENGTH;
    const authTag = encrypted.subarray(offset, offset + AUTH_TAG_LENGTH); offset += AUTH_TAG_LENGTH;
    const ciphertext = encrypted.subarray(offset);

    const derivedKey = crypto.scryptSync(nfcPassphrase.normalize('NFC'), salt, 32, SCRYPT_PARAMS);
    const decipher = crypto.createDecipheriv('aes-256-gcm', derivedKey, iv, { authTagLength: AUTH_TAG_LENGTH });
    decipher.setAuthTag(authTag);
    const manualPlaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    assert.equal(manualPlaintext, sample);

    // (b) manual STENC01 buffer (NFC) -> decrypt() (NFD)
    const manualSalt = crypto.randomBytes(SALT_LENGTH);
    const manualIv = crypto.randomBytes(IV_LENGTH);
    const manualKey = crypto.scryptSync(nfcPassphrase.normalize('NFC'), manualSalt, 32, SCRYPT_PARAMS);
    const cipher = crypto.createCipheriv('aes-256-gcm', manualKey, manualIv, { authTagLength: AUTH_TAG_LENGTH });
    const manualCiphertext = Buffer.concat([cipher.update(sample, 'utf8'), cipher.final()]);
    const manualTag = cipher.getAuthTag();
    const manualBuffer = Buffer.concat([MAGIC_HEADER, manualSalt, manualIv, manualTag, manualCiphertext]);

    assert.equal(decrypt(manualBuffer, nfdPassphrase), sample);
});

test('SecretManager round-trip with auto-generated .secret_key and disabled-mode error', (t) => {
    const directories = createDirectories(t);
    withEncryptionEnv(t, { enabled: true, passphrase: undefined });

    const manager = new SecretManager(directories);
    const id1 = manager.writeSecret(SECRET_KEYS.OPENAI, 'sk-first-secret-value', 'First');
    assert.equal(fs.existsSync(path.join(directories.root, '.secret_key')), true);

    const rawAfterFirstWrite = fs.readFileSync(manager.filePath);
    assert.equal(isEncrypted(rawAfterFirstWrite), true);
    assert.equal(rawAfterFirstWrite.includes('sk-first-secret-value'), false);
    assert.equal(readSecret(directories, SECRET_KEYS.OPENAI), 'sk-first-secret-value');

    // Equal-length value to verify sharedSecretsCache invalidation across rotateSecret
    const id2 = manager.writeSecret(SECRET_KEYS.OPENAI, 'sk-other-secret-value', 'Second');
    assert.equal(readSecret(directories, SECRET_KEYS.OPENAI), 'sk-other-secret-value');

    manager.rotateSecret(SECRET_KEYS.OPENAI, id1);
    assert.equal(readSecret(directories, SECRET_KEYS.OPENAI), 'sk-first-secret-value');

    manager.renameSecret(SECRET_KEYS.OPENAI, id1, 'Renamed');
    const state = manager.getSecretState();
    assert.equal(state[SECRET_KEYS.OPENAI]?.length, 2);
    assert.equal(state[SECRET_KEYS.OPENAI]?.find(s => s.id === id1)?.label, 'Renamed');
    assert.equal(state[SECRET_KEYS.OPENAI]?.find(s => s.id === id1)?.active, true);

    const allSecrets = manager.getAllSecrets();
    assert.equal(allSecrets[SECRET_KEYS.OPENAI]?.length, 2);

    manager.deleteSecret(SECRET_KEYS.OPENAI, id2);
    manager.deleteSecret(SECRET_KEYS.OPENAI, id1);
    const rawAfterDelete = fs.readFileSync(manager.filePath);
    assert.equal(isEncrypted(rawAfterDelete), true);
    assert.deepEqual(manager.getAllSecrets(), {});

    process.env.SILLYTAVERN_ENCRYPTSECRETS_ENABLED = 'false';
    assert.throws(
        () => new SecretManager(directories).getSecretState(),
        /encrypted|passphrase/i,
    );
});

test('SecretManager round-trip with explicit SILLYTAVERN_ENCRYPTSECRETS_PASSPHRASE', (t) => {
    const directories = createDirectories(t);
    withEncryptionEnv(t, { enabled: true, passphrase: 'explicit-config-passphrase' });

    assert.equal(getEncryptionPassphrase(directories.root), 'explicit-config-passphrase');

    const manager = new SecretManager(directories);
    manager.writeSecret(SECRET_KEYS.CLAUDE, 'sk-ant-explicit-key', 'Explicit');
    assert.equal(fs.existsSync(path.join(directories.root, '.secret_key')), false);

    const raw = fs.readFileSync(manager.filePath);
    assert.equal(isEncrypted(raw), true);
    assert.equal(raw.includes('sk-ant-explicit-key'), false);
    assert.equal(readSecret(directories, SECRET_KEYS.CLAUDE), 'sk-ant-explicit-key');

    // Explicit passphrase takes precedence even if .secret_key exists
    fs.writeFileSync(path.join(directories.root, '.secret_key'), 'ignored-key-file', { mode: 0o600 });
    assert.equal(getEncryptionPassphrase(directories.root), 'explicit-config-passphrase');

    process.env.SILLYTAVERN_ENCRYPTSECRETS_ENABLED = 'false';
    assert.equal(getEncryptionPassphrase(directories.root), null);
});

test('auto-migration and migrateFlatSecrets on encrypted and plaintext files', (t) => {
    const directories = createDirectories(t);
    withEncryptionEnv(t, { enabled: true, passphrase: 'migration-passphrase' });

    // 1. Newly ensured plaintext {} migrates to encrypted on first writeSecret
    const manager = new SecretManager(directories);
    manager._ensureSecretsFile();
    assert.equal(isEncrypted(fs.readFileSync(manager.filePath)), false);

    manager.writeSecret(SECRET_KEYS.OPENAI, 'sk-auto-migrate', 'Auto');
    const encryptedBytes = fs.readFileSync(manager.filePath);
    assert.equal(isEncrypted(encryptedBytes), true);
    assert.equal(readSecret(directories, SECRET_KEYS.OPENAI), 'sk-auto-migrate');

    // 2. migrateFlatSecrets on already-encrypted file leaves exact bytes unchanged, zero backups, zero warnings
    manager.migrateFlatSecrets();
    assert.equal(fs.readFileSync(manager.filePath).equals(encryptedBytes), true);
    assert.deepEqual(fs.readdirSync(directories.backups), []);

    const warnMock = t.mock.method(console, 'warn');
    migrateFlatSecrets([directories]);
    assert.equal(warnMock.mock.callCount(), 0);
    assert.equal(fs.readFileSync(manager.filePath).equals(encryptedBytes), true);

    // 3. migrateFlatSecrets on plaintext flat secrets.json writes backup and encrypts
    const flatDirectories = createDirectories(t);
    const flatManager = new SecretManager(flatDirectories);
    fs.writeFileSync(flatManager.filePath, JSON.stringify({
        [SECRET_KEYS.OPENAI]: 'sk-legacy-flat-secret',
    }));

    flatManager.migrateFlatSecrets();

    const backupFiles = fs.readdirSync(flatDirectories.backups);
    assert.equal(backupFiles.some(name => /^secrets_migration_.*\.json$/.test(name)), true);

    const migratedRaw = fs.readFileSync(flatManager.filePath);
    assert.equal(isEncrypted(migratedRaw), true);
    assert.equal(migratedRaw.includes('sk-legacy-flat-secret'), false);
    assert.equal(readSecret(flatDirectories, SECRET_KEYS.OPENAI), 'sk-legacy-flat-secret');
});

test('stripNeverExportedSecrets strips tokens, preserves clean buffers, and returns null when disabled', (t) => {
    const directories = createDirectories(t);
    const passphrase = 'backup-strip-passphrase';
    withEncryptionEnv(t, { enabled: true, passphrase });

    const withSpotifyJson = JSON.stringify({
        spotify_refresh_token: [{ id: '1', value: 'sp-refresh-secret', label: 'Spotify', active: true }],
        [SECRET_KEYS.OPENAI]: [{ id: '2', value: 'sk-keep-me', label: 'OpenAI', active: true }],
    }, null, 4);
    const rawWithSpotify = encrypt(withSpotifyJson, passphrase);

    const stripped = stripNeverExportedSecrets(rawWithSpotify, directories.root);
    assert.ok(Buffer.isBuffer(stripped));
    assert.equal(isEncrypted(stripped), true);

    const decryptedStripped = JSON.parse(decrypt(stripped, passphrase));
    assert.equal(Object.hasOwn(decryptedStripped, 'spotify_refresh_token'), false);
    assert.equal(decryptedStripped[SECRET_KEYS.OPENAI]?.[0]?.value, 'sk-keep-me');

    const unchanged = stripNeverExportedSecrets(stripped, directories.root);
    assert.equal(unchanged, stripped);

    process.env.SILLYTAVERN_ENCRYPTSECRETS_ENABLED = 'false';
    assert.equal(stripNeverExportedSecrets(rawWithSpotify, directories.root), null);
});
