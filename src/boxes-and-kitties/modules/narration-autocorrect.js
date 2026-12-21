// Bounded deterministic local format repair and error deduplication for narration replies.
// Pure and dependency-free: NEVER invents prose, NEVER suppresses hard checks, and NEVER
// alters roll outcomes, consequences, persona agency, permissions, death or saved state.

const FENCE_BLOCK = /^\s*```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```\s*$/;
const TAG_TYPO_MAP = Object.freeze({
    narrator: 'narrate',
    narration: 'narrate',
    story: 'narrate',
    dialogue: 'say',
    speak: 'say',
    speech: 'say',
    gm: 'aside',
});
const KNOWN_TAGS = new Set(['narrate', 'say', 'aside', 'epitaph', 'choice', 'prop']);
const TAGGED_LINE = /^(?:[-*•]\s+|\d+[.)]\s+|\*{1,2}|`)?@([a-zA-Z]+)(\s+[^:(\n]+?)?(\s*\([^)\n]*\))?\s*:(?:\*{1,2}|`)?(\s*)(.*)$/;
const KNOWN_TAG_START = /^\s*@(?:narrate|say|aside|epitaph)\b/i;

/** Removes duplicate error codes while preserving first-seen order. */
export function dedupeErrors(errors) {
    const out = [];
    const seen = new Set();
    for (const raw of Array.isArray(errors) ? errors : []) {
        const clean = String(raw ?? '').trim();
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        out.push(clean);
    }
    return out;
}

/**
 * Repairs unambiguous wrapper/formatting mistakes in tagged narration replies before any
 * LLM retry is considered. Returns `{ text, changed, fixes }`. The caller must re-parse
 * and fully revalidate the corrected text against every code and rule check.
 */
export function autoCorrectNarrationText(raw) {
    const original = String(raw ?? '');
    if (!original.trim()) return { text: original, changed: false, fixes: [] };
    let text = original;
    const fixes = [];

    const fenced = text.match(FENCE_BLOCK);
    if (fenced) {
        text = fenced[1];
        fixes.push('unwrap_code_fence');
    }

    const rawLines = text.split(/\r?\n/);
    const fixedLines = [];
    let tagCount = 0;

    for (const line of rawLines) {
        const m = line.match(TAGGED_LINE);
        if (m) {
            const rawTag = m[1].toLowerCase();
            const mapped = TAG_TYPO_MAP[rawTag] || rawTag;
            if (KNOWN_TAGS.has(mapped)) {
                tagCount += 1;
                const speaker = m[2] ? m[2].replace(/\s+/g, ' ') : '';
                const expr = m[3] ? m[3].replace(/\s+/g, ' ') : '';
                const body = m[5] ?? '';
                const rebuilt = `@${mapped}${speaker}${expr}:${body ? ` ${body.trimStart()}` : ''}`;
                if (rebuilt !== line) {
                    fixes.push(mapped !== rawTag ? `fix_tag_${rawTag}_to_${mapped}` : 'clean_tag_prefix');
                }
                fixedLines.push(rebuilt);
                continue;
            }
        }
        fixedLines.push(line);
    }

    if (tagCount > 0) {
        // Drop purely conversational preamble before the first known @tag line.
        const firstTagIdx = fixedLines.findIndex(line => KNOWN_TAG_START.test(line));
        if (firstTagIdx > 0) {
            const prefix = fixedLines.slice(0, firstTagIdx).join('\n').trim();
            if (prefix && !KNOWN_TAG_START.test(prefix) && prefix.length <= 240) {
                fixedLines.splice(0, firstTagIdx);
                fixes.push('strip_preamble');
            }
        }
    }

    const finalText = fixedLines.join('\n').trim();
    const changed = finalText !== original.trim() && fixes.length > 0;
    return { text: changed ? finalText : original, changed, fixes: [...new Set(fixes)] };
}
