import { getOpenAiGpt6ConstraintPlan } from '../../../public/scripts/openai-gpt6-rules.js';
import { CHAT_COMPLETION_SOURCES } from '../../constants.js';

export { getOpenAiGpt6ConstraintPlan };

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

// Custom leaves the token limit and tools alone: a proxy may know only the older names.
const GPT6_CUSTOM_UNSUPPORTED_KEYS = Object.freeze(['logit_bias', 'stop', 'logprobs', 'top_logprobs']);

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
    if (source === CHAT_COMPLETION_SOURCES.CUSTOM) {
        // With a blank parameter name no effort is sent, so the model reasons by default.
        const name = requestBody.custom_reasoning_param_name;
        const effort = typeof name === 'string' && !name.trim() ? undefined : requestBody.reasoning_effort;
        if (getOpenAiGpt6ConstraintPlan(requestBody.model, effort).stripSamplers) {
            for (const key of GPT6_CUSTOM_UNSUPPORTED_KEYS) delete requestBody[key];
        }
        return requestBody;
    }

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
