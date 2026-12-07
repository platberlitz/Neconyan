import { SENSITIVE_FIELDS } from './extensions/third-party/Neconyan-Prompting-Lab/src/presets.js';

export function matchesRewriteKey(key, digest) {
    return typeof key === 'string' && key.startsWith(digest + '-') &&
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(key.slice(digest.length + 1));
}

/** Compare the chosen profile and its prompt controls without persisting credentials or URLs. */
export async function rewriteControlEvidence(profile, sampler, instruct) {
    const endpoint = value => {
        if (!value) return '';
        try {
            const url = new URL(value);
            for (const key of [...url.searchParams.keys()]) {
                if (/^(?:key|api[-_]?key|auth(?:orization)?|(?:access[-_]?|refresh[-_]?|id[-_]?)?token|password|credential|secret|signature|x-amz-(?:credential|security-token|signature))$/iu.test(key)) url.searchParams.delete(key);
            }
            return url.origin + url.pathname + url.search;
        } catch { return String(value); } // Some providers store a region or an endpoint identifier.
    };
    const route = Object.fromEntries(['id', 'api', 'mode', 'model', 'preset', 'instruct', 'instruct-state', 'context', 'exclude',
        'proxy', 'reasoning-effort', 'request-reasoning', 'verbosity', 'service-tier', 'stop-strings', 'tokenizer']
        .map(key => [key, profile[key]]));
    route.destination = endpoint(profile['api-url'] ?? profile['custom-url']);
    const control = value => value ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'name'
        && !SENSITIVE_FIELDS.includes(key) && !/credential|password|api[_-]?key|secret|header/iu.test(key))) : null;
    return rewriteDigest([route, control(sampler), control(instruct)]);
}

export async function rewriteDigest(value) {
    const json = JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
        ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
    if (!globalThis.crypto?.subtle) return (await import('../lib.js')).sha256(json);
    const hash = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(json));
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}
