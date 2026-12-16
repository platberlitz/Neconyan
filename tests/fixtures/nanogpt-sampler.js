import fs from 'node:fs';
import path from 'node:path';

/** Shared wire fixture for browser submissions and both server reply paths. */
export const model = 'fixture/sampling';
export const secretId = 'nano-fixture-key';

const pin = { provider: 'chutes', status: 'declared', supported_parameters: ['top_k'], constraints: { top_k: { maximum: 17 } } };
const auto = { scope: 'automatic_routes', status: 'declared', supported_parameters: [] };

export function samplerEvidence(pinned = true) {
    return {
        source: 'nanogpt', model, secret_id: secretId, allowed: pinned ? ['chutes'] : [], ignored: [],
        metadata: { source: 'nanogpt', model, sampling_parameters: { ...auto, ...(pinned ? { providers: [pin] } : {}) } },
    };
}

export function detailedModel() {
    return {
        id: model, name: 'Test model', reasoning_efforts: ['high'], subscription: { included: false },
        sampling_parameters: { ...auto, providers: [
            { ...pin, cost: 12 }, { provider: 'other', status: 'declared', supported_parameters: ['temperature'] },
        ] },
    };
}

export function nanoControls(pinned = true) {
    return {
        chat_completion_source: 'nanogpt', nanogpt_model: model, nanogpt_service_tier: '',
        nanogpt_allowed_providers: pinned ? ['chutes'] : [], nanogpt_ignored_providers: [],
        temp_openai: 0.8, top_k_openai: 37, top_p_openai: 0.9, n: 1, reasoning_effort: 'auto',
        openai_max_context: 8192, openai_max_tokens: 128, stream_openai: false,
    };
}

export function saveActiveNano(directories, pinned, settings = {}) {
    fs.writeFileSync(path.join(directories.root, 'settings.json'), JSON.stringify({
        ...settings, _settingsRevision: 7, main_api: 'openai',
        active_generation: { api: 'openai', source: 'nanogpt', model },
        oai_settings: { ...nanoControls(pinned),
            prompts: [{ identifier: 'main', role: 'system', content: '', system_prompt: true },
                { identifier: 'chatHistory', marker: true, system_prompt: true }],
            prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
        },
        world_info_settings: { world_info: { globalSelect: [] } },
    }));
    fs.writeFileSync(path.join(directories.root, 'secrets.json'), JSON.stringify({
        api_key_nanogpt: [{ id: secretId, value: 'not-a-real-key', active: true }],
    }));
}

export function nanoTransport() {
    const bodies = [];
    return { bodies, fetch: async (url, request) => {
        if (request.method.toUpperCase() !== 'POST' || !String(url).endsWith('/chat/completions')) throw new Error('Unexpected catalogue lookup');
        bodies.push(JSON.parse(request.body));
        return Response.json({ choices: [{ message: { role: 'assistant', content: 'Saved reply.' } }] });
    } };
}
