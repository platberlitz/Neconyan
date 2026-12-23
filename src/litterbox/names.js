import fs from 'node:fs';

function shorten(value, bytes) {
    let result = '';
    for (const character of value) {
        if (Buffer.byteLength(result + character) > bytes) break;
        result += character;
    }
    return result;
}

/**
 * The old name when it is free, otherwise 'Name (restored)', then 'Name (restored 2)'.
 * `accept` can refuse a name for a reason the folder does not show.
 */
export function freeRestoreName(folder, name, extension = '.json', accept = () => true) {
    let entries = [];
    try { entries = fs.readdirSync(folder); } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
    }
    const taken = new Set(entries.map(entry => entry.toLowerCase()));
    const free = candidate => !taken.has((candidate + extension).toLowerCase()) && accept(candidate);
    if (free(name)) return name;
    const base = name.replace(/ \(restored(?: \d+)?\)$/, '');
    // Leaves room for the extension and a temporary file's suffix.
    const bytes = 255 - Buffer.byteLength(extension) - 16;
    for (let n = 1; ; n++) {
        const suffix = n === 1 ? ' (restored)' : ` (restored ${n})`;
        const candidate = shorten(base, bytes - Buffer.byteLength(suffix)) + suffix;
        if (free(candidate)) return candidate;
    }
}
