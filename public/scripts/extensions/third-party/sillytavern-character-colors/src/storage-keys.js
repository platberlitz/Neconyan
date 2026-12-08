function hashStorageKeyComponent(value) {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index++) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
}

export function sanitizeStorageKeyComponent(value, fallback = 'default') {
    const safeFallback = String(fallback || 'default').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[_\.]+|[_\.]+$/g, '') || 'default';
    const raw = String(value ?? '').trim();
    if (!raw) return safeFallback;
    let sanitized = raw.normalize('NFKC').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[_\.]+|[_\.]+$/g, '');
    if (!sanitized) sanitized = safeFallback;
    if (sanitized === raw && sanitized.length <= 96) return sanitized;
    return `${sanitized.slice(0, 80)}_${hashStorageKeyComponent(raw)}`;
}

/**
 * Every key a card's per-card colour table can live under: the current sanitised key, then
 * the unsanitised keys older versions wrote.
 * @param {object|null|undefined} character
 * @returns {string[]}
 */
export function getCardColorStorageKeys(character) {
    const identity = character?.characterId ?? character?.avatar ?? null;
    if (identity === null || identity === undefined || String(identity).trim() === '') return [];
    const keys = [
        `dc_char_${sanitizeStorageKeyComponent(identity)}`,
        `dc_char_${identity}`,
        character?.avatar ? `dc_char_${character.avatar}` : null,
    ];
    return [...new Set(keys.filter(Boolean))];
}
