const tails = new Map();

/**
 * Runs work for one key at a time inside this process. Callers queue in order;
 * a failed holder never blocks the next one.
 */
export async function withLock(key, work) {
    if (typeof key !== 'string' || !key) {
        throw new TypeError('A lock key is required.');
    }
    const previous = tails.get(key) ?? Promise.resolve();
    let release;
    const current = new Promise(resolve => {
        release = resolve;
    });
    const tail = previous.then(() => current);
    tails.set(key, tail);
    await previous;
    try {
        return await work();
    } finally {
        release();
        if (tails.get(key) === tail) {
            tails.delete(key);
        }
    }
}

export function isLocked(key) {
    return tails.has(key);
}

export function campaignLockKey(accountRoot, campaignId) {
    return `bk:${accountRoot}:${campaignId}`;
}

export function accountLockKey(accountRoot) {
    return `bk:${accountRoot}`;
}
