import { stripModelBracketTags } from './chat-reasoning-capabilities.js';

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
