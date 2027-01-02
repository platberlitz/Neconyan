import { replaceWithRegex } from '../../../../regex-utils.js';
import { currentTemplateId } from '../../../in-chat-agents/template-renames.js';
import { SETTINGS_KEY } from './constants.js';
import { displayTextRanges, hasCaptionBoundaries, localizeDisplayLabel, mapDisplayLabels } from './display-labels.js';
import { DEFAULT_DISPLAY_PROOF_IDS, DEFAULT_DISPLAY_PROOF_VERSION, DEFAULT_FIELD_ROW_PROOF, STOCK_DISPLAY_PROOF } from './stock-display-proof.js';

const fieldRowId = 'memory-shard-kv-row';
const fieldRowPattern = String.raw`/^([ \t]*-[ \t]+)(?:\*\*)?(\p{L}[\p{L}\p{M}\p{Nd} &/'-]{1,26})(?::\*\*|\*\*:|:)[ \t]+([^\r\n]+)$/gmu`;
const stockProofs = new Map();
for (const [id, templateId, stockHash, findHash] of STOCK_DISPLAY_PROOF) {
    const entries = stockProofs.get(id) ?? [];
    entries.push({ templateId, stockHash, findHash });
    stockProofs.set(id, entries);
}
const fingerprints = new Map();
const fieldDefaults = new Set(DEFAULT_FIELD_ROW_PROOF);
const proofIds = new Set(DEFAULT_DISPLAY_PROOF_IDS);
const proofShards = new Map();
const loadingProofs = new Map();
const proofPath = '/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/display-proofs/';
/** Written into every generated card that names its theme. */
export const themeMarker = /\bdata-rat="([a-z0-9-]+)@\d+"|\bratms-([a-z0-9-]+?)-(?:kv-k|hero|sec|tag)\b/;
let verifyGeneratedDisplay = () => false;
let verifierReady = false;
let loadVerifier = null;
let verifierWanted = false;

/** Registered by the theme engine when that extension loads. Core display stays synchronous. */
export function setGeneratedRegexDisplayVerifier(verify) {
    verifyGeneratedDisplay = verify;
    verifierReady = true;
}

/**
 * Registered by the themes extension, which loads the verifier only when a saved card needs it.
 * Saved Agents are prepared before that extension starts, so an earlier request is answered here.
 */
export async function setGeneratedRegexDisplayLoader(load) {
    loadVerifier = load;
    if (load && verifierWanted) await requestVerifier();
}

async function requestVerifier() {
    verifierWanted = true;
    if (verifierReady || !loadVerifier) return;
    try {
        await loadVerifier();
        verifierWanted = false;
    } catch (error) {
        console.warn('Regex Agent Themes could not check a themed card', error);
    }
}

/** Themed cards outside the shipped proofs, and copies from before [LEDGER] became [TALLY]. */
function mayNeedVerifier(script) {
    return themeMarker.test(script.replaceString) || script.findRegex.includes('LEDGER');
}

function canProject(script) {
    return (script.markdownOnly ?? true) && !script.promptOnly
        && !Number(script.substituteRegex) && !script.trimStrings?.length;
}

/** Reads the raw saved settings: with the themes extension off, nothing has renamed the old `ledger` key yet. */
function isRecorded(script, templateIds, settings) {
    return Object.values(settings?.applied ?? settings?.ledger ?? {}).some(entry => {
        if (templateIds && !templateIds.includes(currentTemplateId(entry?.templateId))) return false;
        const recorded = entry?.scripts?.[script.id];
        return recorded?.findRegex === script.findRegex
            && (recorded.applied === script.replaceString
                || (Array.isArray(recorded.generated) && recorded.generated.includes(script.replaceString)));
    });
}

function fingerprintScript(script, digest) {
    const cached = fingerprints.get(script.id) ?? [];
    const existing = cached.find(proof => proof.findRegex === script.findRegex && proof.replaceString === script.replaceString);
    if (existing) return existing;
    const proof = {
        findRegex: script.findRegex,
        replaceString: script.replaceString,
        findHash: digest(script.findRegex),
        stockHash: digest(JSON.stringify([script.findRegex, script.replaceString])),
    };
    // A long chat can alternate among a few revisions of the same bundled rule.
    cached.unshift(proof);
    if (cached.length > 3) cached.pop();
    fingerprints.set(script.id, cached);
    return proof;
}

function identifyDisplayScript(script, preview, settings, digest) {
    const candidates = stockProofs.get(script.id);
    if (candidates && digest) {
        const fingerprint = fingerprintScript(script, digest);
        if (candidates.some(candidate => candidate.stockHash === fingerprint.stockHash)) return true;
        if (script.id === fieldRowId && fieldDefaults.has(fingerprint.stockHash)) return true;
        const templateIds = candidates.filter(candidate => candidate.findHash === fingerprint.findHash).map(candidate => candidate.templateId);
        if (templateIds.length && isRecorded(script, templateIds, settings)) return true;
        const shard = proofShards.get(script.id);
        if (templateIds.length && shard) {
            fingerprint.defaultHash ??= digest(JSON.stringify([script.id, script.findRegex, script.replaceString]));
            if (shard.has(fingerprint.defaultHash)) return true;
        }
    }
    if (script.id?.startsWith('rat:meter:') && isRecorded(script, null, settings)) return true;
    return verifyGeneratedDisplay(script, preview, settings);
}

function loadProofShard(id) {
    if (proofShards.has(id)) return Promise.resolve();
    if (!loadingProofs.has(id)) {
        const loading = Promise.resolve().then(async () => {
            try {
                const url = `${proofPath}${encodeURIComponent(id)}.json?v=${DEFAULT_DISPLAY_PROOF_VERSION}`;
                const response = await fetch(url);
                if (!response.ok) return;
                const data = await response.json();
                if (Array.isArray(data) && data.length && data.length <= 256
                    && data.every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))) {
                    proofShards.set(id, new Set(data));
                }
            } catch {
                // A missing shard leaves the saved copy alone. The next load may retry.
            } finally {
                loadingProofs.delete(id);
            }
        });
        loadingProofs.set(id, loading);
    }
    return loadingProofs.get(id);
}

/** Called while loading saved data, before any synchronous message formatter. */
export function prepareRegexDisplayProofs(scripts) {
    const digest = globalThis.SillyTavern?.libs?.sha256;
    if (!digest) return null;
    const settings = globalThis.SillyTavern?.getContext?.()?.extensionSettings?.[SETTINGS_KEY];
    const needed = new Set();
    const themed = [];
    for (const script of scripts) {
        if (!script || typeof script.findRegex !== 'string' || typeof script.replaceString !== 'string' || !canProject(script)) continue;
        if (!verifierReady && stockProofs.has(script.id) && mayNeedVerifier(script)) themed.push(script);
        if (!proofIds.has(script.id) || needed.has(script.id) || proofShards.has(script.id)) continue;
        const candidates = stockProofs.get(script.id);
        if (!candidates?.some(candidate => candidate.findHash === fingerprintScript(script, digest).findHash)) continue;
        if (!identifyDisplayScript(script, null, settings, digest)) needed.add(script.id);
    }
    const checkThemed = () => themed.some(script => !identifyDisplayScript(script, null, settings, digest)) ? requestVerifier() : null;
    return needed.size ? Promise.all([...needed].map(loadProofShard)).then(checkThemed) : checkThemed();
}

function literalHtml(text) {
    // Encode punctuation too, so Markdown, replacement syntax and macro-shaped
    // translations are displayed literally. Word characters and spaces stay readable.
    return text.replace(/[^\p{L}\p{M}\p{N} ]/gu, char => `&#${char.codePointAt(0)};`);
}

/**
 * Tracks the spans written by trusted template slots. Every script sees the original
 * English bytes, including empty-section cleanup and arbitrary later scripts. Only the
 * final result receives localised text. Tracking source offsets also keeps identical
 * words and lookalike HTML in an original capture from impersonating a static slot.
 */
export class RegexDisplayProjection {
    #translate;
    #preview;
    #settings;
    #digest;
    #trustedId;
    #replacement;
    #slots = [];
    #markerPrefix;
    #markers = new Map();
    #markerPattern;

    constructor(translate, preview, digest = globalThis.SillyTavern?.libs?.sha256) {
        this.#translate = translate;
        this.#preview = preview;
        this.#settings = preview ? null : globalThis.SillyTavern?.getContext?.()?.extensionSettings?.[SETTINGS_KEY];
        this.#digest = digest;
    }

    #mark(source) {
        const translated = localizeDisplayLabel(source, this.#translate, this.#trustedId);
        if (translated === source) return source;
        if (!this.#markerPrefix) {
            const crypto = globalThis.crypto;
            // LAN HTTP has getRandomValues even when randomUUID requires a secure context.
            const nonce = crypto.randomUUID?.() ?? [...crypto.getRandomValues(new Uint8Array(16))]
                .map(value => value.toString(16).padStart(2, '0')).join('');
            this.#markerPrefix = `\uE000${nonce}:`;
            this.#markerPattern = new RegExp(this.#markerPrefix + '\\d+\\uE001', 'g');
        }
        const marker = `${this.#markerPrefix}${this.#markers.size}\uE001`;
        this.#markers.set(marker, { source, localized: literalHtml(translated) });
        return marker;
    }

    prepare(script) {
        this.#trustedId = canProject(script) && identifyDisplayScript(script, this.#preview, this.#settings, this.#digest) ? script.id : null;
        this.#replacement = null;
        return this.#trustedId === fieldRowId ? { ...script, findRegex: fieldRowPattern } : script;
    }

    markReplacement(source) {
        if (!this.#trustedId) return source;
        if (this.#replacement?.source === source) return this.#replacement.marked;
        const marked = mapDisplayLabels(source, match => this.#mark(match));
        this.#replacement = { source, marked };
        return marked;
    }

    replace(input, regex, render) {
        const oldSlots = this.#slots;
        if (!this.#trustedId && !oldSlots.length) return replaceWithRegex(input, regex, (...args) => render(args));
        const newSlots = [];
        let delta = 0;
        let nextOldSlot = 0;
        const copyBefore = limit => {
            while (nextOldSlot < oldSlots.length && oldSlots[nextOldSlot].end <= limit) {
                const slot = oldSlots[nextOldSlot++];
                newSlots.push({ ...slot, start: slot.start + delta, end: slot.end + delta });
            }
        };
        const carry = (capture, bounds) => {
            if (!bounds || !capture) return capture;
            const [start, end] = bounds;
            const slots = oldSlots.filter(slot => slot.start >= start && slot.end <= end);
            let offset = 0;
            let result = '';
            for (const slot of slots) {
                result += capture.slice(offset, slot.start - start) + slot.marker;
                offset = slot.end - start;
            }
            return result + capture.slice(offset);
        };
        const replace = (indices, ...args) => {
            const named = typeof args.at(-1) === 'object';
            const start = args[named ? args.length - 3 : args.length - 2];
            const end = start + args[0].length;
            copyBefore(start);
            while (nextOldSlot < oldSlots.length && oldSlots[nextOldSlot].start < end) nextOldSlot++;
            const getCapture = (group, value) => carry(value, typeof group === 'string' ? indices?.groups?.[group] : indices?.[group]);
            const marked = render(args, getCapture);
            let removed = 0;
            const output = this.#markerPattern ? marked.replace(this.#markerPattern, (marker, offset) => {
                const entry = this.#markers.get(marker);
                if (!entry) return marker;
                const slotStart = start + delta + offset - removed;
                newSlots.push({ marker, start: slotStart, end: slotStart + entry.source.length });
                removed += marker.length - entry.source.length;
                return entry.source;
            }) : marked;
            delta += output.length - (end - start);
            return output;
        };
        const output = oldSlots.length && this.#trustedId
            ? replaceWithRegex(input, regex, replace, true)
            : replaceWithRegex(input, regex, (...args) => replace(null, ...args));
        copyBefore(input.length);
        this.#slots = newSlots;
        return output;
    }

    finish(output) {
        if (!this.#slots.length) return output;
        let start = 0;
        let result = '';
        let next = 0;
        for (const range of displayTextRanges(output)) {
            while (next < this.#slots.length && this.#slots[next].start < range.end) {
                const slot = this.#slots[next++];
                if (slot.start < range.start || slot.end > range.end || !hasCaptionBoundaries(output, slot.start, slot.end, range)) continue;
                result += output.slice(start, slot.start) + this.#markers.get(slot.marker).localized;
                start = slot.end;
            }
            if (next === this.#slots.length) break;
        }
        return result + output.slice(start);
    }
}
