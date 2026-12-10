import { uiText } from '../ui-text.js';

/**
 * Lossless compact form for saved and transferred Catelier drafts.
 * Imported cards repeat the same lorebook several times (the card, its comparison baseline and the editable copy).
 * Each repeated value is stored once; unpacking restores independent copies, so the working draft keeps its shape.
 */
const REF = '\u0000';
const MIN_SHARED_BYTES = 64;
const DEFAULT_UNPACK_LIMIT = 192 * 1024 * 1024;

export const isPackedCreatorDraft = value => Boolean(value && typeof value === 'object' && !Array.isArray(value) && value.$creatorPack === 1 && Array.isArray(value.table));

function setKey(target, key, value) {
    if (key === '__proto__') Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
    else target[key] = value;
}

const skipped = value => value === undefined || typeof value === 'function' || typeof value === 'symbol';

/**
 * Drafts under this many characters of JSON are saved and sent in the plain format every version reads, so going back
 * to an older version keeps them working. Browsers keep about 5 million characters per site for local copies, so a
 * plain draft above this would not fit there anyway, and it stays well under the 24 MB save limit and 8 MiB job limit.
 */
export const CREATOR_PACK_THRESHOLD = 4 * 1024 * 1024;

/**
 * A snapshot of the draft in the form to save or send: plain for ordinary drafts, packed only for very large ones
 * where packing saves at least a tenth. Drafts made large by portraits alone pack poorly, so they stay plain too.
 */
export function compactCreatorDraft(draft) {
    if (isPackedCreatorDraft(draft)) return draft;
    const text = JSON.stringify(draft);
    if (text === undefined || text.length <= CREATOR_PACK_THRESHOLD) return text === undefined ? draft : JSON.parse(text);
    const packed = packCreatorDraft(draft);
    return JSON.stringify(packed).length <= text.length * 0.9 ? packed : JSON.parse(text);
}

export function packCreatorDraft(value) {
    if (isPackedCreatorDraft(value)) return value;
    const strings = new Map();
    const structures = new Map();
    const instances = new Map();
    const nodes = [];
    const token = item => {
        if (typeof item === 'string' || (item && typeof item === 'object')) return `#${intern(item)}`;
        if (typeof item === 'number') return Number.isFinite(item) ? `n${item}` : 'z';
        if (typeof item === 'boolean') return item ? 't' : 'f';
        return 'z';
    };
    const intern = item => {
        if (typeof item === 'string') {
            let id = strings.get(item);
            if (id === undefined) {
                id = nodes.length;
                nodes.push({ value: item, size: item.length + 2, children: null });
                strings.set(item, id);
            }
            return id;
        }
        const known = instances.get(item);
        if (known !== undefined) return known;
        const children = [];
        let size = 2;
        let signature;
        if (Array.isArray(item)) {
            const parts = [];
            for (const child of item) {
                const part = skipped(child) ? 'z' : token(child);
                parts.push(part);
                if (part[0] === '#') {
                    const id = Number(part.slice(1));
                    children.push(id);
                    size += nodes[id].size + 1;
                } else size += part.length + 3;
            }
            signature = `a${parts.join(',')}`;
        } else {
            const parts = [];
            for (const [key, child] of Object.entries(item)) {
                if (skipped(child)) continue;
                const part = token(child);
                parts.push(`${intern(key)}:${part}`);
                size += key.length + 4;
                if (part[0] === '#') {
                    const id = Number(part.slice(1));
                    children.push(id);
                    size += nodes[id].size;
                } else size += part.length + 3;
            }
            signature = `o${parts.join(',')}`;
        }
        let id = structures.get(signature);
        if (id === undefined) {
            id = nodes.length;
            nodes.push({ value: item, size, children });
            structures.set(signature, id);
        }
        instances.set(item, id);
        return id;
    };
    const root = value === null || typeof value !== 'object' ? null : intern(value);
    if (root === null) return { $creatorPack: 1, table: [], root: typeof value === 'string' && value.startsWith(REF) ? REF + value : value };
    const counts = new Uint32Array(nodes.length);
    const stack = [root];
    while (stack.length) {
        const id = stack.pop();
        if (counts[id]++ === 0 && nodes[id].children) for (const child of nodes[id].children) stack.push(child);
    }
    // Object keys were interned too; they never count as repeated values.
    const shared = id => counts[id] > 1 && nodes[id].size >= MIN_SHARED_BYTES;
    const table = [];
    const positions = new Map();
    const reference = id => {
        let index = positions.get(id);
        if (index === undefined) {
            index = table.length;
            positions.set(id, index);
            table.push(null);
            table[index] = fresh(nodes[id].value);
        }
        return REF + index;
    };
    const encode = item => {
        if (typeof item === 'string') {
            const id = strings.get(item);
            if (shared(id)) return reference(id);
            return item.startsWith(REF) ? REF + item : item;
        }
        if (item === null || typeof item !== 'object') return typeof item === 'number' && !Number.isFinite(item) ? null : item;
        const id = instances.get(item);
        return shared(id) ? reference(id) : fresh(item);
    };
    const fresh = item => {
        if (typeof item === 'string') return item.startsWith(REF) ? REF + item : item;
        if (Array.isArray(item)) return item.map(child => skipped(child) ? null : encode(child));
        const result = {};
        for (const [key, child] of Object.entries(item)) if (!skipped(child)) setKey(result, key, encode(child));
        return result;
    };
    const encodedRoot = shared(root) ? reference(root) : fresh(value);
    return { $creatorPack: 1, table, root: encodedRoot };
}

export function unpackCreatorDraft(value, { limit = DEFAULT_UNPACK_LIMIT } = {}) {
    if (!isPackedCreatorDraft(value)) return value;
    const { table } = value;
    const active = new Set();
    let budget = limit;
    const spend = bytes => {
        budget -= bytes;
        if (budget < 0) throw new Error(uiText('This Catelier draft is too large to open.'));
    };
    const decode = item => {
        if (typeof item === 'string') {
            if (item[0] !== REF) {
                spend(item.length + 2);
                return item;
            }
            if (item[1] === REF) {
                spend(item.length + 1);
                return item.slice(1);
            }
            const index = Number(item.slice(1));
            if (!Number.isInteger(index) || index < 0 || index >= table.length || active.has(index)) throw new Error(uiText('This Catelier draft is damaged.'));
            active.add(index);
            try { return decode(table[index]); } finally { active.delete(index); }
        }
        if (Array.isArray(item)) {
            spend(2 + item.length);
            return item.map(decode);
        }
        if (item && typeof item === 'object') {
            const result = {};
            for (const [key, child] of Object.entries(item)) {
                spend(key.length + 4);
                setKey(result, key, decode(child));
            }
            return result;
        }
        spend(8);
        return item;
    };
    return decode(value.root);
}

/** Read one nested value, such as the draft name, without unpacking the whole draft. */
export function readPackedCreatorValue(value, path) {
    if (!isPackedCreatorDraft(value)) return path.reduce((item, key) => item && typeof item === 'object' && Object.hasOwn(item, key) ? item[key] : undefined, value);
    const { table } = value;
    const resolve = item => {
        for (let depth = 0; typeof item === 'string' && item[0] === REF && item[1] !== REF; depth++) {
            const index = Number(item.slice(1));
            if (depth > table.length || !Number.isInteger(index) || index < 0 || index >= table.length) return undefined;
            item = table[index];
        }
        return item;
    };
    let item = resolve(value.root);
    for (const key of path) {
        if (!item || typeof item !== 'object' || !Object.hasOwn(item, key)) return undefined;
        item = resolve(item[key]);
    }
    return unpackCreatorDraft({ $creatorPack: 1, table, root: item });
}
