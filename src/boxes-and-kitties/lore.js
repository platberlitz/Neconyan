// Lore for Boxes & Kitties. For now this builds the lore power digest that the
// power compile job reads at setup (section 14.10.2). Lorebooks are attached to a
// campaign in M5.1; until then a draft simply has no entries and the digest is empty.
import { mapDomain } from './rules/powers.js';

export const POWER_DIGEST_TOKENS = 300;

const SCAN_SETTINGS = Object.freeze({
    // One joined scan string read at depth 1, so no piece is dropped (P0-20 condition 1).
    world_info_depth: 1,
    world_info_budget: 100,
    world_info_recursive: true,
    world_info_case_sensitive: false,
    world_info_match_whole_words: true,
    world_info_include_names: false,
    world_info_character_strategy: 1,
    world_info_budget_cap: 0,
    world_info_min_activations: 0,
    world_info_min_activations_depth_max: 0,
    world_info_use_group_scoring: false,
    world_info_max_recursion_steps: 0,
});

let defaultCounter = null;

// The token counter reads the server config, which the server process has set
// before any job runs (P0-20 condition 3). Tests set it themselves.
async function counter() {
    if (!defaultCounter) {
        const { getCounter } = await import('../mewmory/tokens.js');
        defaultCounter = await getCounter('o200k_base');
    }
    return defaultCounter.count;
}

function cleanPiece(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function entryKeys(entry) {
    return [...(Array.isArray(entry.key) ? entry.key : []), ...(Array.isArray(entry.keysecondary) ? entry.keysecondary : [])]
        .map(key => String(key ?? '').trim())
        .filter(Boolean);
}

// Lore can name a domain with one word in its keys ('shadow', 'clockwork'); it maps to
// the nearest genre domain and only ever narrows or grounds, never adds budget.
export function loreDomains(kept) {
    const found = new Set();
    for (const entry of kept) {
        for (const key of entry.keys) {
            if (/\s/.test(key)) continue;
            const domain = mapDomain(key);
            if (domain) found.add(domain);
        }
    }
    return [...found];
}

// Plain keyword matching, used only if the scanner itself fails.
function keywordDigest(entries, scanText, limit, countTokens) {
    const text = scanText.toLowerCase();
    const kept = [];
    let used = 0;
    const ordered = [...entries.filter(entry => entry.constant), ...entries.filter(entry => !entry.constant)];
    for (const entry of ordered) {
        if (entry.disable) continue;
        const keys = entryKeys(entry);
        if (!entry.constant && !keys.some(key => text.includes(key.toLowerCase()))) continue;
        const cost = countTokens(String(entry.content ?? ''));
        if (used + cost > limit) continue;
        used += cost;
        kept.push(entry);
    }
    return kept;
}

/**
 * Build the lore power digest.
 * entries: lorebook entries, each with `world` (the book name), `uid`, `key`, `content`.
 * pieces: the scan text parts (typed power text, Persona card, genre domain words).
 * Returns { text, kept: [{ book, uid, title, keys }], domains, tokens, source }.
 */
export async function powerDigest({ entries = [], pieces = [], personaDescription = '', countTokens = null, limit = POWER_DIGEST_TOKENS } = {}) {
    const usable = (Array.isArray(entries) ? entries : []).filter(entry => entry && typeof entry === 'object' && entry.world && entry.content);
    const scanText = pieces.map(cleanPiece).filter(Boolean).join('\n');
    if (!usable.length || !scanText) return { text: '', kept: [], domains: [], tokens: 0, source: 'none' };
    const count = countTokens ?? await counter();
    let activated;
    let source = 'scan';
    try {
        const [{ prepareWorldInfoEntries }, { scanWorldInfo }] = await Promise.all([
            import('../../public/scripts/world-info-scan-core.js'),
            import('../generation/world-info-scan.js'),
        ]);
        const prepared = prepareWorldInfoEntries({ globalLore: usable }, 1);
        // Constant entries first, so the cap trims keyword entries before the setting itself (P0-20 condition 2).
        const ordered = [...prepared.filter(entry => entry.constant), ...prepared.filter(entry => !entry.constant)];
        const result = await scanWorldInfo({
            entries: ordered,
            chat: [scanText],
            chatLength: 1,
            settings: SCAN_SETTINGS,
            global: { trigger: 'normal', characterFile: 'bk-gm', characterTags: [], inject: [], personaDescription: cleanPiece(personaDescription) },
            maxContext: limit,
            countTokens: count,
            random: () => 0.5,
        });
        activated = result.activated;
    } catch {
        source = 'keywords';
        activated = keywordDigest(usable, scanText, limit, count);
    }
    const byId = new Map(usable.map(entry => [`${entry.world}\u0000${entry.uid}`, entry]));
    const kept = [];
    const parts = [];
    let tokens = 0;
    for (const item of activated) {
        const entry = byId.get(`${item.world}\u0000${item.uid}`);
        if (!entry) continue;
        const content = cleanPiece(entry.content);
        const cost = count(content);
        if (tokens + cost > limit) continue;
        tokens += cost;
        parts.push(content);
        kept.push({ book: String(entry.world), uid: entry.uid, title: cleanPiece(entry.comment).slice(0, 80), keys: entryKeys(entry) });
    }
    return { text: parts.join('\n'), kept, domains: loreDomains(kept), tokens, source };
}
