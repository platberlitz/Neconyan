import crypto from 'node:crypto';

function normalise(value) {
    if (value === null || typeof value !== 'object') {
        if (typeof value === 'number' && !Number.isFinite(value)) {
            throw new TypeError('Canonical JSON cannot hold a non-finite number');
        }
        return value;
    }
    if (Array.isArray(value)) {
        return value.map(item => (item === undefined ? null : normalise(item)));
    }
    const out = {};
    for (const key of Object.keys(value).sort()) {
        if (value[key] === undefined) continue;
        out[key] = normalise(value[key]);
    }
    return out;
}

/**
 * JSON with sorted keys and no whitespace, so the same data always gives the
 * same bytes and the same hash.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
    return JSON.stringify(normalise(value));
}

/**
 * @param {string|Buffer} input
 * @returns {string}
 */
export function sha256Hex(input) {
    return crypto.createHash('sha256').update(input).digest('hex');
}

/**
 * @param {string|Buffer} key
 * @param {string|Buffer} input
 * @returns {string}
 */
export function hmacHex(key, input) {
    return crypto.createHmac('sha256', key).update(input).digest('hex');
}

export function deepFreeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const key of Object.keys(value)) deepFreeze(value[key]);
    }
    return value;
}

function copyPlain(value) {
    if (value === null || typeof value !== 'object') {
        return typeof value === 'number' && !Number.isFinite(value) ? null : value;
    }
    if (typeof value.toJSON === 'function') {
        return JSON.parse(JSON.stringify(value));
    }
    if (Array.isArray(value)) {
        const out = new Array(value.length);
        for (let i = 0; i < value.length; i += 1) {
            const item = value[i];
            out[i] = item === undefined || typeof item === 'function' ? null : copyPlain(item);
        }
        return out;
    }
    const out = {};
    for (const key of Object.keys(value)) {
        const item = value[key];
        if (item !== undefined && typeof item !== 'function') {
            out[key] = copyPlain(item);
        }
    }
    return out;
}

// Same result as a JSON round trip for plain data, without the string detour.
export function clone(value) {
    return value === undefined ? undefined : copyPlain(value);
}
