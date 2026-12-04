import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fixture } from './roleplay-transactions-fixture.js';

const { inspectRoleplayFile, readRoleplayFile } = await import('../src/roleplay-store.js');
const { readAccountSettingsFile } = await import('../src/account-settings-file.js');
const { ROLEPLAY_SETTINGS_MAX_BYTES, isSettingsFileTooLarge } = await import('../src/settings-read-limit.js');

const srcRoot = fileURLToPath(new URL('../src/', import.meta.url));
const refusalOf = operation => { try { operation(); } catch (error) { return error; } return null; };

test('the one settings read limit is 64 MiB and a missing settings file reads as null', t => {
    const f = fixture(t);
    assert.equal(ROLEPLAY_SETTINGS_MAX_BYTES, 64 * 1024 * 1024);
    assert.equal(readAccountSettingsFile(f.scope.directories), null);
});

test('settings above the old 8 MiB limit are read, and an oversized file is named rather than called damaged', t => {
    const f = fixture(t);
    const filename = path.join(f.scope.directories.root, 'settings.json');
    const settings = { extension_settings: { expressions: { custom: ['joy-soft'] } }, padding: 'x'.repeat(9 * 1024 * 1024) };
    fs.writeFileSync(filename, JSON.stringify(settings));
    const read = readAccountSettingsFile(f.scope.directories);
    assert.equal(JSON.parse(read.bytes.toString('utf8')).extension_settings.expressions.custom[0], 'joy-soft');
    // The generic protected reader keeps its contract for callers that pass their own smaller limit.
    assert.throws(() => readRoleplayFile(filename, 8 * 1024 * 1024), { code: 'ROLEPLAY_STORE_DAMAGED' });

    // A sparse file keeps the test quick: the size check refuses before any bytes are read.
    fs.truncateSync(filename, ROLEPLAY_SETTINGS_MAX_BYTES + 1);
    const oversized = refusalOf(() => readAccountSettingsFile(f.scope.directories));
    assert.equal(oversized.code, 'ROLEPLAY_SETTINGS_TOO_LARGE');
    assert.equal(oversized.status, 413);
    assert.match(oversized.message, /settings file is larger than Neconyan can read \(more than 64 MiB\)\. Nothing was changed\./);
    assert.doesNotMatch(oversized.message, /saved reply records|needs recovery/);

    const generic = refusalOf(() => inspectRoleplayFile(filename, ROLEPLAY_SETTINGS_MAX_BYTES));
    assert.equal(generic.code, 'ROLEPLAY_STORE_DAMAGED');
    assert.deepEqual(generic.protectedRead, { stage: 'protected-read', reason: 'file-too-large', changedFields: [] });
    assert.equal(isSettingsFileTooLarge(generic), true);
    // The refusal still carries no path, account id, size or content.
    const serialised = JSON.stringify(generic.protectedRead) + generic.message;
    for (const private_ of [f.root, 'settings.json', String(ROLEPLAY_SETTINGS_MAX_BYTES + 1)]) assert.equal(serialised.includes(private_), false);
});

test('a symbolic link or a hard link keeps the damaged-records error, apart from an oversized file', t => {
    const f = fixture(t);
    const filename = path.join(f.scope.directories.root, 'settings.json');
    fs.writeFileSync(filename, JSON.stringify({ value: 'x'.repeat(4096) }));
    assert.equal(isSettingsFileTooLarge(null), false);
    assert.equal(isSettingsFileTooLarge(new Error('unrelated')), false);
    assert.ok(readAccountSettingsFile(f.scope.directories), 'a settings file within the limit reads normally');

    const reasons = [];
    const target = `${filename}.target`;
    fs.renameSync(filename, target);
    fs.symlinkSync(target, filename);
    const symbolic = refusalOf(() => readAccountSettingsFile(f.scope.directories));
    assert.equal(symbolic.code, 'ROLEPLAY_STORE_DAMAGED');
    reasons.push(symbolic.protectedRead.reason);
    assert.equal(isSettingsFileTooLarge(symbolic), false);
    fs.unlinkSync(filename);
    fs.renameSync(target, filename);
    fs.linkSync(filename, `${filename}.hard`);
    const linked = refusalOf(() => readAccountSettingsFile(f.scope.directories));
    assert.equal(linked.code, 'ROLEPLAY_STORE_DAMAGED');
    reasons.push(linked.protectedRead.reason);
    assert.equal(isSettingsFileTooLarge(linked), false);
    fs.unlinkSync(`${filename}.hard`);
    assert.deepEqual(reasons, ['unsafe-file', 'unsafe-file']);
});

function sourceFiles(directory) {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(directory, entry.name);
        return entry.isDirectory() ? sourceFiles(full) : entry.name.endsWith('.js') ? [full] : [];
    });
}

/** A line and the lines up to the end of its statement. */
function statement(lines, index) {
    const taken = [lines[index]];
    for (let next = index + 1; next < Math.min(lines.length, index + 6) && !/;\s*$/.test(taken.at(-1)); next++) taken.push(lines[next]);
    return taken.join('\n');
}

test('no server settings.json reader keeps a smaller limit than the shared one', () => {
    const offenders = [];
    for (const file of sourceFiles(srcRoot)) {
        const lines = fs.readFileSync(file, 'utf8').split('\n');
        lines.forEach((line, index) => {
            const text = statement(lines, index);
            // A protected or direct read that names the account settings file.
            if (!/settings\.json|settingsPath\(/.test(text)) return;
            if (!/read(?:RoleplayFile|AuthoringFileLocked|FileSync|JsonShared)\(|inspectRoleplayFile\(/.test(text)) return;
            if (/\d+ \* 1024 \* 1024/.test(text)) offenders.push(`${path.relative(srcRoot, file)}:${index + 1}`);
        });
    }
    assert.deepEqual(offenders, [], 'settings.json reads go through readAccountSettingsFile, readRoleplaySettingsJson or ROLEPLAY_SETTINGS_MAX_BYTES');
});
