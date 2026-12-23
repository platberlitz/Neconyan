/**
 * Compares someone's copy of a bundled preset with a newer version and builds a merged copy.
 * - Inputs are never changed; the result is always a new object.
 * - With the original both came from, only values changed on both sides are open questions, and those
 *   keep mine unless a choice says otherwise.
 * - Without it every difference keeps mine, and prompts only the new version has are added switched off.
 * Keep this module free of DOM access: the server and the tests load it too.
 */
import {
    PROMPT_OPTIONS_FIELD,
    compilePromptOptions,
    normalisePromptOptions,
    promptOptionsTemplate,
} from './prompt-options.js';

export const PRESET_ORIGIN_FIELD = 'neconyan_preset_origin';
export const PINNED_FIELD = 'neconyan_pinned_prompts';
export const STANDARD_PROMPT_IDS = new Set([
    'main', 'nsfw', 'jailbreak', 'enhanceDefinitions', 'dialogueExamples', 'chatHistory', 'worldInfoAfter',
    'worldInfoBefore', 'charDescription', 'charPersonality', 'scenario', 'personaDescription',
]);
const FAMILY_MIN_CONTAINMENT = 0.6;
const FAMILY_MIN_SHARED = 8;
const STRUCTURAL_KEYS = new Set(['prompts', 'prompt_order', 'extensions']);

const clone = value => value === undefined ? undefined : structuredClone(value);

function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
    return value;
}

export function sameValue(a, b) {
    return a === b || JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/** Fields the prompt editor fills in when a prompt is saved. Adding one is not an edit. */
const PROMPT_FIELD_DEFAULTS = { injection_position: 0, injection_depth: 4, injection_order: 100 };
const plainField = (field, value) => value === undefined || value === null || value === false || value === '' || (Array.isArray(value) && !value.length) ? PROMPT_FIELD_DEFAULTS[field] ?? null : value;

export function textHash(text) {
    let hash = 0x811c9dc5;
    for (const char of String(text ?? '')) {
        hash ^= char.codePointAt(0);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(36);
}

export function compareVersions(a, b) {
    const left = String(a).split('.').map(Number);
    const right = String(b).split('.').map(Number);
    for (let index = 0; index < Math.max(left.length, right.length); index++) {
        const difference = (left[index] || 0) - (right[index] || 0);
        if (difference) return Math.sign(difference);
    }
    return 0;
}

export function distinctivePromptIds(preset) {
    return (preset?.prompts ?? []).map(prompt => prompt.identifier).filter(id => id && !STANDARD_PROMPT_IDS.has(id));
}

/** The small list the browser gets: no prompt text, only ids and text hashes. */
export function buildManifest(families) {
    return {
        families: families.map(family => ({
            id: family.id,
            name: family.name,
            namePattern: family.namePattern,
            latest: family.latest,
            versions: family.versions.map(entry => ({
                version: entry.version,
                name: entry.name,
                signature: distinctivePromptIds(entry.preset),
                hashes: Object.fromEntries((entry.preset.prompts ?? []).map(prompt => [prompt.identifier, textHash(prompt.content)])),
            })),
        })),
    };
}

/**
 * Joins the per-release maps, so a copy that skipped versions can follow a row through all of them.
 * An unknown starting version gets the ids of every version.
 * @param {{from: string, to: string, renamedPrompts?: Record<string, string>, movedToOptions?: Record<string, {prompt: string, set: string, option: string}>}[]} steps
 * @param {string|null} from
 * @param {string} to
 */
export function composeUpdateMaps(steps, from, to) {
    if (from === null) {
        const starts = (steps ?? []).map(step => step.from).sort((a, b) => compareVersions(b, a));
        const all = starts.map(start => composeUpdateMaps(steps, start, to));
        return {
            renamedPrompts: Object.assign({}, ...all.map(maps => maps.renamedPrompts)),
            movedToOptions: Object.assign({}, ...all.map(maps => maps.movedToOptions)),
        };
    }
    const renamed = new Map();
    const moved = new Map();
    const path = (steps ?? [])
        .filter(step => compareVersions(step.from, from) >= 0 && compareVersions(step.to, to) <= 0)
        .sort((a, b) => compareVersions(a.from, b.from));
    for (const step of path) {
        const [renames, moves] = [step.renamedPrompts ?? {}, step.movedToOptions ?? {}];
        for (const [id, target] of moved) {
            if (moves[target.prompt]) moved.set(id, moves[target.prompt]);
            else if (renames[target.prompt]) moved.set(id, { ...target, prompt: renames[target.prompt] });
        }
        const oldest = new Map([...renamed].map(([first, current]) => [current, first]));
        for (const [id, target] of Object.entries(moves)) {
            const first = oldest.get(id) ?? id;
            renamed.delete(first);
            moved.set(first, target);
        }
        for (const [id, target] of Object.entries(renames)) renamed.set(oldest.get(id) ?? id, target);
    }
    return { renamedPrompts: Object.fromEntries(renamed), movedToOptions: Object.fromEntries(moved) };
}

function nameVersion(name, family) {
    if (!family.namePattern) return null;
    const match = String(name ?? '').replaceAll('’', '\'').match(new RegExp(family.namePattern));
    return match?.[1] ?? null;
}

/**
 * Says which shipped preset a copy came from, and whether a newer one exists.
 * `status`: 'older' (an update exists), 'current', 'newer' or 'unknown'. Returns null for unrelated presets.
 */
export function recognisePreset(preset, name, manifest) {
    const stamp = preset?.extensions?.[PRESET_ORIGIN_FIELD];
    for (const family of manifest?.families ?? []) {
        if (stamp?.family !== family.id || !stamp.version) continue;
        const order = compareVersions(stamp.version, family.latest);
        return {
            family: family.id,
            version: String(stamp.version),
            latest: family.latest,
            how: 'stamp',
            exact: family.versions.some(entry => entry.version === String(stamp.version)),
            status: order < 0 ? 'older' : order > 0 ? 'newer' : 'current',
        };
    }

    const ids = new Set(distinctivePromptIds(preset));
    const hashes = new Map((preset?.prompts ?? []).map(prompt => [prompt.identifier, textHash(prompt.content)]));
    let best = null;
    for (const family of manifest?.families ?? []) {
        const scored = family.versions.map(entry => {
            const shared = entry.signature.filter(id => ids.has(id)).length;
            const union = new Set([...entry.signature, ...ids]).size;
            const unchanged = Object.entries(entry.hashes).filter(([id, hash]) => hashes.get(id) === hash).length;
            return { entry, shared, containment: entry.signature.length ? shared / entry.signature.length : 0, overlap: union ? shared / union : 0, unchanged };
        });
        if (!scored.some(score => score.containment >= FAMILY_MIN_CONTAINMENT && score.shared >= FAMILY_MIN_SHARED)) continue;
        // Untouched texts say more than ids: deleting the rows a new version dropped must not look like an update.
        scored.sort((a, b) => b.unchanged - a.unchanged || b.overlap - a.overlap);
        if (!best || scored[0].overlap > best.scored[0].overlap) best = { family, scored };
    }
    if (!best) return null;

    const { family, scored } = best;
    const named = nameVersion(name, family);
    const tied = scored.filter(score => score.overlap === scored[0].overlap && score.unchanged === scored[0].unchanged);
    const pick = tied.length === 1 ? tied[0] : tied.find(score => score.entry.version === named);
    const result = { family: family.id, latest: family.latest, how: 'fingerprint' };
    if (named && compareVersions(named, family.latest) > 0) return { ...result, version: named, exact: false, status: 'newer' };
    if (!pick) return { ...result, version: null, exact: false, status: 'unknown' };
    const order = compareVersions(pick.entry.version, family.latest);
    return { ...result, version: pick.entry.version, exact: true, status: order < 0 ? 'older' : 'current' };
}

/** Whether to show the notice: only for an older copy, and only until that version is dismissed. */
export function updateNotice(recognised, dismissed = []) {
    if (recognised?.status !== 'older') return null;
    const key = `${recognised.family}@${recognised.latest}`;
    return dismissed.includes(key) ? null : { key, family: recognised.family, from: recognised.version, to: recognised.latest };
}

export function suggestCopyName(incomingName, takenNames) {
    const taken = new Set(takenNames.map(name => name.trim().toLowerCase()));
    for (let count = 1; ; count++) {
        const name = `${incomingName} (mine${count > 1 ? ` ${count}` : ''})`;
        if (!taken.has(name.toLowerCase())) return name;
    }
}

/* Line-level three-way text merge. Returns the merged text, or null when both sides touched the same lines. */
function longestCommonPairs(a, b) {
    const table = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
        }
    }
    const pairs = [];
    for (let i = 0, j = 0; i < a.length && j < b.length;) {
        if (a[i] === b[j]) pairs.push([i++, j++]);
        else if (table[i + 1][j] >= table[i][j + 1]) i++;
        else j++;
    }
    return pairs;
}

export function mergeLines(baseText, mineText, incomingText) {
    if ([baseText, mineText, incomingText].some(text => typeof text !== 'string')) return null;
    const base = baseText.split('\n');
    const mine = mineText.split('\n');
    const incoming = incomingText.split('\n');
    const inMine = new Map(longestCommonPairs(base, mine));
    const inIncoming = new Map(longestCommonPairs(base, incoming));
    const anchors = base.map((_, index) => index).filter(index => inMine.has(index) && inIncoming.has(index))
        .map(index => [index, inMine.get(index), inIncoming.get(index)]);
    anchors.push([base.length, mine.length, incoming.length]);
    const output = [];
    let [b, m, i] = [0, 0, 0];
    for (const [nextBase, nextMine, nextIncoming] of anchors) {
        const baseChunk = base.slice(b, nextBase).join('\n');
        const mineChunk = mine.slice(m, nextMine);
        const incomingChunk = incoming.slice(i, nextIncoming);
        const mineChanged = mineChunk.join('\n') !== baseChunk || mineChunk.length !== nextBase - b;
        const incomingChanged = incomingChunk.join('\n') !== baseChunk || incomingChunk.length !== nextBase - b;
        if (mineChanged && incomingChanged && mineChunk.join('\n') !== incomingChunk.join('\n')) return null;
        output.push(...(mineChanged ? mineChunk : incomingChunk));
        if (nextBase < base.length) output.push(base[nextBase]);
        [b, m, i] = [nextBase + 1, nextMine + 1, nextIncoming + 1];
    }
    return output.join('\n');
}

/* Identifier handling: bring the original and my copy into the new version's identifiers first. */
const promptKey = prompt => `${prompt.name ?? ''}\u0000${Boolean(prompt.marker)}`;

function uniqueByKey(prompts) {
    const seen = new Map();
    for (const prompt of prompts) seen.set(promptKey(prompt), seen.has(promptKey(prompt)) ? null : prompt);
    return seen;
}

function buildIdMaps(base, mine, incoming, declared, matches) {
    const incomingIds = new Set(incoming.prompts.map(prompt => prompt.identifier));
    const mineIds = new Set(mine.prompts.map(prompt => prompt.identifier));
    const baseMap = new Map();
    const mineMap = new Map();
    const reference = base ?? mine;
    for (const prompt of reference.prompts) {
        const to = declared[prompt.identifier];
        if (!to || incomingIds.has(prompt.identifier) || !incomingIds.has(to)) continue;
        baseMap.set(prompt.identifier, to);
        matches.push({ from: prompt.identifier, to, how: 'declared', name: prompt.name });
    }
    if (!base) {
        for (const [from, to] of baseMap) if (!mineIds.has(to)) mineMap.set(from, to);
        return { baseMap: new Map(), mineMap };
    }

    const baseIds = new Set(base.prompts.map(prompt => prompt.identifier));
    const baseGone = uniqueByKey(base.prompts.filter(prompt => !incomingIds.has(prompt.identifier) && !baseMap.has(prompt.identifier)));
    const incomingNew = uniqueByKey(incoming.prompts.filter(prompt => !baseIds.has(prompt.identifier) && ![...baseMap.values()].includes(prompt.identifier)));
    for (const [key, prompt] of baseGone) {
        const target = incomingNew.get(key);
        if (!prompt || !target) continue;
        baseMap.set(prompt.identifier, target.identifier);
        matches.push({ from: prompt.identifier, to: target.identifier, how: 'same name in both versions', name: prompt.name });
    }

    const recreated = new Map();
    const mineNew = uniqueByKey(mine.prompts.filter(prompt => !baseIds.has(prompt.identifier)));
    const baseMissing = uniqueByKey(base.prompts.filter(prompt => !mineIds.has(prompt.identifier)));
    for (const [key, prompt] of mineNew) {
        const original = baseMissing.get(key);
        if (!prompt || !original) continue;
        recreated.set(prompt.identifier, original.identifier);
        matches.push({ from: prompt.identifier, to: original.identifier, how: 'my prompt has the same name as a missing original', name: prompt.name });
    }
    const taken = new Set(mineIds);
    for (const id of mineIds) {
        const original = recreated.get(id) ?? id;
        const target = baseMap.get(original) ?? original;
        if (target === id || taken.has(target)) continue;
        mineMap.set(id, target);
        taken.add(target);
    }
    return { baseMap, mineMap };
}

function rekey(preset, map) {
    if (!map.size) return preset;
    const swap = id => map.get(id) ?? id;
    for (const prompt of preset.prompts ?? []) prompt.identifier = swap(prompt.identifier);
    for (const list of preset.prompt_order ?? []) for (const entry of list.order ?? []) entry.identifier = swap(entry.identifier);
    const rules = preset.extensions?.promptTags?.rules;
    if (rules) preset.extensions.promptTags.rules = Object.fromEntries(Object.entries(rules).map(([id, rule]) => [swap(id), rule]));
    const pinned = preset.extensions?.[PINNED_FIELD];
    if (Array.isArray(pinned?.identifiers)) pinned.identifiers = pinned.identifiers.map(swap);
    return preset;
}

function insertAfterNeighbour(target, extras, source) {
    for (const id of source) {
        if (!extras.has(id) || target.includes(id)) continue;
        let index = -1;
        for (let position = source.indexOf(id) - 1; position >= 0 && index < 0; position--) index = target.indexOf(source[position]);
        target.splice(index + 1, 0, id);
    }
    for (const id of extras) if (!target.includes(id)) target.push(id);
    return target;
}

/**
 * @param {object} input
 * @param {object|null} [input.base] the pristine version my copy started from, or null when unknown
 * @param {object} input.mine my preset
 * @param {object} input.incoming the pristine new version
 * @param {{renamedPrompts?: Record<string,string>, movedToOptions?: Record<string,{prompt:string,set:string,option:string}>}} [input.maps]
 * @param {Record<string,'mine'|'incoming'|'combine'>} [input.choices] explicit picks by item key; '*' picks for every open item
 * @param {{family:string, version:string}} [input.origin] stamp for the result
 */
export function mergePreset({ base = null, mine, incoming, maps = {}, choices = {}, origin = null }) {
    const twoWay = !base;
    const matches = [];
    const idMaps = buildIdMaps(base, mine, incoming, maps.renamedPrompts ?? {}, matches);
    const B = base ? rekey(clone(base), idMaps.baseMap) : null;
    const M = rekey(clone(mine), idMaps.mineMap);
    const I = clone(incoming);
    const items = [];

    const decide = (b, m, i) => {
        if (sameValue(m, i)) return 'same';
        if (twoWay) return 'differs';
        if (sameValue(b, m)) return 'incoming';
        if (sameValue(b, i)) return 'mine';
        return 'conflict';
    };
    /** Records one finding and returns which side to use. Open items keep mine unless a choice says otherwise. */
    const settle = item => {
        const open = item.choices?.length > 0;
        const fallback = item.state === 'incoming' ? 'incoming' : 'mine';
        const picked = open ? [choices[item.key], choices['*']].find(choice => item.choices.includes(choice)) : null;
        item.resolution = picked ?? fallback;
        item.chosen = Boolean(picked);
        items.push(item);
        return item.resolution;
    };
    const pickValue = (key, kind, label, b, m, i, extra = {}) => {
        const state = decide(b, m, i);
        if (state === 'same') return m;
        const open = state === 'conflict' || state === 'differs';
        const combined = open && extra.combine ? mergeLines(b, m, i) : null;
        const resolution = settle({
            key, kind, label, state,
            choices: open ? ['mine', 'incoming', ...(combined === null ? [] : ['combine'])] : [],
            detail: { base: b, mine: m, incoming: i },
            ...extra.item,
        });
        return resolution === 'incoming' ? i : resolution === 'combine' ? combined : m;
    };

    /* Settings */
    const result = {};
    for (const key of new Set([...Object.keys(I), ...Object.keys(M)])) {
        if (STRUCTURAL_KEYS.has(key)) {
            result[key] = undefined;
            continue;
        }
        if (I[key] === undefined && (twoWay || B[key] === undefined)) {
            result[key] = clone(M[key]);
            if (twoWay) items.push({ key: `setting:${key}`, kind: 'my-extra-setting', label: key, state: 'mine', resolution: 'mine', choices: [] });
            continue;
        }
        if (M[key] === undefined) {
            result[key] = clone(I[key]);
            continue;
        }
        const value = pickValue(`setting:${key}`, 'setting', key, B?.[key], M[key], I[key]);
        if (value !== undefined) result[key] = clone(value);
    }

    /* Prompts */
    const byId = preset => new Map((preset?.prompts ?? []).map(prompt => [prompt.identifier, prompt]));
    const [bPrompts, mPrompts, iPrompts] = [byId(B), byId(M), byId(I)];
    const kept = new Map();
    const orderFrom = new Map();
    const addedOff = new Set();
    const moved = maps.movedToOptions ?? {};
    const carries = [];

    const options = prompt => normalisePromptOptions(prompt?.[PROMPT_OPTIONS_FIELD]);
    const template = prompt => prompt === undefined ? undefined : options(prompt) ? promptOptionsTemplate(prompt.content ?? '', options(prompt)) : prompt.content ?? '';

    const mergeOptions = (id, name, b, m, i) => {
        const [bSets, mSets, iSets] = [b, m, i].map(value => new Map((value?.sets ?? []).map(set => [set.id, set])));
        const sets = [];
        const body = option => option && ({ name: option.name, text: option.text });
        for (const setId of new Set([...iSets.keys(), ...mSets.keys()])) {
            const [bs, ms, is] = [bSets.get(setId), mSets.get(setId), iSets.get(setId)];
            const describe = set => set && ({ name: set.name, pick: set.pick, options: set.options.map(body) });
            if (!ms) {
                if (!bs) sets.push(clone(is));
                continue;
            }
            if (!is) {
                if (!bs) sets.push(clone(ms));
                else if (!sameValue(describe(bs), describe(ms)) && settle({
                    key: `prompt:${id}:set:${setId}`, kind: 'option-set-removed', label: `${name}: set '${ms.name}'`, title: { form: 'set', prompt: name, name: ms.name }, state: 'conflict',
                    choices: ['mine', 'incoming'], detail: { mine: describe(ms), incoming: null },
                }) === 'mine') sets.push(clone(ms));
                continue;
            }
            const set = {
                id: setId,
                name: pickValue(`prompt:${id}:set:${setId}:name`, 'option-set', `${name}: set name`, bs?.name, ms.name, is.name, { item: { title: { form: 'set-name', prompt: name } } }),
                pick: pickValue(`prompt:${id}:set:${setId}:pick`, 'option-set', `${name}: set '${ms.name}' mode`, bs?.pick, ms.pick, is.pick, { item: { title: { form: 'set-mode', prompt: name, name: ms.name } } }),
                options: [],
            };
            const [bo, mo, io] = [bs, ms, is].map(value => new Map((value?.options ?? []).map(option => [option.id, option])));
            for (const optionId of new Set([...io.keys(), ...mo.keys()])) {
                const [x, y, z] = [bo.get(optionId), mo.get(optionId), io.get(optionId)];
                if (!y) {
                    if (!x) set.options.push(clone(z));
                    continue;
                }
                if (!z) {
                    if (!x) set.options.push(clone(y));
                    else if (!sameValue(body(x), body(y)) && settle({
                        key: `prompt:${id}:option:${setId}:${optionId}`, kind: 'option-removed', label: `${name}: option '${y.name}'`, title: { form: 'option', prompt: name, name: y.name }, state: 'conflict',
                        choices: ['mine', 'incoming'], detail: { mine: body(y), incoming: null },
                    }) === 'mine') set.options.push(clone(y));
                    continue;
                }
                const optionName = y.name || z.name;
                const label = `${name}: option '${optionName}'`;
                const title = form => ({ form, prompt: name, name: optionName });
                set.options.push({
                    id: optionId,
                    name: pickValue(`prompt:${id}:option:${setId}:${optionId}:name`, 'option', `${label} name`, x?.name, y.name, z.name, { item: { title: title('option-name') } }),
                    text: pickValue(`prompt:${id}:option:${setId}:${optionId}:text`, 'option', `${label} text`, x?.text, y.text, z.text, { combine: true, item: { title: title('option-text') } }),
                    on: !x || y.on !== x.on ? y.on : z.on,
                });
            }
            if (set.pick === 'one') {
                const chosen = value => value?.options.find(option => option.on)?.id ?? null;
                const [cb, cm, ci] = [chosen(bs), chosen(ms), chosen(is)];
                const winner = !bs || cm !== cb ? cm : ci;
                for (const option of set.options) option.on = option.id === winner;
            }
            sets.push(set);
        }
        return sets.length ? { version: 1, sets } : null;
    };

    const mergeText = (id, name, b, m, i) => {
        const [tb, tm, ti] = [template(b), template(m), template(i)];
        const [ob, om, oi] = [options(b), options(m), options(i)];
        const withOptions = Boolean(ob || om || oi);
        const textState = decide(tb, tm, ti);
        const unitState = decide({ t: tb, o: ob }, { t: tm, o: om }, { t: ti, o: oi });
        if (unitState === 'same') return { content: m.content, options: m[PROMPT_OPTIONS_FIELD] };
        if (unitState === 'incoming') {
            settle({ key: `prompt:${id}:content`, kind: 'text', label: name, state: unitState, hasOptions: withOptions, choices: [], detail: { base: tb, mine: tm, incoming: ti } });
            return { content: i.content, options: i[PROMPT_OPTIONS_FIELD] };
        }
        let text = tm;
        let merged = om;
        if (twoWay || !withOptions || textState === 'conflict') {
            const combined = unitState === 'conflict' ? mergeLines(tb, tm, ti) : null;
            const open = unitState === 'conflict' || unitState === 'differs';
            const resolution = settle({
                key: `prompt:${id}:content`, kind: 'text', label: name, state: unitState, hasOptions: withOptions,
                choices: open ? ['mine', 'incoming', ...(combined === null ? [] : ['combine'])] : [],
                detail: { base: tb, mine: tm, incoming: ti, combined },
            });
            if (resolution === 'incoming') [text, merged] = [ti, oi];
            else if (resolution === 'combine') [text, merged] = [combined, withOptions ? mergeOptions(id, name, ob, om, oi) : null];
        } else {
            if (textState !== 'same') {
                settle({ key: `prompt:${id}:content`, kind: 'text', label: name, state: textState, hasOptions: true, choices: [], detail: { base: tb, mine: tm, incoming: ti } });
                if (textState === 'incoming') text = ti;
            }
            if (!sameValue(om, oi)) {
                merged = mergeOptions(id, name, ob, om, oi);
                const state = sameValue(merged, om) ? 'mine' : sameValue(merged, oi) ? 'incoming' : 'both';
                items.push({ key: `prompt:${id}:options`, kind: 'options', label: name, state, resolution: state, choices: [] });
            }
        }
        if (!merged) return { content: text, options: undefined };
        const compiled = compilePromptOptions(text, merged);
        return { content: compiled.content, options: compiled.options ?? undefined, errors: compiled.errors };
    };

    for (const id of new Set([...iPrompts.keys(), ...mPrompts.keys(), ...bPrompts.keys()])) {
        const [b, m, i] = [bPrompts.get(id), mPrompts.get(id), iPrompts.get(id)];
        const name = (m ?? i ?? b).name || id;
        const key = `prompt:${id}`;
        if (m && i) {
            if (twoWay || !b) {
                const resolution = sameValue(m, i) ? 'mine' : settle({ key, kind: 'prompt', label: name, state: 'differs', choices: ['mine', 'incoming'], detail: { mine: m.content, incoming: i.content } });
                kept.set(id, clone(resolution === 'incoming' ? i : m));
                continue;
            }
            const prompt = {};
            for (const field of new Set([...Object.keys(i), ...Object.keys(m)])) {
                if (field === 'content' || field === PROMPT_OPTIONS_FIELD) {
                    prompt[field] = undefined;
                    continue;
                }
                if (field !== 'identifier' && sameValue(plainField(field, m[field]), plainField(field, b[field]))) {
                    const value = i[field];
                    if (!sameValue(plainField(field, value), plainField(field, b[field]))) settle({ key: `${key}:${field}`, kind: 'prompt-field', label: name, field, state: 'incoming', choices: [], detail: { base: b[field], mine: m[field], incoming: value } });
                    if (value !== undefined) prompt[field] = clone(value);
                    continue;
                }
                const value = field === 'identifier' ? id : pickValue(`${key}:${field}`, 'prompt-field', name, b[field], m[field], i[field], { item: { field } });
                if (value !== undefined) prompt[field] = clone(value);
            }
            const text = mergeText(id, name, b, m, i);
            if (text.content !== undefined) prompt.content = text.content;
            if (text.options) prompt[PROMPT_OPTIONS_FIELD] = text.options;
            for (const field of Object.keys(prompt)) if (prompt[field] === undefined) delete prompt[field];
            kept.set(id, prompt);
        } else if (i) {
            if (twoWay || !b) {
                kept.set(id, clone(i));
                if (twoWay) addedOff.add(id);
                items.push({ key, kind: 'new-prompt', label: name, state: 'incoming', resolution: 'incoming', choices: [] });
            } else if (settle({ key, kind: 'removed-by-me', label: name, state: 'mine', changedInIncoming: !sameValue(b, i), choices: ['mine', 'incoming'] }) === 'incoming') {
                kept.set(id, clone(i));
                orderFrom.set(id, 'incoming');
            }
        } else if (m) {
            if (twoWay || !b) {
                kept.set(id, clone(m));
                items.push({ key, kind: 'my-prompt', label: name, state: 'mine', resolution: 'mine', choices: [] });
            } else if (sameValue(b, m)) {
                items.push({ key, kind: 'removed-by-incoming', label: name, state: 'incoming', resolution: 'incoming', choices: [], movedTo: moved[id] });
                if (moved[id]) carries.push({ id, to: moved[id], mode: 'carry' });
            } else if (settle({
                key, kind: moved[id] ? 'moved-to-option-edited' : 'removed-by-incoming-edited', label: name,
                state: moved[id] ? 'needs-look' : 'conflict', choices: ['mine', 'incoming'], movedTo: moved[id], detail: { base: b.content, mine: m.content },
            }) === 'mine') {
                kept.set(id, clone(m));
                orderFrom.set(id, 'mine');
                if (moved[id]) carries.push({ id, to: moved[id], mode: 'off' });
            } else if (moved[id]) {
                carries.push({ id, to: moved[id], mode: 'carry' });
            }
        } else if (moved[id]) {
            carries.push({ id, to: moved[id], mode: 'off' });
        }
    }

    /* Rows the new version turned into options: carry my switch over, or keep the option off when I keep my row. */
    const rowState = (preset, id) => {
        const lists = preset?.prompt_order ?? [];
        const list = lists.find(entry => String(entry.character_id) === '100001' && entry.order?.some(row => row.identifier === id)) ?? lists.find(entry => entry.order?.some(row => row.identifier === id));
        return list?.order.find(row => row.identifier === id)?.enabled;
    };
    const myRows = (() => {
        const lists = M.prompt_order ?? [];
        return (lists.find(entry => String(entry.character_id) === '100001') ?? lists[0])?.order ?? [];
    })();
    const position = id => myRows.findIndex(row => row.identifier === id);
    const groups = new Map();
    for (const carry of carries) {
        const group = `${carry.to.prompt}\n${carry.to.set}`;
        groups.set(group, [...(groups.get(group) ?? []), carry]);
    }
    /** New prompt id -> the row in my list whose place it takes. */
    const anchors = new Map();
    for (const group of groups.values()) {
        const { prompt: targetId, set: setId } = group[0].to;
        const target = kept.get(targetId);
        const current = options(target);
        const set = current?.sets.find(entry => entry.id === setId);
        if (!set) continue;
        const before = new Map(set.options.map(option => [option.id, option.on]));
        const listed = group.filter(carry => position(carry.id) >= 0).sort((x, y) => position(x.id) - position(y.id));
        const isOn = carry => rowState(M, carry.id) === true;
        const touched = group.some(carry => carry.mode === 'off' || isOn(carry) !== (rowState(B, carry.id) === true));
        // Each row wrote the same variable, so the last one switched on in my list is the one that counted.
        const winner = listed.filter(isOn).at(-1);
        if (set.pick === 'one') {
            if (touched) for (const option of set.options) option.on = winner?.mode === 'carry' && option.id === winner.to.option;
        } else {
            for (const carry of group) {
                const option = set.options.find(entry => entry.id === carry.to.option);
                if (option && carry.mode === 'off') option.on = false;
                else if (option && isOn(carry) !== (rowState(B, carry.id) === true)) option.on = isOn(carry);
            }
        }
        const anchor = winner?.mode === 'carry' ? winner : listed[0];
        const earlier = anchors.get(targetId);
        if (anchor && (earlier === undefined || position(anchor.id) < position(earlier))) anchors.set(targetId, anchor.id);
        const changed = set.options.filter(option => option.on !== before.get(option.id));
        if (!changed.length) continue;
        const compiled = compilePromptOptions(promptOptionsTemplate(target.content ?? '', current), current);
        target.content = compiled.content;
        target[PROMPT_OPTIONS_FIELD] = compiled.options;
        items.push({ key: `carry:${targetId}:${setId}`, kind: 'switch-carried', label: target.name, state: 'mine', resolution: 'mine', choices: [], options: set.options.filter(option => option.on).map(option => option.name) });
    }

    /** My list with each new options prompt standing where the rows it replaces stood. */
    const withAnchors = sequence => {
        const next = [...sequence];
        for (const [targetId, rowId] of anchors) {
            const index = next.indexOf(rowId);
            if (index >= 0 && !next.includes(targetId)) next.splice(index, 0, targetId);
        }
        return next;
    };
    const variablesSetBy = prompt => [...String(prompt?.content ?? '').matchAll(/\{\{\s*setvar\s*::\s*([^:{}]+?)\s*::/gi)].map(match => match[1]);
    /** An options prompt with nothing on still empties its variable, so it goes before a prompt of mine that fills it. */
    const placeEmptySetters = (sequence, enabled) => {
        for (const targetId of new Set(carries.map(carry => carry.to.prompt))) {
            const target = kept.get(targetId);
            if (!sequence.includes(targetId) || options(target)?.sets.some(set => set.options.some(option => option.on))) continue;
            const names = new Set(variablesSetBy(target));
            const index = sequence.findIndex(id => !iPrompts.has(id) && enabled(id) && variablesSetBy(kept.get(id)).some(name => names.has(name)));
            const from = sequence.indexOf(targetId);
            if (index >= 0 && index < from) sequence.splice(index, 0, ...sequence.splice(from, 1));
        }
        return sequence;
    };

    const promptIds = preset => (preset?.prompts ?? []).map(prompt => prompt.identifier);
    const relative = (sequence, common) => sequence.filter(id => common.has(id)).join('\n');
    const reordered = twoWay || relative(promptIds(M), new Set(promptIds(B))) !== relative(promptIds(B), new Set(promptIds(M)));
    const [firstIds, secondIds] = reordered ? [promptIds(M), promptIds(I)] : [promptIds(I), promptIds(M)];
    result.prompts = insertAfterNeighbour(firstIds.filter(id => kept.has(id)), new Set(kept.keys()), secondIds).map(id => kept.get(id));

    /* Order and switches, one list per character id */
    const listFor = (preset, characterId) => preset?.prompt_order?.find(entry => String(entry.character_id) === String(characterId));
    const ids = list => (list?.order ?? []).map(row => row.identifier);
    result.prompt_order = [];
    for (const characterId of new Set([...(I.prompt_order ?? []), ...(M.prompt_order ?? [])].map(entry => String(entry.character_id)))) {
        const [bl, ml, il] = [listFor(B, characterId), listFor(M, characterId), listFor(I, characterId)];
        if (!ml || !il) {
            const only = ml ?? il;
            if (!twoWay && bl && sameValue(bl, only)) continue;
            result.prompt_order.push({ ...clone(only), order: only.order.filter(row => kept.has(row.identifier)).map(row => ({ ...row })) });
            continue;
        }
        const [bs, ms, is] = [ids(bl), ids(ml), ids(il)];
        const row = (list, id) => list?.order.find(entry => entry.identifier === id);
        const member = new Set();
        for (const id of new Set([...is, ...ms])) {
            if (!kept.has(id)) continue;
            const [inB, inM, inI] = [bs.includes(id), ms.includes(id), is.includes(id)];
            const forced = orderFrom.get(id);
            const present = forced ? (forced === 'mine' ? inM : inI) : twoWay ? inM || addedOff.has(id) : inM === inI ? inM : inB === inM ? inI : inM;
            if (present) member.add(id);
        }
        const mineMoved = !twoWay && relative(ms, new Set(bs)) !== relative(bs, new Set(ms));
        const incomingMoved = !twoWay && relative(is, new Set(bs)) !== relative(bs, new Set(is));
        let primary = 'incoming';
        if (twoWay) {
            primary = relative(ms, new Set(is)) === relative(is, new Set(ms)) ? 'mine'
                : settle({ key: `order:${characterId}`, kind: 'order', label: 'Prompt order', state: 'differs', choices: ['mine', 'incoming'] });
        } else if (mineMoved && incomingMoved && relative(ms, new Set(is)) !== relative(is, new Set(ms))) {
            primary = settle({ key: `order:${characterId}`, kind: 'order', label: 'Prompt order', state: 'conflict', choices: ['mine', 'incoming'] });
        } else if (mineMoved) {
            primary = 'mine';
            items.push({ key: `order:${characterId}`, kind: 'order', label: 'Prompt order', state: 'mine', resolution: 'mine', choices: [] });
        } else if (incomingMoved) {
            items.push({ key: `order:${characterId}`, kind: 'order', label: 'Prompt order', state: 'incoming', resolution: 'incoming', choices: [] });
        }
        const placed = twoWay ? ms : withAnchors(ms);
        const [first, second] = primary === 'mine' ? [placed, is] : [is, placed];
        const sequence = insertAfterNeighbour(first.filter(id => member.has(id)), member, second);
        if (!twoWay) placeEmptySetters(sequence, id => row(ml, id)?.enabled === true);

        const switched = { mine: [], incoming: [], differs: [] };
        const enabledFor = id => {
            const [rb, rm, ri] = [row(bl, id), row(ml, id), row(il, id)];
            if (!rm) return twoWay ? false : ri.enabled;
            if (!ri || rm.enabled === ri.enabled) return rm.enabled;
            if (twoWay) {
                switched.differs.push(id);
                return null;
            }
            if (!rb || rb.enabled === ri.enabled) {
                switched.mine.push(id);
                return rm.enabled;
            }
            switched.incoming.push(id);
            return ri.enabled;
        };
        const order = sequence.map(id => ({ ...(row(ml, id) ?? row(il, id)), identifier: id, enabled: enabledFor(id) }));
        if (switched.differs.length) {
            const side = settle({ key: `switches:${characterId}`, kind: 'switches', label: 'On and off switches', state: 'differs', choices: ['mine', 'incoming'], ids: switched.differs });
            for (const entry of order) if (entry.enabled === null) entry.enabled = row(side === 'incoming' ? il : ml, entry.identifier).enabled;
        }
        for (const side of ['mine', 'incoming']) {
            if (switched[side].length) items.push({ key: `switches:${characterId}:${side}`, kind: 'switches', label: 'On and off switches', state: side, resolution: side, choices: [], ids: switched[side] });
        }
        result.prompt_order.push({ ...clone(ml), character_id: il.character_id, order });
    }

    /* Extensions: Prompt Tags per rule, pinned prompts per id, everything else per key */
    const [be, me, ie] = [B?.extensions ?? {}, M.extensions ?? {}, I.extensions ?? {}];
    const extensions = {};
    for (const key of new Set([...Object.keys(ie), ...Object.keys(me)])) {
        if (key === PRESET_ORIGIN_FIELD) continue;
        if (key === PINNED_FIELD) {
            const list = value => Array.isArray(value?.identifiers) ? value.identifiers : [];
            const [bp, mp, ip] = [list(be[key]), list(me[key]), list(ie[key])];
            const keep = id => kept.has(id) && (twoWay ? mp.includes(id) : mp.includes(id) === ip.includes(id) ? mp.includes(id) : bp.includes(id) === mp.includes(id) ? ip.includes(id) : mp.includes(id));
            const identifiers = [...new Set([...mp, ...ip])].filter(keep);
            if (identifiers.length || me[key] || ie[key]) extensions[key] = { version: 1, identifiers };
            if (!sameValue(identifiers, ip) && mp.length) items.push({ key: 'pinned', kind: 'pinned', label: 'Pinned prompts', state: 'mine', resolution: 'mine', choices: [], ids: identifiers });
            continue;
        }
        if (key === 'promptTags' && me[key] && ie[key]) {
            const tags = {};
            for (const field of new Set([...Object.keys(ie[key]), ...Object.keys(me[key])])) {
                if (field !== 'rules') {
                    const value = pickValue(`tags:${field}`, 'tag-setting', `Prompt Tags: ${field}`, be[key]?.[field], me[key][field], ie[key][field]);
                    if (value !== undefined) tags[field] = clone(value);
                    continue;
                }
                tags.rules = {};
                const [br, mr, ir] = [be[key]?.rules ?? {}, me[key].rules ?? {}, ie[key].rules ?? {}];
                for (const id of new Set([...Object.keys(ir), ...Object.keys(mr)])) {
                    const value = pickValue(`tags:rule:${id}`, 'tag-rule', `Prompt Tags rule: ${kept.get(id)?.name ?? id}`, br[id], mr[id], ir[id]);
                    if (value !== undefined) tags.rules[id] = clone(value);
                }
            }
            extensions[key] = tags;
            continue;
        }
        const value = pickValue(`extension:${key}`, 'extension', key, be[key], me[key], ie[key]);
        if (value !== undefined) extensions[key] = clone(value);
    }
    if (origin) extensions[PRESET_ORIGIN_FIELD] = { family: origin.family, version: origin.version };
    if (Object.keys(extensions).length || M.extensions || I.extensions) result.extensions = extensions;
    for (const key of Object.keys(result)) if (result[key] === undefined) delete result[key];

    return { result, items, matches, mode: twoWay ? 'two-way' : 'three-way', counts: countItems(items) };
}

export function countItems(items) {
    const count = test => items.filter(test).length;
    const promptKinds = new Set(['text', 'prompt-field', 'options', 'option', 'option-set']);
    const promptsWith = state => new Set(items.filter(item => promptKinds.has(item.kind) && (item.state === state || item.state === 'both')).map(item => item.key.split(':')[1])).size;
    const targets = new Map();
    for (const { movedTo } of items) if (movedTo) targets.set(movedTo.prompt, (targets.get(movedTo.prompt) ?? 0) + 1);
    return {
        fromNew: {
            updated: promptsWith('incoming'),
            added: count(item => item.kind === 'new-prompt' && !targets.has(item.key.slice('prompt:'.length))),
            removed: count(item => item.kind === 'removed-by-incoming' && !item.movedTo),
            moved: [...targets].map(([prompt, rows]) => ({ prompt, name: items.find(item => item.key === `prompt:${prompt}`)?.label ?? prompt, rows })),
            settings: count(item => ['setting', 'extension', 'tag-rule', 'tag-setting'].includes(item.kind) && item.state === 'incoming'),
            reordered: count(item => item.kind === 'order' && item.state === 'incoming') > 0,
        },
        mine: {
            edited: promptsWith('mine'),
            added: count(item => item.kind === 'my-prompt'),
            removed: count(item => item.kind === 'removed-by-me'),
            switched: items.filter(item => item.kind === 'switches' && item.state === 'mine').reduce((total, item) => total + item.ids.length, 0)
                + count(item => item.kind === 'switch-carried'),
            reordered: count(item => item.kind === 'order' && item.state === 'mine') > 0,
            settings: count(item => ['setting', 'extension', 'tag-rule', 'tag-setting'].includes(item.kind) && item.state === 'mine'),
            extraSettings: count(item => item.kind === 'my-extra-setting'),
            pinned: count(item => item.kind === 'pinned') > 0,
        },
        conflicts: count(item => item.state === 'conflict'),
        needsLook: count(item => item.state === 'needs-look'),
        differences: count(item => item.state === 'differs'),
        open: count(item => item.choices?.length > 0 && ['conflict', 'needs-look', 'differs'].includes(item.state)),
    };
}
