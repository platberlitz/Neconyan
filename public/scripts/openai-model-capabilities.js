import { getLinkApiRequestFormat } from './linkapi-utils.js';
import { stripModelBracketTags } from './chat-reasoning-capabilities.js';
import { resolveChatProtocolSource } from './custom-api-format.js';
import { capabilityRecordFromEntry, describeCapabilitySource, normaliseReportedParameters } from './model-capability-discovery.js';

const CLAUDE_RESTRICTED_SAMPLING = /(?:^|[/:])claude-(?:fable|opus-5|sonnet-5)(?:[-./:@]|$)/;
const GROK_RESTRICTED_SAMPLING = /(?:^|[/:])grok-(?:3-mini|4|code)(?:[-./:@]|$)/;

/**
 * The sampler names understood by the Chat Completions bridge. Keep this list
 * deliberately small: provider catalogues contain many unrelated request
 * fields and those must never become UI controls by accident.
 */
export const CHAT_COMPLETION_SAMPLER_KEYS = Object.freeze([
    'temperature',
    'top_p',
    'frequency_penalty',
    'presence_penalty',
    'top_k',
    'min_p',
    'top_a',
    'typical_p',
    'repetition_penalty',
    'seed',
]);

const SAMPLER_KEY_SET = new Set(CHAT_COMPLETION_SAMPLER_KEYS);

const SOURCE_DEFAULTS = Object.freeze({
    openai: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'seed'],
    azure_openai: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'seed'],
    openai_responses: ['temperature', 'top_p'],
    claude: ['temperature', 'top_p', 'top_k'],
    makersuite: ['temperature', 'top_p', 'top_k', 'seed'],
    vertexai: ['temperature', 'top_p', 'top_k', 'seed'],
    ai21: ['temperature', 'top_p'],
    minimax: ['temperature', 'top_p'],
    zai: ['temperature', 'top_p'],
    mistralai: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'seed'],
    openrouter: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'seed'],
    custom: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'seed'],
    cohere: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'top_k', 'seed'],
    perplexity: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'top_k'],
    groq: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'seed'],
    xai: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'seed'],
    aimlapi: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'seed'],
    pollinations: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'seed'],
    electronhub: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'top_k', 'seed'],
    chutes: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'top_k', 'min_p', 'repetition_penalty', 'seed'],
    nanogpt: ['temperature', 'top_p'],
    deepseek: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty'],
    siliconflow: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty'],
    fireworks: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty'],
    moonshot: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty'],
    workers_ai: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'top_k', 'repetition_penalty', 'seed'],
    cometapi: [],
});

const BASE_RANGES = Object.freeze({
    temperature: Object.freeze({ min: 0, max: 2, step: 0.01 }),
    top_p: Object.freeze({ min: 0, max: 1, step: 0.01 }),
    frequency_penalty: Object.freeze({ min: -2, max: 2, step: 0.01 }),
    presence_penalty: Object.freeze({ min: -2, max: 2, step: 0.01 }),
    top_k: Object.freeze({ min: 0, max: 500, step: 1 }),
    min_p: Object.freeze({ min: 0, max: 1, step: 0.001 }),
    top_a: Object.freeze({ min: 0, max: 1, step: 0.001 }),
    typical_p: Object.freeze({ min: 0, max: 1, step: 0.001 }),
    repetition_penalty: Object.freeze({ min: 1, max: 2, step: 0.01 }),
    seed: Object.freeze({ min: -1, max: 2147483647, step: 1 }),
});

const METADATA_WIDENABLE_KEYS = Object.freeze({
    openrouter: new Set(['top_k', 'min_p', 'top_a', 'repetition_penalty']),
    custom: new Set(['top_k', 'min_p', 'top_a', 'typical_p', 'repetition_penalty']),
    nanogpt: new Set(CHAT_COMPLETION_SAMPLER_KEYS),
    linkapi: new Set(['top_k', 'min_p', 'top_a', 'typical_p', 'repetition_penalty']),
});

const NANO_OPEN_WEIGHT_KEYS = Object.freeze([
    'temperature',
    'top_p',
    'frequency_penalty',
    'presence_penalty',
    'top_k',
    'min_p',
    'top_a',
    'typical_p',
    'repetition_penalty',
]);

function normalizedSource(source) {
    return String(source ?? '').trim().toLowerCase();
}

function normalizedModel(model) {
    return String(model ?? '').trim();
}

function uniqueKnownKeys(keys) {
    return [...new Set(keys)].filter(key => SAMPLER_KEY_SET.has(key));
}

/** Explicit lists replace the legacy header even if both lists are empty. */
export function getNanoGptSamplerRoute(route = {}) {
    const { nanogpt_allowed_providers: allowed = [], nanogpt_ignored_providers: ignored = [], nanogpt_provider: legacy = '' } = route;
    if (route.nanogpt_allowed_providers === undefined && route.nanogpt_ignored_providers === undefined) {
        if (typeof legacy !== 'string') return null;
        return { allowed: legacy.trim() ? [legacy] : [], ignored: [] };
    }
    for (const list of [allowed, ignored]) {
        if (!Array.isArray(list) || list.some(id => typeof id !== 'string' || !id.trim())) return null;
    }
    return { allowed: [...new Set(allowed)], ignored: [...new Set(ignored)] };
}

function samplerNames(value) {
    return Array.isArray(value) && value.every(name => typeof name === 'string') ? uniqueKnownKeys(value) : null;
}

// Keep invalid declarations and bounds explicitly invalid through JSON and a second pass.
function nanoDeclaration(raw) {
    const status = ['declared', 'partial', 'unknown'].includes(raw?.status) ? raw.status : null;
    const row = { status };
    if (status === 'declared' || Object.hasOwn(raw ?? {}, 'supported_parameters')) {
        row.supported_parameters = samplerNames(raw.supported_parameters);
    }
    const conditions = raw?.conditional_parameters;
    const conditional = uniqueKnownKeys(Array.isArray(conditions) ? conditions : Object.keys(conditions ?? {}));
    if (conditional.length) row.conditional_parameters = conditional;
    for (const key of CHAT_COMPLETION_SAMPLER_KEYS) {
        if (!Object.hasOwn(raw?.constraints ?? {}, key)) continue;
        const constraint = raw.constraints[key];
        if (!constraint || typeof constraint !== 'object' || Array.isArray(constraint)) {
            (row.constraints ??= {})[key] = null;
            continue;
        }
        const bounds = {};
        for (const end of ['minimum', 'maximum']) {
            if (Object.hasOwn(constraint, end)) bounds[end] = Number.isFinite(constraint[end]) ? constraint[end] : null;
        }
        if (Object.keys(bounds).length) (row.constraints ??= {})[key] = bounds;
    }
    return row;
}

function nanoSamplerFields(record, selected) {
    const result = {};
    if (Object.hasOwn(record, 'supported_parameters')) result.supported_parameters = samplerNames(record.supported_parameters);
    if (Object.hasOwn(record, 'open_weights')) result.open_weights = typeof record.open_weights === 'boolean' ? record.open_weights : null;
    if (!Object.hasOwn(record, 'sampling_parameters')) return result;

    const raw = record.sampling_parameters;
    const auto = nanoDeclaration(raw);
    if (raw?.scope !== 'automatic_routes') auto.status = null;
    auto.scope = 'automatic_routes';
    const providers = new Map();
    for (const row of Array.isArray(raw?.providers) ? raw.providers : []) {
        const id = row?.provider;
        if (typeof id !== 'string' || !id.trim() || (selected && !selected.has(id))) continue;
        // Two rows for the same public ID are ambiguous, even if one is valid.
        providers.set(id, { provider: id, ...(providers.has(id) ? { status: null } : nanoDeclaration(row)) });
    }
    if (providers.size) auto.providers = [...providers.values()];
    result.sampling_parameters = auto;
    return result;
}

/** Keep only sampler evidence for this exact active request. Never carry account or reasoning state into a job. */
export function getNanoGptSamplerSnapshot(model, metadata, route = {}) {
    if (!model || metadata?.source !== 'nanogpt' || metadata.model !== model) return null;
    const selection = getNanoGptSamplerRoute(route);
    if (!selection) return null;
    const selected = new Set(selection.allowed);
    for (const id of selection.ignored) selected.delete(id);
    return { source: 'nanogpt', model, ...nanoSamplerFields(metadata, selected) };
}

/**
 * Return a conservative representation of a model catalogue record.
 * The fingerprint is source/model-bound so a response from a previous
 * provider cannot silently widen another provider's controls.
 */
export function buildChatCompletionSamplerMetadata(source, model, record = {}) {
    const metadata = {
        source: String(source ?? ''),
        model: String(model ?? ''),
    };

    if (source === 'nanogpt') {
        Object.assign(metadata, nanoSamplerFields(record ?? {}));
        if (Object.hasOwn(record ?? {}, 'reasoning_efforts')) {
            metadata.reasoning_efforts = Array.isArray(record.reasoning_efforts)
                ? [...record.reasoning_efforts] : record.reasoning_efforts;
        }
        return metadata;
    }

    if (source === 'custom') {
        // An endpoint that reports nothing, or an empty list, keeps the standard controls.
        const reported = capabilityRecordFromEntry(record);
        const parameters = reported?.samplers.parameters ?? normaliseReportedParameters(record?.supported_parameters);
        if (parameters) metadata.supported_parameters = [...parameters];
        if (Object.hasOwn(record ?? {}, 'open_weights')) metadata.open_weights = record.open_weights;
        if (reported && (Array.isArray(reported.reasoning.efforts) || typeof reported.reasoning.mandatory === 'boolean')) {
            metadata.reported_reasoning = {
                efforts: Array.isArray(reported.reasoning.efforts) ? [...reported.reasoning.efforts] : null,
                mandatory: reported.reasoning.mandatory,
                source: reported.reasoning.source,
            };
        }
        if (reported) metadata.capability_sources = describeCapabilitySource(reported);
        return metadata;
    }

    if (Object.hasOwn(record ?? {}, 'supported_parameters')) {
        metadata.supported_parameters = Array.isArray(record.supported_parameters)
            ? [...record.supported_parameters] : record.supported_parameters;
    }

    if (Object.hasOwn(record ?? {}, 'open_weights')) {
        metadata.open_weights = record.open_weights;
    }

    if (source === 'openrouter' && Object.hasOwn(record ?? {}, 'reasoning')) {
        const reasoning = record.reasoning;
        if (reasoning && typeof reasoning === 'object' && !Array.isArray(reasoning)) {
            metadata.reasoning = {};
            for (const key of ['supported_efforts', 'mandatory']) {
                if (Object.hasOwn(reasoning, key)) metadata.reasoning[key] = structuredClone(reasoning[key]);
            }
        } else {
            metadata.reasoning = structuredClone(reasoning);
        }
    }

    return metadata;
}

function readMatchingMetadata(source, model, metadata, route) {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
        return { state: 'missing' };
    }

    // Exact string equality is intentional. A stale fingerprint is safer than
    // guessing that a provider-normalized model id is the same model.
    if (metadata.source !== source || metadata.model !== model) {
        return { state: 'stale' };
    }

    if (source === 'nanogpt' && Object.hasOwn(metadata, 'sampling_parameters')) {
        const snapshot = getNanoGptSamplerSnapshot(model, metadata, route);
        return snapshot ? { state: 'valid', snapshot } : { state: 'malformed' };
    }

    const hasSupportedParameters = Object.hasOwn(metadata, 'supported_parameters');
    if (hasSupportedParameters && !Array.isArray(metadata.supported_parameters)) {
        return { state: 'malformed' };
    }

    if (hasSupportedParameters && metadata.supported_parameters.some(parameter => typeof parameter !== 'string')) {
        return { state: 'malformed' };
    }

    if (Object.hasOwn(metadata, 'open_weights') && typeof metadata.open_weights !== 'boolean') {
        return { state: 'malformed' };
    }

    return {
        state: 'valid',
        hasSupportedParameters,
        supportedParameters: hasSupportedParameters ? uniqueKnownKeys(metadata.supported_parameters) : null,
        openWeights: metadata.open_weights,
    };
}

function nanoGptFamilySamplers(model) {
    if (/(?:^|[/:])(?:gpt-(?!oss(?:[-./:]|$))|chatgpt-|o[134](?:[-./:]|$))/i.test(model)) {
        return ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty'];
    }
    if (/(?:^|[/:])(?:claude|gemini)(?:[-./:]|$)/i.test(model)) {
        return ['temperature', 'top_p', 'top_k'];
    }
    if (/(?:^|[/:])(?:grok|kimi)(?:[-./:]|$)/i.test(model)) {
        return ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty'];
    }
    if (/(?:^|[/:])glm(?:[-./:]|$)/i.test(model)) return ['temperature', 'top_p'];
    return null;
}

function isCanonicalNanoOpenWeightModel(model) {
    const id = normalizedModel(model).toLowerCase();
    // NanoGPT exposes these OpenAI ids directly and through its TEE aliases.
    return /(?:^|\/)openai\/gpt-oss-(?:20b|120b)(?:$|[-_:]tee$)/i.test(id);
}

/**
 * How a Claude model treats sampling: 'none' refuses every sampler, 'one' takes temperature or
 * top P but not both, and neither while thinking. Null keeps the ordinary controls.
 */
export function claudeSamplingRule(model) {
    const id = stripModelBracketTags(model).toLowerCase();
    if (CLAUDE_RESTRICTED_SAMPLING.test(id) || /(?:^|[/:])claude-mythos(?:[-./:@]|$)/.test(id)) return 'none';
    const match = /(?:^|[/:])claude-([a-z]+)-(\d{1,2})(?!\d)(?:[-.](\d{1,2})(?!\d))?/.exec(id);
    if (!match || match[1] === 'v' || match[1] === 'instant') return null;
    const major = Number(match[2]);
    const minor = Number(match[3] ?? 0);
    if (major > 4 || (major === 4 && minor >= 7)) return 'none';
    return major === 4 && (minor >= 5 || (minor === 1 && match[1] === 'opus')) ? 'one' : null;
}

/** GPT models that never take samplers ('none'), or take them only with reasoning off ('gated'). */
function gptSamplingRule(id) {
    const match = /(?:^|[/:])gpt-(\d+)(?:\.(\d+))?(?:-([a-z]+))?(?:[-./:@]|$)/.exec(id);
    if (!match || id.includes('chat-latest')) return null;
    const major = Number(match[1]);
    const minor = Number(match[2] ?? 0);
    const name = match[3] ?? '';
    if (major > 6 || (major === 6 && minor >= 3)) return 'none';
    if (major === 6) {
        if (name === 'astra' || (name === 'sol' && minor > 0)) return 'none';
        return minor === 2 || (minor === 0 && ['sol', 'luna'].includes(name)) || (minor === 1 && name === 'terra') ? 'gated' : null;
    }
    return null;
}

/** Gemini models whose documentation says temperature, top P and top K are ignored or refused. */
export function geminiIgnoresSampling(model) {
    const id = stripModelBracketTags(model).toLowerCase();
    if (/(?:^|[/:])gemini-(?:helium|flash|pro)(?:[-./:]|$)/.test(id)) return true;
    const match = /(?:^|[/:])gemini-(\d+)(?:\.(\d+))?(?:-([a-z]+))?/.exec(id);
    if (!match) return false;
    return Number(match[1]) > 3 || (match[1] === '3' && Number(match[2] ?? 0) >= 5 && match[3] === 'flash');
}

/** The effort this request will carry: null when it is off, automatic or not sent at all. */
function activeReasoningEffort(source, route) {
    const effort = String(route?.reasoning_effort ?? '').trim().toLowerCase();
    if (!effort || effort === 'auto') return null;
    if (source === 'custom' && typeof route.custom_reasoning_param_name === 'string' && !route.custom_reasoning_param_name.trim()) return null;
    return effort;
}

const OPENAI_REFUSED_SAMPLERS = Object.freeze(['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'top_k', 'min_p', 'top_a', 'typical_p', 'repetition_penalty']);

function modelRestrictedKeys(source, model, format, effort) {
    const normalized = stripModelBracketTags(model).toLowerCase();
    const restrictions = new Set();

    const claudeRule = claudeSamplingRule(normalized);
    if (claudeRule === 'none') {
        CHAT_COMPLETION_SAMPLER_KEYS.forEach(key => restrictions.add(key));
    } else if (claudeRule === 'one' && takesOneClaudeSampler(source, format) && effort && effort !== 'none') {
        for (const key of ['temperature', 'top_p', 'top_k']) restrictions.add(key);
    }

    if (isKimiK3Model(normalized)
        || (source === 'moonshot' && /(?:^|[/:])kimi-k2\.5(?:[-./:]|$)/.test(normalized))) {
        for (const key of ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty']) {
            restrictions.add(key);
        }
    }

    if (GROK_RESTRICTED_SAMPLING.test(normalized)) {
        restrictions.add('frequency_penalty');
        restrictions.add('presence_penalty');
    }

    const gptRule = gptSamplingRule(normalized);
    if (/(?:^|[/:])(?:o1|o3|o4)(?:[-./:]|$)/.test(normalized) || gptRule === 'none' || (gptRule === 'gated' && effort !== 'none')) {
        for (const key of OPENAI_REFUSED_SAMPLERS) {
            restrictions.add(key);
        }
    }

    if (/(?:^|[/:])gpt-5\.\d/.test(normalized) && !normalized.includes('chat-latest')) {
        for (const key of ['frequency_penalty', 'presence_penalty', 'top_k', 'min_p', 'top_a', 'typical_p', 'repetition_penalty']) {
            restrictions.add(key);
        }
        // Temperature and top P come back only with reasoning off. Automatic keeps them, because some of these models default to off.
        if (effort && effort !== 'none') {
            restrictions.add('temperature');
            restrictions.add('top_p');
        }
    } else if (/(?:^|[/:])gpt-5(?:[-./:]|$)/.test(normalized) && !normalized.includes('chat-latest')) {
        for (const key of OPENAI_REFUSED_SAMPLERS) {
            restrictions.add(key);
        }
    }

    if ((['makersuite', 'vertexai'].includes(source) || (source === 'linkapi' && format === 'google'))
        && geminiIgnoresSampling(normalized)) {
        for (const key of ['temperature', 'top_p', 'top_k']) {
            restrictions.add(key);
        }
    }

    return restrictions;
}

/** Routes that hand sampling to Anthropic unchanged. Marketplaces such as OpenRouter resolve the pair themselves. */
function takesOneClaudeSampler(source, format) {
    return ['claude', 'custom'].includes(source) || (source === 'linkapi' && format === 'anthropic');
}

function linkApiDefaults(model) {
    switch (getLinkApiRequestFormat(model)) {
        case 'anthropic': return ['temperature', 'top_p', 'top_k'];
        case 'google': return ['temperature', 'top_p', 'top_k', 'seed'];
        default: return ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'seed'];
    }
}

const SAMPLER_OFF = Object.freeze({ seed: -1, top_k: 0 });

// Use the local step grid without losing a whole step to e.g. 0.29 * 100.
function inwardBound(value, scale, round) {
    const nearest = Math.round(value * scale) / scale;
    return nearest === value ? nearest : round(value * scale) / scale;
}

function nanoSamplerRange(key, declarations) {
    const base = BASE_RANGES[key];
    const off = SAMPLER_OFF[key];
    let min = off === undefined ? base.min : off + base.step;
    let max = base.max;
    for (const row of declarations) {
        const bounds = row?.constraints?.[key];
        if (bounds === undefined) continue;
        if (bounds === null || bounds.minimum === null || bounds.maximum === null) return null;
        min = Math.max(min, bounds.minimum ?? min);
        max = Math.min(max, bounds.maximum ?? max);
    }
    const scale = 1 / base.step;
    min = inwardBound(min, scale, Math.ceil);
    max = inwardBound(max, scale, Math.floor);
    if (min > max) return null;
    const range = { min: off ?? min, max, step: base.step };
    if (off !== undefined && min > off + base.step) range.activeMin = min;
    return range;
}

/** Resolve each selected route separately. Missing rows remain candidates. */
function nanoSamplerDecision(snapshot, route) {
    const auto = snapshot.sampling_parameters;
    const { allowed, ignored } = getNanoGptSamplerRoute(route);
    const automatic = !allowed.length && !ignored.length;
    const byId = new Map(auto.providers?.map(row => [row.provider, row]));
    const rows = automatic ? [auto] : allowed.length
        ? allowed.filter(id => !ignored.includes(id)).map(id => byId.get(id))
        : [undefined]; // An ignore list alone never identifies the host.
    const ranges = {};
    const conditional = [];
    const malformed = rows.some(row => row && (row.status === null || (row.status === 'declared' && !row.supported_parameters)));
    const uncertain = rows.some(row => row?.status !== 'declared');
    if (!rows.length || malformed) return { ranges, conditional, uncertain, malformed };

    for (const key of CHAT_COMPLETION_SAMPLER_KEYS) {
        const applicable = [...rows];
        const eligible = rows.every(row => {
            if (row?.supported_parameters?.includes(key)) return true;
            if (row?.status === 'declared') return false;
            if (automatic && snapshot.supported_parameters?.includes(key)) return true;
            if (!SOURCE_DEFAULTS.nanogpt.includes(key)) return false;
            if (!automatic && auto.status === 'declared') {
                // A positive on the selected row supersedes Auto. Only fallback
                // keys inherit a complete Auto declaration and its limits.
                if (!auto.supported_parameters?.includes(key)) return false;
                applicable.push(auto);
            }
            return true;
        });
        if (!eligible) continue;
        const range = nanoSamplerRange(key, applicable);
        if (!range) continue;
        ranges[key] = range;
        if (applicable.some(row => row?.conditional_parameters?.includes(key))) conditional.push(key);
    }
    return { ranges, conditional, uncertain, malformed };
}

/** Project a NanoGPT setting onto the displayed grid. Off stays selectable. */
export function projectChatCompletionSamplerValue(key, rawValue, range) {
    if (!range || (typeof rawValue !== 'number' && !(typeof rawValue === 'string' && rawValue.trim()))) return undefined;
    const value = Number(rawValue);
    if (!Number.isFinite(value)) return undefined;
    const off = SAMPLER_OFF[key];
    if (off !== undefined && value <= off) return off;
    const scale = 1 / range.step;
    const rounded = Math.round(value * scale) / scale;
    return Math.min(range.max, Math.max(range.activeMin ?? range.min, rounded));
}

/**
 * Resolve one capability result for both the UI and request filtering.
 * @param {{source?: string, model?: string, metadata?: object, route?: object}} options
 */
export function getChatCompletionSamplerCapabilities({ source = '', model = '', metadata = null, route = {} } = {}) {
    // A Custom connection takes the rules of the API format it speaks; its catalogue stays filed under 'custom'.
    const savedSourceId = normalizedSource(source);
    const sourceId = resolveChatProtocolSource(savedSourceId, route?.custom_api_format);
    const modelId = normalizedModel(model);
    const format = sourceId === 'linkapi' ? getLinkApiRequestFormat(modelId) : null;
    let supported = sourceId === 'linkapi' ? linkApiDefaults(modelId) : (SOURCE_DEFAULTS[sourceId] ?? ['temperature', 'top_p']);
    const matchingMetadata = readMatchingMetadata(source, model, metadata, route);
    const decision = matchingMetadata.snapshot ? nanoSamplerDecision(matchingMetadata.snapshot, route) : null;
    const nanoFamily = sourceId === 'nanogpt' ? nanoGptFamilySamplers(modelId) : null;
    if (sourceId === 'nanogpt') {
        supported = nanoFamily ?? (isCanonicalNanoOpenWeightModel(modelId)
            || (matchingMetadata.state === 'valid' && matchingMetadata.openWeights === true)
            ? NANO_OPEN_WEIGHT_KEYS : SOURCE_DEFAULTS.nanogpt);
    }

    if (decision) {
        supported = Object.keys(decision.ranges);
    } else if (matchingMetadata.state === 'valid') {
        if (matchingMetadata.hasSupportedParameters) {
            const reported = new Set(matchingMetadata.supportedParameters);
            const widenable = sourceId === 'linkapi' && format !== 'openai'
                ? new Set()
                : (METADATA_WIDENABLE_KEYS[sourceId] ?? new Set());
            supported = supported.filter(key => reported.has(key));
            for (const key of matchingMetadata.supportedParameters) {
                if (widenable.has(key) && !supported.includes(key)) {
                    supported.push(key);
                }
            }
        }
    } else if (matchingMetadata.state === 'malformed') {
        supported = [];
    }

    // A broad transport must not turn known proprietary NanoGPT models into
    // open-weight models, even if a catalogue record is wrong.
    if (nanoFamily) {
        supported = supported.filter(key => nanoFamily.includes(key) || key === 'seed');
    }

    const restricted = modelRestrictedKeys(sourceId, modelId, format, activeReasoningEffort(sourceId, route));
    supported = uniqueKnownKeys(supported).filter(key => !restricted.has(key));

    const exclusive = supported.includes('temperature') && supported.includes('top_p')
        && claudeSamplingRule(modelId) === 'one' && takesOneClaudeSampler(sourceId, format);

    const ranges = Object.fromEntries(supported.map(key => [key, decision?.ranges[key] ?? { ...BASE_RANGES[key] }]));
    if (sourceId === 'cohere') {
        if (ranges.top_p) ranges.top_p = { min: 0.01, max: 0.99, step: 0.01 };
        for (const key of ['frequency_penalty', 'presence_penalty']) {
            if (ranges[key]) ranges[key] = { min: 0, max: 1, step: 0.01 };
        }
    }
    if (sourceId === 'workers_ai') {
        if (ranges.top_k) ranges.top_k = { min: 0, max: 50, step: 1 };
        if (ranges.top_p) ranges.top_p = { min: 0.001, max: 1, step: 0.001 };
    }
    if (ranges.temperature && ['claude', 'cohere', 'minimax', 'moonshot', 'zai'].includes(sourceId)) {
        ranges.temperature = { ...ranges.temperature, max: 1 };
    }
    if (ranges.temperature && sourceId === 'mistralai') {
        ranges.temperature = { ...ranges.temperature, max: 1.5 };
    }
    if (ranges.temperature && sourceId === 'linkapi' && format !== 'openai') {
        ranges.temperature = { ...ranges.temperature, max: 1 };
    }
    if (ranges.temperature && ['makersuite', 'vertexai'].includes(sourceId)
        && /(?:vision|ultra|gemma)/.test(modelId.toLowerCase())) {
        ranges.temperature = { ...ranges.temperature, max: 1 };
    }

    return {
        source: sourceId,
        model: modelId,
        format,
        supported: Object.freeze(supported),
        supportedParameters: Object.freeze(new Set(supported)),
        ranges: Object.freeze(ranges),
        temperatureOrTopP: exclusive,
        uncertain: decision?.uncertain ?? false,
        conditional: Object.freeze(supported.filter(key => decision?.conditional.includes(key))),
        metadataState: decision?.malformed ? 'malformed' : matchingMetadata.state,
        metadata: matchingMetadata.snapshot ?? (matchingMetadata.state === 'valid' ? {
            source: metadata.source,
            model: metadata.model,
            ...(matchingMetadata.hasSupportedParameters ? { supported_parameters: [...matchingMetadata.supportedParameters] } : {}),
            ...(matchingMetadata.openWeights !== undefined ? { open_weights: matchingMetadata.openWeights } : {}),
        } : null),
    };
}

/**
 * Filter a request in place after provider-specific fields have been assembled.
 * Values are clamped on the outbound copy; saved UI settings are untouched.
 */
export function filterChatCompletionSamplingParameters(requestBody, { source, model, metadata = requestBody?.model_sampler_metadata, stripMetadata = true } = {}) {
    if (!requestBody || typeof requestBody !== 'object') {
        return requestBody;
    }

    const sourceId = source ?? requestBody.chat_completion_source;
    const modelId = model ?? requestBody.model;
    const capabilities = getChatCompletionSamplerCapabilities({ source: sourceId, model: modelId, metadata, route: requestBody });

    for (const key of CHAT_COMPLETION_SAMPLER_KEYS) {
        if (!capabilities.supportedParameters.has(key)) {
            delete requestBody[key];
            continue;
        }

        const rawValue = requestBody[key];
        if (capabilities.source === 'nanogpt') {
            const projected = projectChatCompletionSamplerValue(key, rawValue, capabilities.ranges[key]);
            if (!Object.hasOwn(requestBody, key) || projected === undefined || projected === SAMPLER_OFF[key]) {
                delete requestBody[key];
            } else {
                requestBody[key] = projected;
            }
            continue;
        }
        const value = Number(rawValue);
        if (!Object.hasOwn(requestBody, key) || rawValue === null || rawValue === '' || typeof rawValue === 'boolean' || !Number.isFinite(value)) {
            delete requestBody[key];
            continue;
        }

        const range = capabilities.ranges[key];
        if (range) {
            requestBody[key] = Math.min(range.max, Math.max(range.min, value));
        }
    }

    if (capabilities.temperatureOrTopP && Object.hasOwn(requestBody, 'temperature') && Object.hasOwn(requestBody, 'top_p')) {
        delete requestBody[requestBody.claude_disable_temperature ? 'temperature' : 'top_p'];
    }

    // Never let internal catalogue state reach an upstream provider.
    if (stripMetadata) {
        delete requestBody.model_sampler_metadata;
    } else if (sourceId === 'nanogpt') {
        const snapshot = capabilities.metadata ?? getNanoGptSamplerSnapshot(modelId, metadata, requestBody);
        if (snapshot) {
            if (Object.hasOwn(metadata, 'reasoning_efforts')) snapshot.reasoning_efforts = structuredClone(metadata.reasoning_efforts);
            requestBody.model_sampler_metadata = snapshot;
        } else {
            delete requestBody.model_sampler_metadata;
        }
    }
    return requestBody;
}

/**
 * Removes request parameters that are unsupported by the selected Claude model.
 *
 * @param {Record<string, any>} generateData Chat Completion request data
 * @param {object} [options] Constraint options
 * @param {boolean} [options.preserveReasoning=false] Keep reasoning fields for native Claude handlers
 * @returns {Record<string, any>} The request data
 */
export function applyClaudeModelParameterConstraints(generateData, { preserveReasoning = false } = {}) {
    const model = stripModelBracketTags(generateData?.model).toLowerCase();

    if (!CLAUDE_RESTRICTED_SAMPLING.test(model)) {
        return generateData;
    }

    for (const key of CHAT_COMPLETION_SAMPLER_KEYS) {
        delete generateData[key];
    }
    if (!preserveReasoning) {
        delete generateData.reasoning_effort;
        delete generateData.custom_reasoning_param_name;
    }

    return generateData;
}

/**
 * Removes penalty samplers that Grok reasoning models reject.
 *
 * @param {Record<string, any>} generateData Chat Completion request data
 * @returns {Record<string, any>} The request data
 */
export function applyGrokModelParameterConstraints(generateData) {
    const model = stripModelBracketTags(generateData?.model).toLowerCase();

    if (!GROK_RESTRICTED_SAMPLING.test(model)) {
        return generateData;
    }

    delete generateData.frequency_penalty;
    delete generateData.presence_penalty;

    return generateData;
}

/**
 * Checks whether a Z.AI model accepts the top-level `reasoning_effort` parameter.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether the model accepts a reasoning effort
 */
export function zaiSupportsReasoningEffort(model) {
    const normalizedModel = stripModelBracketTags(model).toLowerCase();
    const version = normalizedModel.match(/(?:^|[/:])glm-(\d+)(?:\.(\d+))?/);

    if (!version) {
        return false;
    }

    const major = Number(version[1]);
    const minor = Number(version[2] ?? 0);

    return major > 5 || (major === 5 && minor >= 2);
}

/**
 * Checks whether a model ID targets Kimi K3 or K3.1 Pro, including provider-prefixed IDs.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether the model is Kimi K3 or K3.1 Pro
 */
export function isKimiK3Model(model) {
    // Ignore bracketed routing labels for detection only; requests retain the original ID.
    const normalizedModel = stripModelBracketTags(model).toLowerCase();
    return /(?:^|[/:])kimi-k3(?:\.1(?:-pro)?)?(?:[-/:@]|$)/.test(normalizedModel);
}

/**
 * Removes request parameters fixed by the Kimi K3 and K3.1 Pro APIs.
 *
 * @param {Record<string, any>} generateData Chat Completion request data
 * @returns {Record<string, any>} The request data
 */
export function applyKimiK3ModelParameterConstraints(generateData) {
    if (!isKimiK3Model(generateData?.model)) {
        return generateData;
    }

    delete generateData.temperature;
    delete generateData.top_p;
    delete generateData.frequency_penalty;
    delete generateData.presence_penalty;
    delete generateData.n;
    delete generateData.thinking;

    return generateData;
}
