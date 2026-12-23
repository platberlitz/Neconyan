import { getChatReasoningCapabilities, getNativeReasoningRoute, resolveKnownInvalidNoneEffort, stripModelBracketTags } from './chat-reasoning-capabilities.js';
export { getNanoGptReasoningCapabilities, checkNanoGptReasoningEffort } from './chat-reasoning-capabilities.js';

export const REVERSE_PROXY_SUPPORTED_SOURCES = ['claude', 'openai', 'openai_responses', 'mistralai', 'makersuite', 'vertexai', 'deepseek', 'xai', 'zai', 'moonshot'];

const storyRouteFields = {
    azure_openai: ['azure_base_url', 'azure_deployment_name', 'azure_api_version'],
    custom: ['custom_url', 'custom_api_format', 'custom_include_body', 'custom_exclude_body', 'custom_include_headers'],
    vertexai: ['vertexai_region', 'vertexai_auth_mode', 'vertexai_express_project_id'],
    workers_ai: ['workers_ai_account_id'],
    openrouter: ['openrouter_providers', 'openrouter_allow_fallbacks', 'openrouter_quantizations', 'openrouter_service_tier', 'openrouter_use_fallback'],
    nanogpt: ['nanogpt_provider', 'nanogpt_allowed_providers', 'nanogpt_ignored_providers', 'nanogpt_service_tier', 'nanogpt_payg_override'],
    zai: ['zai_endpoint'],
    minimax: ['minimax_endpoint'],
    siliconflow: ['siliconflow_endpoint'],
    linkapi: ['linkapi_endpoint'],
};

/** Private, transient comparison for a guarded Story action. Never serialize this material to a job or log. */
export function storyProviderDestination(selection, settings) {
    const fields = storyRouteFields[selection.source] ?? [];
    const values = fields.map(key => settings[key]);
    if (selection.api === 'openai' && REVERSE_PROXY_SUPPORTED_SOURCES.includes(selection.source)) values.push(settings.reverse_proxy);
    return values;
}

export function resolveChatReasoningEffort(settings, model, modelList, metadata = settings.model_sampler_metadata, route = getNativeReasoningRoute(settings)) {
    const source = settings.chat_completion_source;
    let effort = resolveKnownInvalidNoneEffort({ effort: settings.reasoning_effort, source, model, metadata, route });
    const capability = getChatReasoningCapabilities({ source, model, metadata, route });
    if (capability.state === 'no-selector') return undefined;
    if (source !== 'nanogpt' && (capability.state === 'effort-list' || capability.forbiddenEfforts.length || capability.nativeFallback)) return effort;
    if (!['openai', 'openai_responses', 'azure_openai', 'custom', 'xai', 'aimlapi', 'openrouter', 'pollinations', 'perplexity', 'cometapi', 'electronhub', 'chutes'].includes(source)) return effort;
    if (effort === 'none' && !(['openai', 'openai_responses', 'azure_openai', 'custom'].includes(source)
        && /(?:^|[/:])gpt-5\.([1-9]|\d{2,})(?:[-./:]|$)/i.test(stripModelBracketTags(model)))) effort = undefined;
    if (effort === 'min') effort = 'minimal';
    if (source === 'electronhub' && Array.isArray(modelList) && effort) {
        const supported = modelList.find(item => item.id === model)?.metadata?.supported_reasoning_efforts;
        if (!Array.isArray(supported) || !supported.includes(effort)) return undefined;
    }
    return effort;
}

export function resolveCustomStoppingStrings(settings, substitute, ephemeral = [], limit) {
    let permanent = [];
    try {
        const parsed = settings.custom_stopping_strings ? JSON.parse(settings.custom_stopping_strings) : [];
        if (Array.isArray(parsed)) {
            permanent = parsed.filter(value => typeof value === 'string' && value.length > 0);
        }
    } catch (error) {
        console.warn('Error parsing custom stopping strings:', error);
        permanent = [];
    }
    if (settings.custom_stopping_strings_macro) permanent = permanent.map(value => substitute(value));
    const strings = [...permanent, ...ephemeral];
    return limit > 0 ? strings.slice(0, limit) : strings;
}
