import { CUSTOM_API_FORMATS, normalizeCustomApiFormat } from './custom-api-format.js';

// Provider declarations describe exact source/model pairs, not model families.
export const REASONING_CONTROL_VALUES = Object.freeze(['none', 'min', 'low', 'medium', 'high', 'xhigh', 'max']);

// Exact native IDs only. Contracts reviewed 23 November 2026:
// https://developers.openai.com/api/docs/guides/reasoning
// https://aistudio.google.com/docs/thinking?generate-content=true
// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking
// https://api-docs.deepseek.com/api/create-chat-completion/
// https://platform.kimi.ai/docs/guide/kimi-k3-quickstart
// https://docs.z.ai/guides/overview/concept-param
// https://platform.minimax.io/docs/api-reference/text-openai-api
// https://docs.mistral.ai/studio/conversations/reasoning
// https://console.groq.com/docs/reasoning
// https://docs.aimlapi.com/api-references/text-models-llm/openai/gpt-oss-20b
// https://docs.aimlapi.com/api-references/text-models-llm/openai/gpt-oss-120b
// https://docs.fireworks.ai/api-reference/post-chatcompletions#body-reasoning-effort
// Custom-table sources (CUSTOM_COMPATIBLE_EFFORTS), reviewed 23 November 2026:
// https://aistudio.google.com/docs/openai
// https://docs.x.ai/developers/model-capabilities/text/reasoning
// https://docs.bigmodel.cn/cn/guide/capabilities/thinking
// https://www.alibabacloud.com/help/en/model-studio/qwen-api-via-openai-chat-completions
// https://platform.stepfun.ai/docs/en/api-reference/chat/chat-completion-create
// https://platform.claude.com/docs/en/build-with-claude/effort
// https://api-docs.deepseek.com/guides/thinking_mode (aliases)
const OPENAI_EFFORTS = Object.freeze({
    'gpt-5': ['min', 'low', 'medium', 'high'], 'gpt-5-2025-08-07': ['min', 'low', 'medium', 'high'],
    'gpt-5.1': ['none', 'low', 'medium', 'high'], 'gpt-5.1-2025-11-13': ['none', 'low', 'medium', 'high'],
    'gpt-5.2': ['none', 'low', 'medium', 'high', 'xhigh'], 'gpt-5.2-2025-12-11': ['none', 'low', 'medium', 'high', 'xhigh'],
    'gpt-5.4': ['none', 'low', 'medium', 'high', 'xhigh'], 'gpt-5.4-2026-03-05': ['none', 'low', 'medium', 'high', 'xhigh'],
    'gpt-5.5': ['none', 'low', 'medium', 'high', 'xhigh'], 'gpt-5.5-2026-04-23': ['none', 'low', 'medium', 'high', 'xhigh'],
    'gpt-5.6': ['none', 'low', 'medium', 'high', 'xhigh', 'max'], 'gpt-5.6-sol': ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    'gpt-5.6-terra': ['none', 'low', 'medium', 'high', 'xhigh', 'max'], 'gpt-5.6-luna': ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    'gpt-6-astra': ['low', 'medium', 'high', 'xhigh', 'max'],
    'gpt-6-sol': ['none', 'low', 'medium', 'high', 'xhigh', 'max'], 'gpt-6-luna': ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    'gpt-6.1-terra': ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    'gpt-6.1-sol': ['low', 'medium', 'high', 'xhigh', 'max'],
    'gpt-6.2-astra': ['min', 'low', 'medium', 'high', 'xhigh', 'max'], 'gpt-6.2-sol': ['min', 'low', 'medium', 'high', 'xhigh', 'max'],
    'gpt-6.3-astra': ['low', 'medium', 'high', 'xhigh'],
});
// The Responses API takes one level more than Chat Completions for this model.
const OPENAI_RESPONSES_EFFORTS = Object.freeze({ ...OPENAI_EFFORTS, 'gpt-6.3-astra': ['low', 'medium', 'high', 'xhigh', 'max'] });
const MAKERSUITE_EFFORTS = Object.freeze({
    'gemini-3.8-flash': ['low', 'medium', 'high'], 'gemini-3.1-pro-preview': ['low', 'medium', 'high'],
    'gemini-3.6-flash': ['min', 'low', 'medium', 'high'], 'gemini-3.5-flash-lite': ['min', 'low', 'medium', 'high'],
    'gemini-3.1-flash-lite': ['min', 'low', 'medium', 'high'], 'gemini-3-flash-preview': ['min', 'low', 'medium', 'high'],
    'gemini-4-neon': ['low', 'medium', 'high', 'xhigh'], 'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],
    'gemini-4-carbon': ['low', 'medium', 'high'], 'gemini-4-argon': ['low', 'medium', 'high'],
    'gemini-helium': ['min', 'low', 'medium', 'high', 'xhigh'], 'gemini-4-helium': ['min', 'low', 'medium', 'high', 'xhigh'],
});
// The Chat Completions reference lists none, low, high and max for every model; DeepSeek names Flash 'deepseek-flash'.
// The list-models endpoint omits None as a level, and the request reference accepts it.
const DEEPSEEK_EFFORTS = Object.freeze({ 'deepseek-v4-pro': ['none', 'low', 'high', 'max'], 'deepseek-v4-flash': ['none', 'low', 'high', 'max'], 'deepseek-flash': ['none', 'low', 'high', 'max'] });
const MOONSHOT_EFFORTS = Object.freeze({ 'kimi-k3': ['low', 'high', 'max'],
    'kimi-k3.1-pro': ['low', 'high', 'max'], 'kimi-k3.1-pro-highspeed': ['low', 'high', 'max'] });
const ZAI_EFFORTS = Object.freeze({ 'glm-5.3': ['low', 'high', 'max'], 'glm-5.3-flash': ['low', 'high', 'max'], 'glm-5.3-flashx': ['low', 'high', 'max'] });
const MINIMAX_EFFORTS = Object.freeze({ 'MiniMax-M3.1-Flash': ['low', 'medium', 'high', 'xhigh', 'max'] });
const MISTRAL_EFFORTS = Object.freeze({ 'mistral-small-2603': ['none', 'high'], 'mistral-medium-3-5': ['none', 'high'],
    'mistral-large-4-0': ['low', 'medium', 'high'], 'mistral-large-4': ['low', 'medium', 'high'],
    'zai-glm-5-3': ['low', 'high', 'max'], 'zai-glm-5-3-flash': ['low', 'high', 'max'] });
const NATIVE_EFFORTS = Object.freeze({
    openai: OPENAI_EFFORTS,
    openai_responses: OPENAI_RESPONSES_EFFORTS,
    makersuite: MAKERSUITE_EFFORTS,
    vertexai: {
        'gemini-3.1-pro-preview': ['low', 'medium', 'high'], 'gemini-3-flash-preview': ['min', 'low', 'medium', 'high'],
        'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],
        'gemini-4-carbon': ['low', 'medium', 'high'], 'gemini-4-argon': ['low', 'medium', 'high'],
        'gemini-3.8-flash': ['low', 'medium', 'high'], 'gemini-3.7-flash': ['low', 'medium', 'high'],
        'gemini-3.5-flash': ['min', 'low', 'medium', 'high'], 'gemini-3.5-flash-lite': ['min', 'low', 'medium', 'high'],
        'gemini-3.1-flash-lite': ['min', 'low', 'medium', 'high'],
    },
    deepseek: DEEPSEEK_EFFORTS,
    moonshot: MOONSHOT_EFFORTS,
    zai: ZAI_EFFORTS,
    minimax: MINIMAX_EFFORTS,
    mistralai: MISTRAL_EFFORTS,
    groq: { 'openai/gpt-oss-20b': ['low', 'medium', 'high'], 'openai/gpt-oss-120b': ['low', 'medium', 'high'],
        'qwen/qwen3.8-27b': ['none', 'low', 'medium', 'high', 'default'], 'meta-models/muse-spark-open': ['low', 'medium', 'high', 'xhigh'] },
    aimlapi: { 'openai/gpt-oss-20b': ['low', 'medium', 'high'], 'openai/gpt-oss-120b': ['low', 'medium', 'high'] },
    fireworks: { 'accounts/fireworks/models/gpt-oss-20b': ['low', 'medium', 'high'],
        'accounts/fireworks/models/gpt-oss-120b': ['low', 'medium', 'high'] },
});

const CLAUDE_FULL = ['low', 'medium', 'high', 'xhigh', 'max'];
const CLAUDE_NO_XHIGH = ['low', 'medium', 'high', 'max'];
const QWEN_HYBRID = ['none', 'low', 'medium', 'xhigh'];
/** Levels each maker documents, for Custom endpoints. Grouped by maker; routing wrappers are stripped by the lookup. */
export const CUSTOM_COMPATIBLE_EFFORTS = Object.freeze({
    openai: OPENAI_EFFORTS,
    google: MAKERSUITE_EFFORTS,
    deepseek: Object.freeze({ ...DEEPSEEK_EFFORTS, 'deepseek-v4.1-flash': ['none', 'low', 'high', 'max'] }),
    moonshot: MOONSHOT_EFFORTS,
    minimax: MINIMAX_EFFORTS,
    mistral: MISTRAL_EFFORTS,
    zai: Object.freeze({ ...ZAI_EFFORTS, 'glm-5.2': ['none', 'high', 'max'] }),
    xai: Object.freeze({
        'grok-4.3': ['none', 'low', 'medium', 'high', 'xhigh'], 'grok-4.3-latest': ['none', 'low', 'medium', 'high', 'xhigh'],
        'grok-4.5': ['low', 'medium', 'high'], 'grok-4.5-latest': ['low', 'medium', 'high'], 'grok-build-latest': ['low', 'medium', 'high'],
        'grok-4.6': ['low', 'medium', 'high', 'xhigh'], 'grok-4.7': ['low', 'medium', 'high', 'xhigh'], 'grok-build-0.1': ['low', 'medium', 'high', 'xhigh'],
    }),
    alibaba: Object.freeze({
        'qwen3.8-max': QWEN_HYBRID, 'qwen3.8-max-0902': QWEN_HYBRID, 'qwen3.8-flash': QWEN_HYBRID, 'qwen3.8-27b': QWEN_HYBRID,
        'qwen3.8-2.4t-a95b': ['low', 'medium', 'xhigh'],
    }),
    stepfun: Object.freeze({ 'step-3.7-flash': ['low', 'medium', 'high'], 'step-5-preview': ['low', 'medium', 'high'] }),
    anthropic: Object.freeze({
        'claude-fable-5': CLAUDE_FULL, 'claude-fable-5-1': CLAUDE_FULL, 'claude-fable-5-2': CLAUDE_FULL,
        'claude-mythos-5': CLAUDE_FULL, 'claude-mythos-5-1': CLAUDE_FULL,
        'claude-opus-5': CLAUDE_FULL, 'claude-opus-5-5': CLAUDE_FULL, 'claude-opus-5-6': CLAUDE_FULL,
        'claude-sonnet-5': CLAUDE_FULL, 'claude-sonnet-5-5': CLAUDE_FULL, 'claude-sonnet-5-6': CLAUDE_FULL,
        'claude-haiku-5-5': CLAUDE_FULL, 'claude-opus-4-8': CLAUDE_FULL, 'claude-opus-4-7': CLAUDE_FULL,
        'claude-opus-4-6': CLAUDE_NO_XHIGH, 'claude-sonnet-4-6': CLAUDE_NO_XHIGH,
    }),
});

const DEEPSEEK_ALIASES = Object.freeze({ min: 'low', medium: 'high', xhigh: 'high' });
const QWEN_ALIASES = Object.freeze({ min: 'low', high: 'xhigh', max: 'xhigh' });
const GROK_ALIASES = Object.freeze({ xhigh: 'high' });
const GEMINI_4_ALIASES = Object.freeze({ min: 'low' });
/** Values the maker accepts and documents as acting like a level that is already shown. Hidden, and refused at send. */
export const CUSTOM_EFFORT_ALIASES = Object.freeze({
    'deepseek-v4-pro': DEEPSEEK_ALIASES, 'deepseek-v4-flash': DEEPSEEK_ALIASES, 'deepseek-flash': DEEPSEEK_ALIASES, 'deepseek-v4.1-flash': DEEPSEEK_ALIASES,
    'glm-5.2': Object.freeze({ min: 'none', low: 'high', medium: 'high', xhigh: 'max' }),
    'qwen3.8-max': QWEN_ALIASES, 'qwen3.8-max-0902': QWEN_ALIASES, 'qwen3.8-flash': QWEN_ALIASES, 'qwen3.8-27b': QWEN_ALIASES, 'qwen3.8-2.4t-a95b': QWEN_ALIASES,
    'grok-4.5': GROK_ALIASES, 'grok-4.5-latest': GROK_ALIASES, 'grok-build-latest': GROK_ALIASES,
    'gemini-4-neon': GEMINI_4_ALIASES, 'gemini-4-hydrogen': GEMINI_4_ALIASES, 'gemini-4-carbon': GEMINI_4_ALIASES, 'gemini-4-argon': GEMINI_4_ALIASES,
});

const CUSTOM_MODEL_INDEX = (() => {
    const index = new Map();
    for (const [maker, rows] of Object.entries(CUSTOM_COMPATIBLE_EFFORTS)) {
        for (const [id, efforts] of Object.entries(rows)) {
            const key = id.toLowerCase();
            index.set(key, { id: key, maker, efforts: [...efforts], aliases: { ...(CUSTOM_EFFORT_ALIASES[key] ?? {}) } });
        }
    }
    return index;
})();

const DATE_SNAPSHOT = /(?:@\d{8}|-(?:\d{4}-\d{2}-\d{2}|\d{8}|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])))$/;

/** Remove routing tags for capability checks only; never rewrite the model sent upstream. */
export function stripModelBracketTags(model) {
    return String(model ?? '').trim().replace(/(^|[/:])\s*(?:(?:\[[^\]]*\]|【[^】]*】)\s*[-_:]?\s*)*/g, '$1');
}

function findCustomModel(text) {
    const key = text.replace(/^(claude-(?:opus|sonnet|haiku|fable|mythos)-\d+)\.(?=\d)/, '$1-');
    return CUSTOM_MODEL_INDEX.get(key) ?? CUSTOM_MODEL_INDEX.get(key.replace(DATE_SNAPSHOT, ''));
}

/** Find the maker's row for a Custom model ID, ignoring routing wrappers. Returns { id, maker, efforts, aliases } or null. */
export function resolveCustomReasoningModel(model) {
    if (typeof model !== 'string') return null;
    const text = stripModelBracketTags(model).toLowerCase().split('/').pop();
    const parts = text.replace(/:free$/, '').replace(/-free$/, '').split(':');
    const id = parts.pop();
    // A namespace may precede the model, but a qualifier must not replace a recognised model.
    if (parts.some(part => !/^[a-z0-9][a-z0-9_.-]*$/.test(part) || findCustomModel(part))) return null;
    const hit = findCustomModel(id);
    return hit ? { id: hit.id, maker: hit.maker, efforts: [...hit.efforts], aliases: { ...hit.aliases } } : null;
}

// Google documents that reasoning cannot be turned off from Gemini 3 onwards; the '-latest' names point there too.
const ALWAYS_REASONING_GEMINI = /gemini-?(?:helium|(?:flash|flash-lite|pro)-latest|[3-9](?!\d)|[1-9]\d(?!\d))/;

/** Google documents no 'max' level for any Gemini model, so new Gemini names are covered too. */
function customFamilyRule(model) {
    const name = stripModelBracketTags(model).toLowerCase().split('/').pop();
    if (!name.includes('gemini')) return null;
    return { forbiddenEfforts: ALWAYS_REASONING_GEMINI.test(name) ? ['max', 'none'] : ['max'], forbiddenReason: 'gemini-family-limit' };
}

/** Levels apply to the OpenAI effort string with a named parameter, and to every format with an effort field of its own. */
export function customReasoningLevelsApplicable(settings = {}) {
    if (settings.chat_completion_source !== 'custom') return false;
    if (normalizeCustomApiFormat(settings.custom_api_format) !== CUSTOM_API_FORMATS.CHAT) return true;
    return String(settings.custom_reasoning_param_format ?? '').trim() === 'openai'
        && String(settings.custom_reasoning_param_name ?? '').trim() !== '';
}

// The Google serializer and fallback eligibility share this exact image protocol boundary.
export const GOOGLE_IMAGE_GENERATION_MODELS = Object.freeze([
    'gemini-2.0-flash-exp', 'gemini-2.0-flash-exp-image-generation', 'gemini-2.0-flash-preview-image-generation',
    'gemini-2.5-flash-image-preview', 'gemini-2.5-flash-image', 'gemini-3-pro-image-preview', 'gemini-3.1-flash-image-preview',
]);

export function hasNativeReasoningFallback({ source, model, route } = {}) {
    const rules = Object.hasOwn(NATIVE_EFFORTS, source) ? NATIVE_EFFORTS[source] : null;
    if (!rules || typeof model !== 'string' || !model.trim() || Object.hasOwn(rules, model)
        || !route || typeof route !== 'object' || typeof route.reverseProxy !== 'string' || route.reverseProxy
        || (source === 'makersuite' && route.googleApiVersion !== 'v1beta')
        || (source === 'vertexai' && !['express', 'full'].includes(route.vertexAuthMode))
        || (source === 'zai' && route.zaiEndpoint !== 'common')
        || (source === 'minimax' && route.minimaxEndpoint !== 'global')) return false;
    if (['makersuite', 'vertexai'].includes(source)
        && (GOOGLE_IMAGE_GENERATION_MODELS.includes(model) || /^gemini-2\.5-(flash|pro)/.test(model))) return false;
    return true;
}

/** Build a route description from the effective request, never from a URL's name. */
export function getNativeReasoningRoute(settings = {}, { googleApiVersion } = {}) {
    const source = settings.chat_completion_source;
    const proxySources = ['openai', 'openai_responses', 'mistralai', 'makersuite', 'vertexai', 'deepseek', 'moonshot', 'zai'];
    return {
        reverseProxy: proxySources.includes(source) ? settings.reverse_proxy || '' : '',
        googleApiVersion,
        vertexAuthMode: settings.vertexai_auth_mode || 'express',
        zaiEndpoint: settings.zai_endpoint || 'common',
        minimaxEndpoint: settings.minimax_endpoint || 'global',
        customReasoningLevels: customReasoningLevelsApplicable(settings) && settings.custom_reasoning_offer_all_levels !== true,
        customReportedLevels: customReasoningLevelsApplicable(settings),
        customApiFormat: normalizeCustomApiFormat(settings.custom_api_format),
    };
}

/** Levels a Custom endpoint reported for this exact model, or null when it reported none. */
function customReportedReasoning(model, metadata) {
    if (!matchingMetadata('custom', model, metadata)) return null;
    const reported = metadata.reported_reasoning;
    if (!reported || typeof reported !== 'object' || !Array.isArray(reported.efforts)
        || reported.efforts.some(value => typeof value !== 'string')) return null;
    const mandatory = reported.mandatory === true;
    const efforts = [...new Set(reported.efforts.map(comparisonValue))]
        .filter(value => REASONING_CONTROL_VALUES.includes(value) && !(mandatory && value === 'none'));
    if (reported.efforts.length && !efforts.length) return null;
    return { efforts, mandatory, source: typeof reported.source === 'string' ? reported.source : 'models-list' };
}

function comparisonValue(value) {
    if (typeof value !== 'string') return '';
    const trimmed = value.trim();
    const canonical = trimmed.toLowerCase();
    if (canonical === 'minimal') return 'min';
    return REASONING_CONTROL_VALUES.includes(canonical) || canonical === 'auto' ? canonical : trimmed;
}

function matchingMetadata(source, model, metadata) {
    return typeof model === 'string' && Boolean(model) && metadata && typeof metadata === 'object'
        && !Array.isArray(metadata) && metadata.source === source && metadata.model === model;
}

function isNanoThinkingVariant({ source, model }) {
    return source === 'nanogpt' && typeof model === 'string' && model.split(':').slice(1).includes('thinking');
}

/** The original Nano contract is kept for existing callers and persisted profiles. */
export function getNanoGptReasoningCapabilities({ source, model, metadata } = {}) {
    const unknown = { known: false, declaredEfforts: [], supportedEfforts: [] };
    if (source !== 'nanogpt' || !matchingMetadata(source, model, metadata)) return unknown;
    const declaration = metadata.reasoning_efforts;
    if (!Array.isArray(declaration) || declaration.some(value => typeof value !== 'string')) return unknown;
    const declaredEfforts = [...new Set(declaration.map(comparisonValue).filter(value => value && value !== 'auto'))];
    const supportedEfforts = REASONING_CONTROL_VALUES.filter(value => declaredEfforts.includes(value));
    return supportedEfforts.length ? { known: true, declaredEfforts,
        supportedEfforts: isNanoThinkingVariant({ source, model }) ? supportedEfforts.filter(value => value !== 'none') : supportedEfforts } : unknown;
}

export function checkNanoGptReasoningEffort({ effort, ...identity } = {}) {
    const capabilities = getNanoGptReasoningCapabilities(identity);
    const value = comparisonValue(effort);
    const omitted = effort == null || (typeof effort === 'string' && (!value || value === 'auto'));
    return { ...capabilities, supported: !(value === 'none' && isNanoThinkingVariant(identity))
        && (!capabilities.known || omitted || (typeof effort === 'string' && capabilities.declaredEfforts.includes(value))) };
}

/** Read only the documented OpenRouter catalogue declaration for this exact model.
 * https://openrouter.ai/docs/guides/best-practices/reasoning-tokens#discovering-per-model-reasoning-options
 * Reviewed 1 November 2026.
 */
export function getChatReasoningCapabilities({ source, model, metadata, route } = {}) {
    const unknown = { state: 'unknown', declaredEfforts: [], supportedEfforts: [], forbiddenEfforts: [], reason: 'no-matching-declaration', provenance: null, nativeFallback: hasNativeReasoningFallback({ source, model, route }) };
    if (source === 'nanogpt') {
        const nano = getNanoGptReasoningCapabilities({ source, model, metadata });
        const thinking = isNanoThinkingVariant({ source, model });
        return { ...unknown, ...nano,
            forbiddenEfforts: thinking ? ['none'] : [], state: nano.known ? 'effort-list' : 'unknown',
            reason: nano.known ? 'declared-efforts' : 'no-matching-declaration', provenance: nano.known ? 'nanogpt-catalogue' : null };
    }
    if (source === 'custom') {
        const reported = route?.customReportedLevels === true ? customReportedReasoning(model, metadata) : null;
        const family = route?.customReasoningLevels === true ? customFamilyRule(model) : null;
        if (reported) {
            const provenance = `custom-endpoint-${reported.source}`;
            if (!reported.efforts.length) {
                return { ...unknown, state: 'no-selector', reason: 'endpoint-reports-no-effort', provenance, nativeFallback: false };
            }
            const declaredEfforts = REASONING_CONTROL_VALUES.filter(value => reported.efforts.includes(value)
                && !family?.forbiddenEfforts.includes(value));
            return { ...unknown, state: 'effort-list', declaredEfforts, supportedEfforts: [...declaredEfforts],
                forbiddenEfforts: [...(reported.mandatory ? ['none'] : []), ...(family?.forbiddenEfforts ?? [])],
                reason: 'endpoint-reported-efforts', provenance, ...(family ? { forbiddenReason: family.forbiddenReason } : {}),
                noneAlwaysOffered: !reported.mandatory && !family?.forbiddenEfforts.includes('none'), nativeFallback: false };
        }
        const match = route?.customReasoningLevels === true ? resolveCustomReasoningModel(model) : null;
        if (!match) return family ? { ...unknown, ...family, reason: 'documented-family-limit' } : unknown;
        const formatRow = route.customApiFormat === CUSTOM_API_FORMATS.RESPONSES && match.maker === 'openai' ? OPENAI_RESPONSES_EFFORTS[match.id] : null;
        const declaredEfforts = (formatRow ?? match.efforts).filter(value => !family?.forbiddenEfforts.includes(value));
        return { ...unknown, ...family, state: 'effort-list', declaredEfforts,
            supportedEfforts: REASONING_CONTROL_VALUES.filter(value => declaredEfforts.includes(value)),
            reason: 'documented-compatible-efforts', provenance: `custom-${match.maker}-documentation`,
            noneAlwaysOffered: !family?.forbiddenEfforts.includes('none'), effortAliases: { ...match.aliases } };
    }
    if (source !== 'openrouter') {
        const rules = Object.hasOwn(NATIVE_EFFORTS, source) ? NATIVE_EFFORTS[source] : null;
        if (!rules || typeof model !== 'string' || !Object.hasOwn(rules, model) || !route || typeof route !== 'object'
            || route.reverseProxy || (source === 'makersuite' && route.googleApiVersion !== 'v1beta')
            || (source === 'vertexai' && !['express', 'full'].includes(route.vertexAuthMode))
            || (source === 'zai' && route.zaiEndpoint !== 'common')
            || (source === 'minimax' && route.minimaxEndpoint !== 'global')) return unknown;
        const declaredEfforts = [...rules[model]];
        return { ...unknown, state: 'effort-list', declaredEfforts,
            supportedEfforts: REASONING_CONTROL_VALUES.filter(value => declaredEfforts.includes(value)),
            reason: 'documented-native-efforts', provenance: `${source}-documentation` };
    }
    if (!matchingMetadata(source, model, metadata)) return unknown;
    const reasoning = metadata.reasoning;
    if (!reasoning || typeof reasoning !== 'object' || Array.isArray(reasoning)
        || (Object.hasOwn(reasoning, 'mandatory') && typeof reasoning.mandatory !== 'boolean')) return { ...unknown, reason: 'missing-or-malformed-reasoning' };
    const forbiddenEfforts = reasoning.mandatory === true ? ['none'] : [];
    const result = { ...unknown, forbiddenEfforts, reason: 'unknown-efforts', provenance: 'openrouter-catalogue' };
    if (!Object.hasOwn(reasoning, 'supported_efforts')) return { ...result, state: 'no-selector', reason: 'selector-not-exposed' };
    const declaration = reasoning.supported_efforts;
    if (declaration === null) {
        const supportedEfforts = REASONING_CONTROL_VALUES.filter(value => !forbiddenEfforts.includes(value));
        return { ...result, state: 'effort-list', declaredEfforts: supportedEfforts, supportedEfforts, reason: 'all-gateway-efforts' };
    }
    if (!Array.isArray(declaration) || !declaration.length || declaration.some(value => typeof value !== 'string')) return result;
    const declaredEfforts = [...new Set(declaration.map(comparisonValue)
        .filter(value => value && value !== 'auto' && !forbiddenEfforts.includes(value)))];
    const supportedEfforts = REASONING_CONTROL_VALUES.filter(value => declaredEfforts.includes(value));
    return supportedEfforts.length ? { ...result, state: 'effort-list', declaredEfforts, supportedEfforts, reason: 'declared-efforts' } : result;
}

export function resolveKnownInvalidNoneEffort({ effort, ...identity } = {}) {
    if (comparisonValue(effort) !== 'none') return effort;
    const support = checkChatReasoningEffort({ effort, ...identity });
    // Dropping None would let these Gemini models reason anyway: keep it, so it is refused or stepped down.
    const refused = support.forbidden && support.forbiddenReason === 'gemini-family-limit';
    return support.supported || refused ? effort : undefined;
}

export function checkChatReasoningEffort({ effort, ...identity } = {}) {
    const capabilities = getChatReasoningCapabilities(identity);
    const value = comparisonValue(effort);
    const omitted = effort == null || (typeof effort === 'string' && (!value || value === 'auto'));
    const forbidden = capabilities.forbiddenEfforts.includes(value);
    const supported = omitted || (!forbidden && capabilities.state !== 'no-selector'
        && (capabilities.state !== 'effort-list' || (typeof effort === 'string' && capabilities.declaredEfforts.includes(value))));
    return { ...capabilities, known: capabilities.state !== 'unknown', supported, omitted, forbidden };
}

/** Levels background work may fall back to on Custom, or null when the refusal is not one to work around. */
export function getCustomFallbackEfforts(support) {
    if (support?.reason === 'documented-family-limit') {
        // Not every Gemini model from 3 onwards takes Minimum, and this one is not in the table.
        const lowest = support.forbiddenEfforts.includes('none') ? [] : ['min'];
        return [...lowest, 'low', 'medium', 'high', 'xhigh'];
    }
    return ['endpoint-reported-efforts', 'documented-compatible-efforts'].includes(support?.reason) ? support.supportedEfforts : null;
}
