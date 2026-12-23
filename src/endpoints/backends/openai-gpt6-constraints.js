import { stripModelBracketTags } from '../../../public/scripts/chat-reasoning-capabilities.js';
import { CHAT_COMPLETION_SOURCES } from '../../constants.js';

const DATE_SUFFIX = '(?:-(?:\\d{4}-\\d{2}-\\d{2}|\\d{8}))?';

// Always-reasoning GPT-6 models where OpenAI rejects reasoning_effort: 'none' (HTTP 400)
// and forbids sampling knobs, legacy max_tokens, and Chat Completions tool calling.
const ALWAYS_REASONING_GPT6_PATTERN = new RegExp(
    `(?:^|[/:])(?:gpt-6-astra|gpt-6\\.1-sol|gpt-6\\.2-(?:astra|sol)|gpt-6\\.3-astra)${DATE_SUFFIX}$`,
);

// Hybrid GPT-6 models (support reasoning_effort: 'none', default 'medium') and any
// future gpt-6.2-* variants: samplers are forbidden whenever reasoning_effort !== 'none'.
const REASONING_GATED_GPT6_PATTERN = new RegExp(
    `(?:^|[/:])(?:(?:gpt-6-(?:sol|luna)|gpt-6\\.1-terra)${DATE_SUFFIX}|gpt-6\\.2(?:-[a-z0-9][a-z0-9.-]*)?)$`,
);

// GPT-6.1 Terra requires the Responses API for tool calling even at reasoning_effort: 'none'.
const RESPONSES_ONLY_TOOLS_GPT6_PATTERN = new RegExp(
    `(?:^|[/:])gpt-6\\.1-terra${DATE_SUFFIX}$`,
);

const GPT6_UNSUPPORTED_SAMPLER_KEYS = Object.freeze([
    'temperature',
    'top_p',
    'frequency_penalty',
    'presence_penalty',
    'logit_bias',
    'stop',
    'logprobs',
    'top_logprobs',
]);

/**
 * Classifies an OpenAI GPT-6 model's server-side request constraints.
 * @param {unknown} model Model identifier
 * @param {unknown} [reasoningEffort] Normalized or raw reasoning_effort value
 * @returns {{ convertMaxTokens: boolean, stripSamplers: boolean, stripChatTools: boolean }}
 */
export function getOpenAiGpt6ConstraintPlan(model, reasoningEffort) {
    const normalized = stripModelBracketTags(model).trim().toLowerCase();
    if (!normalized) {
        return { convertMaxTokens: false, stripSamplers: false, stripChatTools: false };
    }

    if (ALWAYS_REASONING_GPT6_PATTERN.test(normalized)) {
        return { convertMaxTokens: true, stripSamplers: true, stripChatTools: !/gpt-6\.3-/.test(normalized) };
    }

    if (REASONING_GATED_GPT6_PATTERN.test(normalized)) {
        const isReasoningNone = String(reasoningEffort ?? '').trim().toLowerCase() === 'none';
        return {
            convertMaxTokens: true,
            stripSamplers: !isReasoningNone,
            stripChatTools: !isReasoningNone || RESPONSES_ONLY_TOOLS_GPT6_PATTERN.test(normalized),
        };
    }

    return { convertMaxTokens: false, stripSamplers: false, stripChatTools: false };
}

/**
 * Applies OpenAI GPT-6 family request constraints in place before dispatch so profile
 * overrides and Conversation REST requests follow the same native OpenAI path.
 * @param {Record<string, any>} requestBody Outgoing chat completion request body
 * @returns {Record<string, any>} The mutated request body
 */
export function applyOpenAiGpt6RequestConstraints(requestBody) {
    if (!requestBody || typeof requestBody !== 'object') {
        return requestBody;
    }

    const source = requestBody.chat_completion_source;
    if (![CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES].includes(source)) {
        return requestBody;
    }

    const plan = getOpenAiGpt6ConstraintPlan(requestBody.model, requestBody.reasoning_effort);
    if (!plan.convertMaxTokens && !plan.stripSamplers && !plan.stripChatTools) {
        return requestBody;
    }

    if (plan.convertMaxTokens) {
        // A profile override can supply max_tokens after a preset set max_completion_tokens.
        const tokenLimit = requestBody.max_tokens ?? requestBody.max_completion_tokens;
        if (tokenLimit !== undefined) {
            requestBody.max_completion_tokens = tokenLimit;
        }
        delete requestBody.max_tokens;
    }

    if (plan.stripSamplers) {
        for (const key of GPT6_UNSUPPORTED_SAMPLER_KEYS) {
            delete requestBody[key];
        }
    }

    if (plan.stripChatTools && source === CHAT_COMPLETION_SOURCES.OPENAI) {
        delete requestBody.tools;
        delete requestBody.tool_choice;
    }

    return requestBody;
}
