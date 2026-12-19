import fs from 'node:fs';

import { StoreError } from '../store/paths.js';

// Workshop exports hand back the saved files byte for byte, under names a
// person can read, so nothing here decodes or re-encodes a picture.
export const EXPORT_LIMIT = 5000;

export function safeName(value, fallback = 'Untitled') {
    const name = String(value ?? '')
        .normalize('NFC')
        .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[\s.]+|[\s.]+$/g, '')
        .slice(0, 60)
        .trim();
    return name || fallback;
}

export function faceTitle(face) {
    return String(face).split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

// Collects files under readable folder names, giving clashing names ' (2)',
// ' (3)' and so on, and skipping files that are no longer on disk.
export function exportCollector() {
    const used = new Map();
    const entries = [];
    const unique = (folder, name, ext = '') => {
        const taken = used.get(folder) ?? new Set();
        used.set(folder, taken);
        let candidate = name;
        for (let n = 2; taken.has(`${candidate}${ext}`.toLowerCase()); n++) candidate = `${name} (${n})`;
        taken.add(`${candidate}${ext}`.toLowerCase());
        return `${candidate}${ext}`;
    };
    return {
        entries,
        folder(parent, name) {
            return [parent, unique(parent, safeName(name))].filter(Boolean).join('/');
        },
        add(folder, name, file) {
            let stat;
            try {
                stat = fs.statSync(file);
            } catch {
                return;
            }
            if (!stat.isFile()) return;
            if (entries.length >= EXPORT_LIMIT) {
                throw new StoreError(413, 'export_too_large', `That is more than ${EXPORT_LIMIT} pictures. Export a smaller group.`);
            }
            entries.push({ name: [folder, unique(folder, safeName(name), '.webp')].filter(Boolean).join('/'), file, bytes: stat.size });
        },
    };
}
