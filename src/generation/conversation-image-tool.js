import { classifyGenerationOutcome } from '../../public/scripts/generation-outcome.js';
import {
    qigFunctionToolFailure,
    qigFunctionToolResult,
    readQigFunctionToolPrompt,
} from '../../public/scripts/extensions/quick-image-gen/lib/function-tool.js';
import { readArtifact, writeArtifact } from '../jobs/artifacts.js';
import { scratchpadToolsFor } from '../scratchpad/character-tools.js';
import { IMAGE_TOOL_NAMES, nativeToolDefinitions } from './native-tool-definitions.js';
import { normaliseRoleplayToolCalls } from './roleplay-tool-calls.js';

const MAX_ROUNDS = 3;
const ALREADY_SENT = 'A picture was already sent with this reply. Continue the reply without another one.';

function readCalls(response) {
    try {
        return normaliseRoleplayToolCalls(response, IMAGE_TOOL_NAMES);
    } catch {
        // A call to a tool this reply never offered is treated as plain text.
        return [];
    }
}

/**
 * A Conversation reply that may call generate_image. The first call renders
 * one picture through Quick Image Gen; the model then finishes its reply
 * knowing whether the picture was sent. Pictures are posted by the caller
 * after the reply's text, so a blocked or empty reply never shows one.
 * @returns {Promise<{ response: any, images: { url: string, prompt: string, index: number }[] } | null>}
 */
export async function generateConversationImageToolReply(context, snapshot, options, {
    generate, renderImage, toolsFor = scratchpadToolsFor,
} = {}) {
    const tools = await toolsFor(context, snapshot.binding, nativeToolDefinitions(IMAGE_TOOL_NAMES),
        { artifactName: 'conversation-image-tool:capabilities' });
    if (!tools.length) return { response: await generate(options), images: [] };
    const namespace = options.stepNamespace ? `:${options.stepNamespace}` : '';
    const history = [];
    const images = [];
    const spoken = [];
    let rendered = false;
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
        context.signal?.throwIfAborted();
        const last = round === MAX_ROUNDS - 1;
        const response = await generate({ ...options, messages: [...options.messages, ...history],
            functionTools: last ? [] : tools,
            generationType: 'normal', stepNamespace: `conversation-image-tool:${round}${namespace}` });
        if (response === null) return null;
        if (classifyGenerationOutcome(response?.response)) return { response, images };
        const calls = last ? [] : readCalls(response);
        if (!calls.length) return { response: withEarlierText(response, spoken), images };
        const text = String(response?.text ?? '').trim();
        if (text) spoken.push(text);
        const resultKey = `image-tool-results:${round}${namespace}`;
        let saved = readArtifact(context.directories, context.job.id, resultKey);
        if (!saved) {
            const contents = [];
            const roundImages = [];
            for (const call of calls) {
                if (rendered) {
                    contents.push(ALREADY_SENT);
                    continue;
                }
                rendered = true;
                let prompt;
                try {
                    prompt = readQigFunctionToolPrompt(call.arguments);
                } catch (error) {
                    contents.push(qigFunctionToolFailure(error.message));
                    continue;
                }
                const image = await renderImage(prompt, round);
                if (image?.url) {
                    roundImages.push({ url: image.url, prompt: image.prompt || prompt, index: round });
                    contents.push(qigFunctionToolResult({ prompt: image.prompt || prompt }));
                } else {
                    contents.push(qigFunctionToolFailure(image?.failure));
                }
            }
            saved = { contents, images: roundImages };
            writeArtifact(context.directories, context.job.id, resultKey, saved);
        }
        rendered = rendered || calls.length > 0;
        images.push(...saved.images);
        history.push({ role: 'assistant', content: text, tool_calls: calls.map(call => ({
            id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) },
        })) }, ...calls.map((call, index) => ({ role: 'tool', tool_call_id: call.id, content: saved.contents[index] ?? ALREADY_SENT })));
    }
    return { response: null, images };
}

/** Text the model wrote beside its tool call stays part of the reply. */
function withEarlierText(response, spoken) {
    if (!spoken.length || !response || typeof response !== 'object') return response;
    const text = [...spoken, String(response.text ?? '').trim()].filter(Boolean).join('\n\n');
    return { ...response, text };
}
