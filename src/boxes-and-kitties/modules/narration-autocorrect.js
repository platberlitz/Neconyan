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
const META_PREAMBLE = /^(?:sure|certainly|of course|okay|alright|got it|here(?:'s| is)(?:\s+(?:the|your|a))?(?:\s+(?:scene|turn|narration|reply|draft|rewrite|revised\s+reply|story))?)[^.\n]{0,60}:\s*$/i;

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
                // Preserve leading emphasis (*word*, **word**) inside the prose body untouched.
                const rebuilt = `@${mapped}${speaker}${expr}:${body ? ` ${body}` : ''}`;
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
        // Drop ONLY unambiguous conversational meta-openers before the first known @tag line.
        const firstTagIdx = fixedLines.findIndex(line => KNOWN_TAG_START.test(line));
        if (firstTagIdx > 0) {
            const leading = fixedLines.slice(0, firstTagIdx).map(line => line.trim()).filter(Boolean);
            if (leading.length > 0 && leading.every(line => META_PREAMBLE.test(line))) {
                fixedLines.splice(0, firstTagIdx);
                fixes.push('strip_meta_preamble');
            }
        }
    }

    const finalText = fixedLines.join('\n').trim();
    const changed = finalText !== original.trim() && fixes.length > 0;
    return { text: changed ? finalText : original, changed, fixes: [...new Set(fixes)] };
}
