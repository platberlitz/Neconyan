// Per-role connection profiles and bounded fallback chains for Boxes & Kitties.
// Pure B&K routing policy: never touches Neconyan global chat settings and never
// statically imports src/generation/profiles.js (callers pass lazy modules).

import { decisionSettingProblem, normaliseDecisionSetting } from './decision.js';

export const PROFILE_ID_PATTERN = /^[\w-]{1,128}$/;
export const MAX_ROLE_FALLBACKS = 2;
export const MAX_FALLBACKS = MAX_ROLE_FALLBACKS;
export const DEFAULT_STORY_CALLS = 'single';
export const STORY_CALL_MODES = Object.freeze(['single', 'pieces']);
export const ROLE_IDS = Object.freeze([
    'story',
    'proofreader',
    'humaniser',
    'adjudicator',
    'turnChecks',
    'preparation',
    'tropeGuardRoute',
    'summary',
    'picturePrompts',
    'chatroom',
]);
export const SPECIALIST_ROLE_IDS = Object.freeze([
    'proofreader',
    'humaniser',
    'adjudicator',
    'turnChecks',
    'preparation',
    'tropeGuardRoute',
    'summary',
    'picturePrompts',
    'chatroom',
]);

export const DEFAULT_NARRATOR = Object.freeze({ kind: 'active' });
export const DEFAULT_EDITOR_ROLE = Object.freeze({
    primary: Object.freeze({ kind: 'story' }),
    fallbacks: Object.freeze([]),
});

const ROLE_MODULE_MAP = Object.freeze({
    proofread: 'proofreader',
    humanise: 'humaniser',
    'free-action-adjudicate': 'adjudicator',
    'scene-plan': 'turnChecks',
    'scene-extract': 'turnChecks',
    choices: 'turnChecks',
    'puzzle-draft': 'turnChecks',
    'art-pick': 'turnChecks',
    worldgen: 'preparation',
    surprise: 'preparation',
    'gm-voice': 'preparation',
    'pc-suggest': 'preparation',
    'setup-field': 'preparation',
    'pc-card': 'preparation',
    'power-draft': 'preparation',
    'sheet-draft': 'preparation',
    'perk-name': 'preparation',
    'trope-check': 'tropeGuardRoute',
    'trope-rewrite': 'tropeGuardRoute',
    summary: 'summary',
    'picture-prompt': 'picturePrompts',
    chatroom: 'chatroom',
});

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function unknownKey(obj, allowed) {
    for (const key of Object.keys(obj)) {
        if (!allowed.has(key)) return key;
    }
    return null;
}

/**
 * Maps any B&K model module id to its routing role.
 * Proofreader -> 'proofreader'; Dialogue Humaniser -> 'humaniser'; all other steps -> 'story'.
 */
export function roleForModuleId(moduleId) {
    const id = String(moduleId ?? '').trim();
    if (id.startsWith('worldgen-') || id.startsWith('build-')) return 'preparation';
    return ROLE_MODULE_MAP[id] || 'story';
}

export function choiceKey(choice) {
    if (!choice || typeof choice !== 'object') return '';
    if (choice.kind === 'profile') return `profile:${choice.profileId}`;
    return String(choice.kind || '');
}

/**
 * Validates one connection target object with strict closed keys.
 * Returns { ok: true, value } or { ok: false, code, message }.
 */
export function validateChoice(value, { allowNone = false, allowStory = false, label = 'connection' } = {}) {
    if (!isPlainObject(value)) {
        return { ok: false, code: 'bad_role_choice', message: `Invalid ${label} choice.` };
    }
    const kind = value.kind;
    const allowedKinds = new Set(['active', 'profile']);
    if (allowNone) allowedKinds.add('none');
    if (allowStory) allowedKinds.add('story');
    if (typeof kind !== 'string' || !allowedKinds.has(kind)) {
        return { ok: false, code: 'bad_role_choice', message: `Invalid ${label} kind.` };
    }
    if (kind === 'profile') {
        const extra = unknownKey(value, new Set(['kind', 'profileId']));
        if (extra) return { ok: false, code: 'unknown_field', message: `Unknown field on ${label}: ${extra}.` };
        if (typeof value.profileId !== 'string' || !PROFILE_ID_PATTERN.test(value.profileId)) {
            return { ok: false, code: 'bad_profile_id', message: `Invalid ${label} profile id.` };
        }
        return { ok: true, value: { kind: 'profile', profileId: value.profileId } };
    }
    const extra = unknownKey(value, new Set(['kind']));
    if (extra) return { ok: false, code: 'unknown_field', message: `Unknown field on ${label}: ${extra}.` };
    return { ok: true, value: { kind } };
}

function resolvedChoiceKey(choice, activeSelectedProfileId = null) {
    if (choice?.kind === 'active' && activeSelectedProfileId) {
        return `profile:${activeSelectedProfileId}`;
    }
    return choiceKey(choice);
}

/**
 * The fallback list without entries that reach the same connection as a newly
 * chosen primary, so picking a profile never fails on a backup it replaces.
 */
export function dropPrimaryFallbacks(list, primary, activeSelectedProfileId = null) {
    if (!Array.isArray(list) || !primary) return list;
    const key = resolvedChoiceKey(primary, activeSelectedProfileId);
    return list.filter(entry => resolvedChoiceKey(entry, activeSelectedProfileId) !== key);
}

/**
 * Validates a fallback list (max 2, no 'none', no 'story', no duplicates, no match with primary).
 */
export function validateFallbackList(value, { primary = null, activeSelectedProfileId = null, label = 'fallback list' } = {}) {
    if (!Array.isArray(value)) {
        return { ok: false, code: 'bad_fallbacks', message: `Expected an array for ${label}.` };
    }
    if (value.length > MAX_ROLE_FALLBACKS) {
        return { ok: false, code: 'too_many_fallbacks', message: `At most ${MAX_ROLE_FALLBACKS} fallbacks are allowed.` };
    }
    const seen = new Set();
    const seenResolved = new Set();
    if (primary && (primary.kind === 'active' || primary.kind === 'profile')) {
        seen.add(choiceKey(primary));
        seenResolved.add(resolvedChoiceKey(primary, activeSelectedProfileId));
    }
    const cleaned = [];
    for (const entry of value) {
        const check = validateChoice(entry, { allowNone: false, allowStory: false, label });
        if (!check.ok) return check;
        const key = choiceKey(check.value);
        const resKey = resolvedChoiceKey(check.value, activeSelectedProfileId);
        if (seen.has(key) || seenResolved.has(resKey)) {
            return { ok: false, code: 'duplicate_fallback', message: `Duplicate target in ${label}.` };
        }
        seen.add(key);
        seenResolved.add(resKey);
        cleaned.push(check.value);
    }
    return { ok: true, value: cleaned };
}

/**
 * Validates an editor role object ({ primary, fallbacks }) for proofreader or humaniser.
 */
export function validateEditorRole(value, { activeSelectedProfileId = null, label = 'editor role' } = {}) {
    if (!isPlainObject(value)) {
        return { ok: false, code: 'bad_editor_role', message: `Invalid ${label} setting.` };
    }
    const extra = unknownKey(value, new Set(['primary', 'fallbacks']));
    if (extra) return { ok: false, code: 'unknown_field', message: `Unknown field on ${label}: ${extra}.` };
    const primaryCheck = validateChoice(value.primary, { allowNone: false, allowStory: true, label: `${label} primary` });
    if (!primaryCheck.ok) return primaryCheck;
    const fallbacksRaw = value.fallbacks === undefined ? [] : value.fallbacks;
    const fallbacksCheck = validateFallbackList(fallbacksRaw, {
        primary: primaryCheck.value,
        activeSelectedProfileId,
        label: `${label} fallbacks`,
    });
    if (!fallbacksCheck.ok) return fallbacksCheck;
    return { ok: true, value: { primary: primaryCheck.value, fallbacks: fallbacksCheck.value } };
}

function decisionTargetKey(setting) {
    const clean = normaliseDecisionSetting(setting);
    return `${clean.source}|${clean.presetId || ''}|${clean.endpoint || ''}|${clean.model || ''}|${clean.profileId || ''}`;
}

/**
 * Validates decisionFallbacks (max 2 complete non-'off' decision configs, deduplicated against primary).
 */
export function validateDecisionFallbacks(value, { primaryDecision = null } = {}) {
    if (!Array.isArray(value)) {
        return { ok: false, code: 'bad_decision_fallbacks', message: 'Expected an array for decision fallbacks.' };
    }
    if (value.length > MAX_ROLE_FALLBACKS) {
        return { ok: false, code: 'too_many_fallbacks', message: `At most ${MAX_ROLE_FALLBACKS} decision fallbacks are allowed.` };
    }
    const seen = new Set();
    if (primaryDecision) {
        const cleanPrimary = normaliseDecisionSetting(primaryDecision);
        if (cleanPrimary.source !== 'off') seen.add(decisionTargetKey(cleanPrimary));
    }
    const cleaned = [];
    for (const item of value) {
        const problem = decisionSettingProblem(item);
        if (problem) return { ok: false, code: problem, message: 'A decision fallback setting is not valid.' };
        const clean = normaliseDecisionSetting(item);
        if (clean.source === 'off') {
            return { ok: false, code: 'bad_decision_fallback', message: 'A decision fallback cannot be off.' };
        }
        const key = decisionTargetKey(clean);
        if (seen.has(key)) {
            return { ok: false, code: 'duplicate_fallback', message: 'Duplicate decision fallback target.' };
        }
        seen.add(key);
        cleaned.push(clean);
    }
    return { ok: true, value: cleaned };
}

export function normaliseStoryCalls(value) {
    return value === 'pieces' ? 'pieces' : 'single';
}

export function normaliseNarratorFallbacks(value, primary = null) {
    if (!Array.isArray(value)) return [];
    const seen = new Set();
    if (primary && (primary.kind === 'active' || primary.kind === 'profile')) {
        seen.add(choiceKey(primary));
    }
    const out = [];
    for (const entry of value) {
        if (out.length >= MAX_ROLE_FALLBACKS) break;
        const check = validateChoice(entry, { allowNone: false, allowStory: false });
        if (!check.ok) continue;
        const key = choiceKey(check.value);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(check.value);
    }
    return out;
}

export const normaliseFallbackList = normaliseNarratorFallbacks;

export function normaliseEditorRole(value) {
    if (!isPlainObject(value)) {
        return { primary: { kind: 'story' }, fallbacks: [] };
    }
    const primaryCheck = validateChoice(value.primary, { allowNone: false, allowStory: true });
    const primary = primaryCheck.ok ? primaryCheck.value : { kind: 'story' };
    const fallbacks = normaliseNarratorFallbacks(value.fallbacks, primary);
    return { primary, fallbacks };
}

export function normaliseDecisionFallbacks(value, primaryDecision = null) {
    if (!Array.isArray(value)) return [];
    const seen = new Set();
    if (primaryDecision) {
        const cleanPrimary = normaliseDecisionSetting(primaryDecision);
        if (cleanPrimary.source !== 'off') seen.add(decisionTargetKey(cleanPrimary));
    }
    const out = [];
    for (const item of value) {
        if (out.length >= MAX_ROLE_FALLBACKS) break;
        if (decisionSettingProblem(item)) continue;
        const clean = normaliseDecisionSetting(item);
        if (clean.source === 'off') continue;
        const key = decisionTargetKey(clean);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(clean);
    }
    return out;
}

/**
 * Expands the raw ordered target choices for a role before profile resolution.
 * Never yields cycles; respects explicit offline mode (`narrator.kind === 'none'`).
 */
export function expandRoleChoices(role, values) {
    const narrator = values?.narrator?.kind === 'none'
        ? { kind: 'none' }
        : (values?.narrator?.kind === 'profile' && PROFILE_ID_PATTERN.test(values.narrator.profileId || '')
            ? { kind: 'profile', profileId: values.narrator.profileId }
            : { kind: 'active' });

    if (narrator.kind === 'none') {
        return { offline: true, choices: [] };
    }

    const storyFallbacks = normaliseNarratorFallbacks(values?.narratorFallbacks, narrator);
    const storyChain = [narrator, ...storyFallbacks];

    let raw;
    if (SPECIALIST_ROLE_IDS.includes(role)) {
        const specialist = normaliseEditorRole(values?.[role]);
        if (specialist.primary.kind === 'story') {
            raw = [narrator, ...specialist.fallbacks, ...storyFallbacks];
        } else {
            raw = [specialist.primary, ...specialist.fallbacks];
        }
    } else {
        raw = storyChain;
    }

    const seen = new Set();
    const choices = [];
    for (const choice of raw) {
        const key = choiceKey(choice);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        choices.push(choice);
    }
    return { offline: false, choices };
}

/**
 * The routing values with one role pinned to a chosen connection for a single
 * job (Surprise Me's own profile). The role's usual chain stays behind it as
 * fallbacks; saved settings are never changed.
 */
export function withRoleConnection(role, values, connection) {
    if (!ROLE_IDS.includes(role) || !connection) return values;
    const check = validateChoice(connection, { label: 'connection profile' });
    if (!check.ok) return values;
    const usual = expandRoleChoices(role, values);
    if (usual.offline) return values;
    const key = choiceKey(check.value);
    const fallbacks = usual.choices.filter(choice => choiceKey(choice) !== key).slice(0, MAX_ROLE_FALLBACKS);
    if (role === 'story') return { ...values, narrator: check.value, narratorFallbacks: fallbacks };
    return { ...values, [role]: { primary: check.value, fallbacks } };
}

/** The Campaign Builder jobs a player can give their own model (plan 1.4). */
export const BUILDER_JOB_IDS = Object.freeze(['questions', 'world', 'cast', 'plot', 'opening', 'review']);
/** The jobs only a kamige has. They are saved once somebody chooses a model for them. */
export const KAMIGE_JOB_IDS = Object.freeze(['scenes', 'testimony', 'routes', 'script']);
const ALL_JOB_IDS = Object.freeze([...BUILDER_JOB_IDS, ...KAMIGE_JOB_IDS]);
export const BUILDER_MODES = Object.freeze(['one', 'several']);
/**
 * `values.builder` (plan 3.4): one model for every builder job or one per
 * job, and 'Let the model think while planning'. A missing choice means 'Same
 * as scenario prep model' for `primary` and 'Same as above' for a job.
 */
export const DEFAULT_BUILDER = Object.freeze({
    mode: 'one',
    primary: null,
    steps: Object.freeze(Object.fromEntries(BUILDER_JOB_IDS.map(job => [job, null]))),
    thinking: false,
});
const BUILDER_KEYS = new Set(Object.keys(DEFAULT_BUILDER));

function builderChoice(value, label) {
    if (value === null) return { ok: true, value: null };
    return validateChoice(value, { allowStory: true, label });
}

/**
 * Validates a whole or partial `builder` setting with closed keys.
 * Returns { ok: true, value } holding only the keys given, or { ok: false, code, message }.
 */
export function validateBuilderSettings(value) {
    const fail = message => ({ ok: false, code: 'bad_builder', message });
    if (!isPlainObject(value)) return fail('Invalid Campaign Builder model setting.');
    const extra = unknownKey(value, BUILDER_KEYS);
    if (extra) return fail(`Unknown field on the Campaign Builder setting: ${extra}.`);
    const out = {};
    if (value.mode !== undefined) {
        if (!BUILDER_MODES.includes(value.mode)) return fail('Choose one model or several models.');
        out.mode = value.mode;
    }
    if (value.thinking !== undefined) {
        if (typeof value.thinking !== 'boolean') return fail('The thinking switch is on or off.');
        out.thinking = value.thinking;
    }
    if (value.primary !== undefined) {
        const check = builderChoice(value.primary, 'Campaign Builder model');
        if (!check.ok) return fail(check.message);
        out.primary = check.value;
    }
    if (value.steps !== undefined) {
        if (!isPlainObject(value.steps)) return fail('Invalid Campaign Builder job models.');
        const job = unknownKey(value.steps, new Set(ALL_JOB_IDS));
        if (job) return fail(`Unknown Campaign Builder job: ${job}.`);
        out.steps = {};
        for (const [key, choice] of Object.entries(value.steps)) {
            const check = builderChoice(choice, `${key} model`);
            if (!check.ok) return fail(check.message);
            out.steps[key] = check.value;
        }
    }
    return { ok: true, value: out };
}

/** The full `builder` setting from anything saved: unknown or broken values read as their defaults. */
export function normaliseBuilderSettings(value) {
    const saved = isPlainObject(value) ? value : {};
    const choice = item => (item ? builderChoice(item).value ?? null : null);
    const steps = isPlainObject(saved.steps) ? saved.steps : {};
    return {
        mode: BUILDER_MODES.includes(saved.mode) ? saved.mode : DEFAULT_BUILDER.mode,
        primary: choice(saved.primary),
        steps: Object.fromEntries(ALL_JOB_IDS.map(job => [job, choice(steps[job])]).filter(([job, own]) => own || BUILDER_JOB_IDS.includes(job))),
        thinking: saved.thinking === true,
    };
}

/** A validated partial patch laid over the saved setting; jobs not named keep their choice. */
export function mergeBuilderSettings(saved, patch) {
    const current = normaliseBuilderSettings(saved);
    return normaliseBuilderSettings({ ...current, ...patch, steps: { ...current.steps, ...patch?.steps } });
}

/**
 * The connection the Campaign Builder chose for one job, or null for 'Same as
 * scenario prep model'. 'Same as Storyteller' reads the Storyteller model.
 * In 'several' mode a job with no choice of its own uses the one above.
 */
export function builderConnection(values, job = null) {
    const builder = normaliseBuilderSettings(values?.builder);
    const own = builder.mode === 'several' && ALL_JOB_IDS.includes(job) ? builder.steps[job] : null;
    const choice = own ?? builder.primary;
    if (choice?.kind !== 'story') return choice;
    const narrator = values?.narrator;
    return narrator?.kind === 'profile' && PROFILE_ID_PATTERN.test(narrator.profileId || '')
        ? { kind: 'profile', profileId: narrator.profileId }
        : { kind: 'active' };
}

/**
 * The routing values for one builder job: its chosen model pinned first for
 * the 'preparation' role, with the saved scenario prep chain behind it. Saved
 * settings are never changed; offline preview stays offline.
 */
export function withBuilderConnection(values, job = null) {
    const connection = builderConnection(values, job);
    return connection ? withRoleConnection('preparation', values, connection) : values;
}

/** The `Single user message` prompt post-processing mode. */
export const SINGLE_USER_MESSAGE = 'single';
/** What Boxes & Kitties runs a `Single user message` connection with. */
export const BK_PROMPT_PROCESSING = 'merge';

/**
 * The prompt post-processing a captured connection uses: a saved profile's
 * own setting, or the current chat connection's.
 */
export function promptProcessingOf(accountSettings, binding) {
    if (binding?.backend && binding.backend !== 'chat') return '';
    if (binding?.kind === 'profile') {
        const profiles = accountSettings?.extension_settings?.connectionManager?.profiles;
        const profile = Array.isArray(profiles) ? profiles.find(item => item?.id === binding.profileId) : null;
        const mode = profile?.['prompt-post-processing'];
        return typeof mode === 'string' ? mode : '';
    }
    if (binding?.kind === 'active') {
        const mode = accountSettings?.oai_settings?.custom_prompt_post_processing;
        return typeof mode === 'string' ? mode : '';
    }
    return '';
}

/**
 * The request override that keeps story rules in a system message. A
 * `Single user message` connection folds the system prompt into one user
 * turn, which breaks structured replies, so this call runs with Merge. The
 * saved profile keeps its own setting.
 */
export function promptProcessingOverride(mode) {
    return mode === SINGLE_USER_MESSAGE ? { custom_prompt_post_processing: BK_PROMPT_PROCESSING } : {};
}

function activeProfileIdOf(accountSettings) {
    const selected = accountSettings?.extension_settings?.connectionManager?.selectedProfile;
    return typeof selected === 'string' && PROFILE_ID_PATTERN.test(selected) ? selected : null;
}

function bindingFingerprint(binding) {
    if (!binding || typeof binding !== 'object') return '';
    if (typeof binding.fingerprint === 'string' && binding.fingerprint) return `fp:${binding.fingerprint}`;
    return `${binding.kind || ''}|${binding.profileId || ''}|${binding.backend || ''}|${binding.source || ''}|${binding.model || ''}`;
}

/**
 * Resolves a role's ordered candidate bindings once for a job snapshot.
 * Deduplicates successful bindings, including `{kind:'active'}` against its
 * underlying selected profile, so the exact same connection is never
 * attempted twice.
 */
export function resolveRoleCandidates(role, {
    values,
    accountSettings = {},
    isConfigured,
    capture,
    limitsOf,
    labelOf,
} = {}) {
    const { offline, choices } = expandRoleChoices(role, values);
    if (offline) {
        return { role, offline: true, candidates: [] };
    }
    const activeProfileId = activeProfileIdOf(accountSettings);
    const seenBindings = new Set();
    const candidates = [];

    for (let index = 0; index < choices.length; index += 1) {
        const choice = choices[index];
        const isFallback = index > 0;
        const canonicalChoice = choice.kind === 'active' && activeProfileId
            ? `profile:${activeProfileId}`
            : choiceKey(choice);

        if (seenBindings.has(canonicalChoice)) continue;

        // Only a working binding marks its connection as tried: a failed
        // lookup must not hide a distinct saved route to the same profile.
        if (typeof isConfigured === 'function' && !isConfigured(choice)) {
            candidates.push({
                role,
                choice,
                profileId: choice.kind === 'profile' ? choice.profileId : null,
                label: choice.kind === 'profile' ? `Saved connection (${choice.profileId})` : 'Current Neconyan connection',
                binding: null,
                limits: null,
                isFallback,
                unavailableReason: choice.kind === 'profile' ? 'profile_unavailable' : 'no_connection',
                unavailableDetail: choice.kind === 'profile' ? `the saved connection ${choice.profileId} is not set up` : 'no current connection is set up',
            });
            continue;
        }

        let binding = null;
        try {
            binding = capture(choice);
        } catch (error) {
            candidates.push({
                role,
                choice,
                profileId: choice.kind === 'profile' ? choice.profileId : null,
                label: choice.kind === 'profile' ? `Saved connection (${choice.profileId})` : 'Current Neconyan connection',
                binding: null,
                limits: null,
                isFallback,
                unavailableReason: choice.kind === 'profile' ? 'profile_unavailable' : 'no_connection',
                unavailableDetail: String(error?.message || ''),
            });
            continue;
        }

        const fp = bindingFingerprint(binding);
        if (fp && seenBindings.has(fp)) continue;
        seenBindings.add(canonicalChoice);
        if (fp) seenBindings.add(fp);

        const limits = typeof limitsOf === 'function' ? limitsOf(binding) : null;
        const label = typeof labelOf === 'function'
            ? labelOf(choice, binding)
            : (choice.kind === 'profile' ? choice.profileId : 'Current Neconyan connection');

        candidates.push({
            role,
            choice,
            profileId: choice.kind === 'profile' ? choice.profileId : null,
            label,
            binding,
            limits,
            isFallback,
            unavailableReason: null,
        });
    }

    return { role, offline: false, candidates };
}

/**
 * Compact, secret-free route notice emitted when a fallback serves a step or a
 * candidate is skipped. Safe to publish over SSE and store in job progress.
 */
export function buildRouteNotice({
    role = 'story',
    step = '',
    attempt = 1,
    totalAttempts = 1,
    reason = '',
    usedFallback = false,
    elapsedMs = 0,
    label = '',
    profileId = null,
} = {}) {
    return {
        role: ROLE_IDS.includes(role) ? role : 'story',
        step: String(step || '').slice(0, 64),
        attempt: Math.max(1, Math.floor(Number(attempt) || 1)),
        totalAttempts: Math.max(1, Math.floor(Number(totalAttempts) || 1)),
        reason: String(reason || '').slice(0, 48),
        usedFallback: Boolean(usedFallback),
        elapsedMs: Math.max(0, Math.round(Number(elapsedMs) || 0)),
        label: String(label || '').slice(0, 120),
        profileId: typeof profileId === 'string' && PROFILE_ID_PATTERN.test(profileId) ? profileId : null,
    };
}
