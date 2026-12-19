import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Spoken lines cached per account under <DATA_ROOT>/_cache/boxes-and-kitties/voice/<account hash>/.
// Outside the account folder, so backups never carry it; account reset clears it.
export const VOICE_CACHE_LIMIT = 150 * 1024 * 1024;
const limits = { bytes: VOICE_CACHE_LIMIT };

const sha = value => crypto.createHash('sha256').update(String(value)).digest('hex');

export function voiceCacheDir(accountRoot, dataRoot = globalThis.DATA_ROOT) {
    if (typeof accountRoot !== 'string' || !accountRoot) return null;
    const account = path.resolve(accountRoot);
    const base = typeof dataRoot === 'string' && dataRoot ? path.resolve(dataRoot) : path.dirname(account);
    return path.join(base, '_cache', 'boxes-and-kitties', 'voice', sha(account));
}

export function voiceCacheKey(parts) {
    return sha(parts.map(part => String(part ?? '')).join('|'));
}

const fileFor = (dir, key) => path.join(dir, `${key}.mp3`);

export function readVoiceCache(dir, key) {
    if (!dir || !/^[a-f0-9]{64}$/.test(key)) return null;
    const file = fileFor(dir, key);
    try {
        const bytes = fs.readFileSync(file);
        const now = new Date();
        fs.utimesSync(file, now, now);
        return bytes;
    } catch {
        return null;
    }
}

export function writeVoiceCache(dir, key, bytes) {
    if (!dir || !/^[a-f0-9]{64}$/.test(key) || !Buffer.isBuffer(bytes) || bytes.length > limits.bytes) return;
    try {
        fs.mkdirSync(dir, { recursive: true });
        const temp = `${fileFor(dir, key)}.${process.pid}.tmp`;
        fs.writeFileSync(temp, bytes);
        fs.renameSync(temp, fileFor(dir, key));
        pruneVoiceCache(dir);
    } catch {
        // A cache that cannot be written only costs a second request.
    }
}

/** Oldest-used lines go first once the folder passes the cap. */
export function pruneVoiceCache(dir, cap = limits.bytes) {
    let entries;
    try {
        entries = fs.readdirSync(dir).filter(name => name.endsWith('.mp3')).map(name => {
            const stat = fs.statSync(path.join(dir, name));
            return { name, size: stat.size, used: stat.mtimeMs };
        });
    } catch {
        return 0;
    }
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    entries.sort((a, b) => a.used - b.used);
    for (const entry of entries) {
        if (total <= cap) break;
        fs.rmSync(path.join(dir, entry.name), { force: true });
        total -= entry.size;
    }
    return total;
}

export function voiceCacheSize(dir) {
    try {
        return fs.readdirSync(dir).reduce((sum, name) => sum + fs.statSync(path.join(dir, name)).size, 0);
    } catch {
        return 0;
    }
}

export function clearVoiceCache(accountRoot, dataRoot = globalThis.DATA_ROOT) {
    const dir = voiceCacheDir(accountRoot, dataRoot);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    return dir;
}

/** Test-only: shrink the cap. */
export function setVoiceCacheLimit(bytes) {
    limits.bytes = Number(bytes) > 0 ? Number(bytes) : VOICE_CACHE_LIMIT;
}
