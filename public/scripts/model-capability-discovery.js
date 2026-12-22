// Neconyan: one normalised record of what a model accepts, read from whatever an
// OpenAI-compatible endpoint reports about it (the /models list itself, a detailed
// list, LiteLLM model info, llama.cpp props or Ollama show). Kept dependency-free
// and DOM-free so the browser, the server and extensions can all import it.
//
// null always means 'the endpoint did not report this'. It never means 'nothing
// is accepted': an empty effort list is only written when the endpoint says so.

export const CAPABILITY_RECORD_KEY = 'neconyan_capabilities';
export const CAPABILITY_RECORD_VERSION = 1;
export const CAPABILITY_EFFORT_ORDER = Object.freeze(['none', 'min', 'low', 'medium', 'high', 'xhigh', 'max']);
export const CAPABILITY_SOURCES = Object.freeze(['models-list', 'models-list-detailed', 'litellm-model-info', 'litellm-model-group-info', 'llamacpp-props', 'ollama-show']);

/**
 * What background work (connection profiles, Agents, server jobs) does when the
 * saved Reasoning Effort is not one the endpoint reports for the model.
 * 'step-down' sends the nearest reported level instead; 'refuse' keeps the request
 * as it is so the usual 'not available' error applies. Interactive chat always refuses.
 */
export const BACKGROUND_REASONING_EFFORT_POLICY = 'step-down';

const EFFORT_ALIASES = Object.freeze({ minimal: 'min' });

/**
 * @typedef {'models-list'|'models-list-detailed'|'litellm-model-info'|'litellm-model-group-info'|'llamacpp-props'|'ollama-show'} CapabilitySource
 * @typedef {{
 *   version: 1,
 *   id: string,
 *   reasoning: { efforts: string[]|null, mandatory: boolean|null, defaultEffort: string|null, unrecognised: string[], source: CapabilitySource|null },
 *   samplers: { parameters: string[]|null, source: CapabilitySource|null },
 *   fetchedAt: number,
 * }} ModelCapabilityRecord
 * @typedef {{
 *   source: CapabilitySource,
 *   reasoning: { efforts: string[]|null, mandatory: boolean|null, defaultEffort: string|null, unrecognised: string[] },
 *   samplers: { parameters: string[]|null },
 * }} CapabilityPartial
 */

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function canonicalEffort(value) {
    if (typeof value !== 'string') return null;
    const lower = value.trim().toLowerCase();
    return EFFORT_ALIASES[lower] ?? lower;
}

function knownEffort(value) {
    const effort = canonicalEffort(value);
    return CAPABILITY_EFFORT_ORDER.includes(effort) ? effort : null;
}

/**
 * @param {unknown} values
 * @returns {{ efforts: string[]|null, unrecognised: string[], mandatory: boolean|null }}
 */
export function normaliseReportedEfforts(values) {
    const result = { efforts: null, unrecognised: [], mandatory: null };
    if (!Array.isArray(values)) return result;
    const found = new Set();
    const unrecognised = new Set();
    let hasTrue = false;
    let hasFalse = false;
    for (const value of values) {
        if (value === true) hasTrue = true;
        else if (value === false) hasFalse = true;
        else if (typeof value === 'string' && value.trim()) {
            const effort = knownEffort(value);
            if (effort) found.add(effort);
            else unrecognised.add(value.trim().toLowerCase());
        }
    }
    result.unrecognised = [...unrecognised];
    if (found.size) {
        result.efforts = CAPABILITY_EFFORT_ORDER.filter(effort => found.has(effort));
        return result;
    }
    if (unrecognised.size) return result;
    if (hasFalse && !hasTrue) result.efforts = [];
    else if (hasTrue && !hasFalse) result.mandatory = true;
    return result;
}

/**
 * @param {unknown} values
 * @returns {string[]|null} Lower-case unique names, or null when nothing usable was reported.
 */
export function normaliseReportedParameters(values) {
    if (!Array.isArray(values)) return null;
    const names = [...new Set(values
        .filter(value => typeof value === 'string')
        .map(value => value.trim().toLowerCase())
        .filter(Boolean))];
    return names.length ? names : null;
}

function emptyPartial(source) {
    return {
        source,
        reasoning: { efforts: null, mandatory: null, defaultEffort: null, unrecognised: [] },
        samplers: { parameters: null },
    };
}

function entryReportsReasoning(entry) {
    if (!isPlainObject(entry)) return false;
    if (isPlainObject(entry.reasoning) && Array.isArray(entry.reasoning.supported_efforts)) return true;
    if (Array.isArray(entry.reasoning_efforts)) return true;
    if (typeof entry.capabilities?.reasoning === 'boolean') return true;
    const parameters = normaliseReportedParameters(entry.supported_parameters);
    return Boolean(parameters?.includes('reasoning') || parameters?.includes('reasoning_effort'));
}

/**
 * Whether any entry of a /models answer carries capability fields.
 * @param {unknown} models
 * @returns {{ samplers: boolean, reasoning: boolean }}
 */
export function listReportsCapabilities(models) {
    const entries = Array.isArray(models) ? models.filter(isPlainObject) : [];
    return {
        samplers: entries.some(entry => normaliseReportedParameters(entry.supported_parameters) !== null),
        reasoning: entries.some(entryReportsReasoning),
    };
}

/**
 * Reads one /models entry in the OpenRouter shape or the NanoGPT shape.
 * @param {unknown} entry
 * @param {{ listReportsReasoning?: boolean, source?: CapabilitySource }} [options]
 * @returns {CapabilityPartial}
 */
export function readModelListEntry(entry, { listReportsReasoning = false, source = 'models-list' } = {}) {
    const partial = emptyPartial(source);
    if (!isPlainObject(entry)) return partial;
    const parameters = normaliseReportedParameters(entry.supported_parameters);
    partial.samplers.parameters = parameters;

    const reasoning = isPlainObject(entry.reasoning) ? entry.reasoning : null;
    const reported = Array.isArray(reasoning?.supported_efforts) ? reasoning.supported_efforts : entry.reasoning_efforts;
    const normalised = normaliseReportedEfforts(reported);
    partial.reasoning.efforts = normalised.efforts;
    partial.reasoning.unrecognised = normalised.unrecognised;
    partial.reasoning.mandatory = typeof reasoning?.mandatory === 'boolean' ? reasoning.mandatory : normalised.mandatory;
    partial.reasoning.defaultEffort = knownEffort(reasoning?.default_effort);

    if (partial.reasoning.efforts === null) {
        if (entry.capabilities?.reasoning === false) {
            partial.reasoning.efforts = [];
        } else if (listReportsReasoning && parameters && !parameters.includes('reasoning') && !parameters.includes('reasoning_effort')) {
            partial.reasoning.efforts = [];
        }
    }
    return partial;
}

function entriesOf(json) {
    return Array.isArray(json?.data) ? json.data.filter(isPlainObject) : [];
}

/**
 * LiteLLM GET /model/info: { data: [{ model_name, model_info }] }.
 * @param {unknown} json
 * @returns {Map<string, CapabilityPartial>}
 */
export function readLiteLlmModelInfo(json) {
    const records = new Map();
    for (const entry of entriesOf(json)) {
        const id = typeof entry.model_name === 'string' ? entry.model_name : '';
        if (!id || records.has(id)) continue;
        const info = isPlainObject(entry.model_info) ? entry.model_info : {};
        const partial = emptyPartial('litellm-model-info');
        partial.samplers.parameters = normaliseReportedParameters(info.supported_openai_params);
        const normalised = normaliseReportedEfforts(info.reasoning_effort_levels ?? info.supported_reasoning_efforts);
        partial.reasoning.efforts = normalised.efforts;
        partial.reasoning.unrecognised = normalised.unrecognised;
        partial.reasoning.mandatory = normalised.mandatory;
        if (partial.reasoning.efforts === null && info.supports_reasoning === false) partial.reasoning.efforts = [];
        records.set(id, partial);
    }
    return records;
}

/**
 * LiteLLM GET /model_group/info: { data: [{ model_group | model_name, supported_reasoning_efforts }] }.
 * supports_reasoning: false is not trusted here: this route reports 'unknown' as false.
 * @param {unknown} json
 * @returns {Map<string, CapabilityPartial>}
 */
export function readLiteLlmModelGroupInfo(json) {
    const records = new Map();
    for (const entry of entriesOf(json)) {
        const id = typeof entry.model_group === 'string' ? entry.model_group
            : typeof entry.model_name === 'string' ? entry.model_name : '';
        if (!id || records.has(id)) continue;
        const partial = emptyPartial('litellm-model-group-info');
        partial.samplers.parameters = normaliseReportedParameters(entry.supported_openai_params);
        const normalised = normaliseReportedEfforts(entry.supported_reasoning_efforts);
        partial.reasoning.efforts = normalised.efforts;
        partial.reasoning.unrecognised = normalised.unrecognised;
        records.set(id, partial);
    }
    return records;
}

/**
 * llama.cpp GET /props. The sampler chain it reports is an order, not the accepted
 * request fields, so samplers stay unreported.
 * @param {unknown} json
 * @returns {CapabilityPartial}
 */
export function readLlamaCppProps(json) {
    const partial = emptyPartial('llamacpp-props');
    const normalised = normaliseReportedEfforts(json?.chat_template_caps?.reasoning_effort_levels);
    partial.reasoning.efforts = normalised.efforts;
    partial.reasoning.unrecognised = normalised.unrecognised;
    return partial;
}

/**
 * Ollama POST /api/show.
 * @param {unknown} json
 * @returns {CapabilityPartial}
 */
export function readOllamaShow(json) {
    const partial = emptyPartial('ollama-show');
    const thinking = isPlainObject(json?.thinking) ? json.thinking : null;
    const normalised = normaliseReportedEfforts(thinking?.values);
    partial.reasoning.efforts = normalised.efforts;
    partial.reasoning.unrecognised = normalised.unrecognised;
    partial.reasoning.mandatory = normalised.mandatory;
    partial.reasoning.defaultEffort = knownEffort(thinking?.default);
    return partial;
}

/**
 * For each fact the first non-null value wins, in the order the partials are given.
 * @param {string} id
 * @param {Array<CapabilityPartial|null|undefined>} partials
 * @param {number} [fetchedAt]
 * @returns {ModelCapabilityRecord}
 */
export function mergeCapabilityRecords(id, partials, fetchedAt = Date.now()) {
    const record = {
        version: CAPABILITY_RECORD_VERSION,
        id: String(id ?? ''),
        reasoning: { efforts: null, mandatory: null, defaultEffort: null, unrecognised: [], source: null },
        samplers: { parameters: null, source: null },
        fetchedAt: Number(fetchedAt) || 0,
    };
    for (const partial of partials ?? []) {
        if (!isPlainObject(partial) || !CAPABILITY_SOURCES.includes(partial.source)) continue;
        const reasoning = partial.reasoning ?? {};
        if (record.reasoning.efforts === null && Array.isArray(reasoning.efforts)) {
            record.reasoning.efforts = [...reasoning.efforts];
            record.reasoning.unrecognised = [...(reasoning.unrecognised ?? [])];
            record.reasoning.source = partial.source;
        }
        if (record.reasoning.mandatory === null && typeof reasoning.mandatory === 'boolean') {
            record.reasoning.mandatory = reasoning.mandatory;
            record.reasoning.source ??= partial.source;
        }
        if (record.reasoning.defaultEffort === null && typeof reasoning.defaultEffort === 'string') {
            record.reasoning.defaultEffort = reasoning.defaultEffort;
        }
        if (record.samplers.parameters === null && Array.isArray(partial.samplers?.parameters) && partial.samplers.parameters.length) {
            record.samplers.parameters = [...partial.samplers.parameters];
            record.samplers.source = partial.source;
        }
    }
    return record;
}

/**
 * @param {unknown} entry A /models entry that may carry a record under CAPABILITY_RECORD_KEY.
 * @returns {ModelCapabilityRecord|null}
 */
export function capabilityRecordFromEntry(entry) {
    const record = isPlainObject(entry) ? entry[CAPABILITY_RECORD_KEY] : null;
    if (!isPlainObject(record) || record.version !== CAPABILITY_RECORD_VERSION) return null;
    if (!isPlainObject(record.reasoning) || !isPlainObject(record.samplers)) return null;
    const { efforts, mandatory } = record.reasoning;
    if (efforts !== null && !(Array.isArray(efforts) && efforts.every(effort => CAPABILITY_EFFORT_ORDER.includes(effort)))) return null;
    if (mandatory !== null && typeof mandatory !== 'boolean') return null;
    const { parameters } = record.samplers;
    if (parameters !== null && !(Array.isArray(parameters) && parameters.length && parameters.every(name => typeof name === 'string'))) return null;
    if (record.reasoning.source !== null && !CAPABILITY_SOURCES.includes(record.reasoning.source)) return null;
    if (record.samplers.source !== null && !CAPABILITY_SOURCES.includes(record.samplers.source)) return null;
    return record;
}

/**
 * The highest supported level that is not above the requested one; if none is lower,
 * the lowest supported. None is only a target when None itself was requested, because
 * stepping a real level down to None would turn reasoning off.
 * @param {string} effort
 * @param {string[]} supported
 * @returns {string|null}
 */
export function nearestSupportedEffort(effort, supported) {
    const requested = canonicalEffort(effort);
    const requestedIndex = CAPABILITY_EFFORT_ORDER.indexOf(requested);
    const available = CAPABILITY_EFFORT_ORDER.filter(value => Array.isArray(supported) && supported.map(canonicalEffort).includes(value));
    if (requestedIndex < 0 || !available.length) return null;
    if (available.includes(requested)) return requested;
    const pool = available.filter(value => value !== 'none');
    if (!pool.length) return null;
    const lower = pool.filter(value => CAPABILITY_EFFORT_ORDER.indexOf(value) <= requestedIndex);
    return lower.length ? lower[lower.length - 1] : pool[0];
}

/**
 * The one place that decides what background work sends instead of a saved level the
 * endpoint does not report. Returns the level to send, or null to leave the request
 * unchanged (the usual refusal then applies).
 * @param {string} effort
 * @param {string[]} supported
 * @returns {string|null}
 */
export function resolveBackgroundReasoningEffort(effort, supported) {
    if (BACKGROUND_REASONING_EFFORT_POLICY !== 'step-down') return null;
    return nearestSupportedEffort(effort, supported);
}

/**
 * @param {ModelCapabilityRecord|null} record
 * @returns {{ reasoning: 'reported'|'reported-none'|'not-reported', samplers: 'reported'|'not-reported' }}
 */
export function describeCapabilitySource(record) {
    const efforts = record?.reasoning?.efforts;
    return {
        reasoning: Array.isArray(efforts) ? (efforts.length ? 'reported' : 'reported-none') : 'not-reported',
        samplers: Array.isArray(record?.samplers?.parameters) && record.samplers.parameters.length ? 'reported' : 'not-reported',
    };
}
