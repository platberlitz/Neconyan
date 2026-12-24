/** Fuzzy matching and relevance ranking for lorebook lists and pickers. */
import { createSearchMatcher, foldSearchText, normaliseSearchText } from './fuzzy-search.js';

const SECONDARY_WEIGHT = 0.5;
const COMBINED_WEIGHT = 0.4;
const MAX_SUBSEQUENCE_NEEDLE = 32;
const MAX_SUBSEQUENCE_HAYSTACK = 160;

/**
 * Matches a needle across consecutive words starting at `words[startWord][0]`.
 * Every entered word must start at its first character and no whole word may be skipped.
 * @param {string} needle
 * @param {string[]} words
 * @param {number} startWord
 * @returns {number} Score in [0, 16]
 */
function matchAcrossWords(needle, words, startWord) {
    const memo = new Map();

    /**
     * Returns the smallest additional non-space span needed to finish needle[ni..],
     * or Infinity if no valid alignment exists.
     * @param {number} ni
     * @param {number} wordIndex
     * @param {number} charIndex
     * @returns {number}
     */
    function minSpan(ni, wordIndex, charIndex) {
        if (ni === needle.length) return 0;
        const key = `${ni}:${wordIndex}:${charIndex}`;
        if (memo.has(key)) return memo.get(key);

        let best = Infinity;
        const ch = needle[ni];
        const currentWord = words[wordIndex];

        // Stay inside the current word.
        const nextInWord = currentWord.indexOf(ch, charIndex + 1);
        if (nextInWord !== -1) {
            const tail = minSpan(ni + 1, wordIndex, nextInWord);
            if (tail !== Infinity) {
                best = Math.min(best, (nextInWord - charIndex) + tail);
            }
        }

        // Step to the first character of the immediately following word.
        const nextWordIndex = wordIndex + 1;
        if (nextWordIndex < words.length && words[nextWordIndex][0] === ch) {
            const remainingInCurrent = currentWord.length - 1 - charIndex;
            const tail = minSpan(ni + 1, nextWordIndex, 0);
            if (tail !== Infinity) {
                best = Math.min(best, remainingInCurrent + 1 + tail);
            }
        }

        memo.set(key, best);
        return best;
    }

    const extraSpan = minSpan(1, startWord, 0);
    if (extraSpan === Infinity) return 0;

    const nonSpaceSpan = 1 + extraSpan;
    if (nonSpaceSpan > needle.length * 3) return 0;

    const ratio = needle.length / nonSpaceSpan;
    return Math.min(16, 10 + Math.round(ratio * 6));
}

/**
 * Computes a compact, boundary-aware ordered character subsequence score in [0, 17].
 * Requires the first character to start a word and rejects loose, noisy matches.
 * @param {string} needle Normalised query term without spaces.
 * @param {string} haystack Normalised candidate text (single-space separated words).
 * @returns {number}
 */
function scoreSubsequence(needle, haystack) {
    if (needle.length < 3 || needle.length > MAX_SUBSEQUENCE_NEEDLE) return 0;
    if (!haystack || haystack.length > MAX_SUBSEQUENCE_HAYSTACK) return 0;

    const words = haystack.split(' ').filter(Boolean);
    if (!words.length) return 0;

    // 1. Pure acronym match: every character of needle matches a word start in order.
    let acronymWordIndex = 0;
    let firstWord = -1;
    let lastWord = -1;
    let matchedAcronym = true;
    for (let i = 0; i < needle.length; i++) {
        let found = -1;
        for (let w = acronymWordIndex; w < words.length; w++) {
            if (words[w][0] === needle[i]) {
                found = w;
                break;
            }
        }
        if (found === -1) {
            matchedAcronym = false;
            break;
        }
        if (firstWord === -1) firstWord = found;
        lastWord = found;
        acronymWordIndex = found + 1;
    }
    if (matchedAcronym && (lastWord - firstWord) <= needle.length) {
        return lastWord - firstWord === needle.length - 1 ? 17 : 15;
    }

    // 2. Single-word compact subsequence (e.g. "drgn" -> "dragon", "fntsy" -> "fantasy").
    let bestSingleWord = 0;
    for (const word of words) {
        if (word[0] !== needle[0] || word.length < needle.length) continue;
        let wi = 1;
        let consecutive = 0;
        let matched = true;
        for (let ni = 1; ni < needle.length; ni++) {
            const next = word.indexOf(needle[ni], wi);
            if (next === -1) {
                matched = false;
                break;
            }
            if (next === wi) consecutive++;
            wi = next + 1;
        }
        if (!matched) continue;
        const density = needle.length / word.length;
        if (density < 0.45) continue;
        const score = 11 + Math.round(density * 4) + Math.min(2, consecutive);
        if (score > bestSingleWord) bestSingleWord = score;
    }
    if (bestSingleWord) return Math.min(17, bestSingleWord);

    // 3. Multi-word compact subsequence (e.g. "mgk" -> "magic kingdom").
    let bestMulti = 0;
    for (let startWord = 0; startWord < words.length; startWord++) {
        if (words[startWord][0] !== needle[0]) continue;
        const score = matchAcrossWords(needle, words, startWord);
        if (score > bestMulti) bestMulti = score;
    }
    return bestMulti;
}

/**
 * Creates a fuzzy relevance scorer for lorebook names and optional secondary text (such as folder names).
 * Returns 0 for non-matches and higher numbers for stronger matches.
 * @param {string} query
 * @returns {(primaryText: string, secondaryText?: string) => number}
 */
export function createLorebookFuzzyMatcher(query) {
    const foldedQuery = foldSearchText(query).trim();
    if (!foldedQuery) return () => 1;

    const normalised = normaliseSearchText(query).slice(0, 200);
    const terms = [...new Set(normalised.split(' ').filter(Boolean))].slice(0, 20);
    const baseMatcher = createSearchMatcher(query);
    const termMatchers = terms.map(term => createSearchMatcher(term));

    const scoreText = text => {
        const raw = String(text ?? '');
        if (!raw) return 0;

        const target = normaliseSearchText(raw);
        const wordCount = target ? target.split(' ').filter(Boolean).length : 0;
        const completenessBonus = wordCount > 0 && wordCount <= terms.length ? 0.5 : 0;

        const base = baseMatcher(raw);
        if (base > 0) return base + completenessBonus;

        const folded = foldSearchText(raw);
        if (folded.includes(foldedQuery)) return 18 + completenessBonus;

        if (!terms.length || !target) return 0;

        let minScore = Infinity;
        for (let i = 0; i < terms.length; i++) {
            let termScore = termMatchers[i](raw);
            if (!termScore) termScore = scoreSubsequence(terms[i], target);
            if (!termScore) return 0;
            if (termScore < minScore) minScore = termScore;
        }
        return minScore === Infinity ? 0 : minScore + completenessBonus;
    };

    return (primaryText, secondaryText = '') => {
        const primaryScore = scoreText(primaryText);
        const secondaryScore = secondaryText ? scoreText(secondaryText) * SECONDARY_WEIGHT : 0;
        let best = Math.max(primaryScore, secondaryScore);
        if (!best && primaryText && secondaryText && terms.length > 1) {
            best = scoreText(`${primaryText} ${secondaryText}`) * COMBINED_WEIGHT;
        }
        return best;
    };
}

/**
 * Filters and ranks lorebook items by fuzzy relevance, preserving original order on ties.
 * @template T
 * @param {T[]} items
 * @param {string} query
 * @param {{ getPrimary?: (item: T) => string, getSecondary?: (item: T) => string }} [options]
 * @returns {T[]}
 */
export function filterAndRankLorebooks(items, query, { getPrimary = item => String(item ?? ''), getSecondary = null } = {}) {
    if (!Array.isArray(items) || !items.length) return [];
    const trimmed = String(query ?? '').trim();
    if (!trimmed) return [...items];

    const matcher = createLorebookFuzzyMatcher(trimmed);
    const scored = [];
    for (let index = 0; index < items.length; index++) {
        const item = items[index];
        const score = matcher(getPrimary(item), getSecondary ? getSecondary(item) : '');
        if (score > 0) scored.push({ item, score, index });
    }
    scored.sort((a, b) => b.score - a.score || a.index - b.index);
    return scored.map(entry => entry.item);
}
