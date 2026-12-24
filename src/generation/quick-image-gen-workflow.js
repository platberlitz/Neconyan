import path from 'node:path';
import { appendWorldInfoToRequest, dedupePromptTags } from '../../public/scripts/extensions/quick-image-gen/lib/prompt-pipeline.js';
import { buildImagePromptInstruction, buildSceneDescriptionInstruction, cleanImagePrompt, cleanSceneDescription,
    QIG_ARTISTS } from '../../public/scripts/extensions/quick-image-gen/lib/prompt-instructions.js';
import { getProviderNegativePrompt } from '../../public/scripts/extensions/quick-image-gen/lib/provider-capabilities.js';
import { readArtifact, writeArtifact } from '../jobs/artifacts.js';
import { registerHandler } from '../jobs/runner.js';
import { roleplayError, roleplayHash, roleplaySettingsHash, withRoleplayAccount } from '../roleplay-store.js';
import { assertRoleplaySourceLocked } from './roleplay-source.js';
import { admitNativeMediaJob, ensureNativeMediaDirectory, finishNativeMediaJob, mediaDirectoryEvidence,
    publishNativeMediaFile, withNativeMediaReceipt } from './media-jobs.js';
import { readSavedImageSettings } from './quick-image-gen-request.js';
import { generateQuickImageGenJobImage } from './quick-image-gen-job.js';
import { prepareConversationScopedImagePrompt } from './quick-image-gen-scoped.js';
import { runQuickImageTextStep } from './quick-image-gen-text.js';
import { prepareRoleplayWorldInfo } from './world-info.js';
import { buildSavedProxyImageContext } from './quick-image-gen-proxy.js';
import { freezeQuickImageReferenceSources } from './quick-image-gen-reference.js';
import { QIG_FUNCTION_TOOL_NAME } from '../../public/scripts/extensions/quick-image-gen/lib/function-tool.js';
import { uiText } from '../../public/scripts/ui-text.js';

const fail = (message, code = 'QIG_RESULT_RECOVERY') => roleplayError(code, message, 409);
// A changed chat or settings stops the reply that asked for the picture; only the picture itself may fail quietly.
const stopsReply = error => /^(ROLEPLAY|MEDIA|JOB)_/.test(error?.code ?? '') || ['QIG_SOURCE_CHANGED', 'QIG_SETTINGS_CHANGED', 'QIG_RESULT_RECOVERY'].includes(error?.code);

export function admitQuickImageJob(base, account, { operationKey, source, request }) {
    if (request?.version !== 1 || roleplayHash(request.account) !== roleplayHash({ accountId: account.accountId, dataEpoch: account.dataEpoch })) {
        throw fail('The image request belongs to another account.', 'QIG_INPUT_INVALID');
    }
    return admitNativeMediaJob(base, account, { operationKey, source, request, kind: 'images',
        target: { kind: 'images', id: source.instanceId, branchId: request.avatar } });
}

export function admitQuickImageToolJob(base, account, { operationKey, source, request }) {
    if (request?.version !== 1 || request.tool !== QIG_FUNCTION_TOOL_NAME || typeof request.callId !== 'string' || !request.callId
        || roleplayHash(request.account) !== roleplayHash({ accountId: account.accountId, dataEpoch: account.dataEpoch })) {
        throw fail('The image tool request is invalid.', 'QIG_INPUT_INVALID');
    }
    return admitNativeMediaJob(base, account, { operationKey, source, request, kind: 'image-tool',
        target: { kind: 'image-tool', id: source.instanceId, branchId: operationKey } });
}

function draw(random, length) {
    const value = random();
    if (!Number.isFinite(value) || value < 0 || value >= 1) throw fail('The image random choice is invalid.');
    return Math.floor(value * length);
}

function fixedSeed(value) {
    if (value == null || String(value).trim() === '' || !Number.isFinite(Number(value)) || Number(value) < 0) return null;
    return Math.min(0xffffffff, Math.floor(Number(value)));
}

function expandWildcards(value, random) {
    return value.replace(/\{([^{}]+)\}/g, (whole, choices) => {
        if (!choices.includes('|')) return whole;
        const items = choices.split('|');
        return items[draw(random, items.length)];
    });
}

function acceptedImageRequest(context, kind) {
    const request = context.job.intent?.request;
    if (context.job.intent?.kind !== kind || request?.version !== 1 || !request.snapshot || !request.scene
        || !Number.isSafeInteger(request.batchCount) || request.batchCount < 1 || request.batchCount > 10
        || (kind === 'image-tool') !== (request.tool === QIG_FUNCTION_TOOL_NAME)
        || kind === 'image-tool' && (typeof request.callId !== 'string' || !request.callId)) {
        throw fail('The accepted image workflow is invalid.', 'QIG_INPUT_INVALID');
    }
    return request;
}

/** Full prompt passes, saved lore, styling and per-image choices finish independently of any page. */
async function renderQuickImages(context, request, { generateText, fetchImpl = fetch, random = Math.random,
    wait, afterPublication } = {}) {
    const base = { owner: context.owner, directories: context.directories };
    const account = request.account;
    const identity = roleplayHash(context.job.intent);
    const parents = request.parents.map(parent => ({ relative: parent.relative, after: ensureNativeMediaDirectory(context, parent) }));
    const checkSource = lease => {
        context.signal.throwIfAborted();
        assertRoleplaySourceLocked(lease, context.job.intent.source);
        if (roleplaySettingsHash(readSavedImageSettings(context.directories)) !== request.settingsHash) throw fail(uiText('The saved image settings changed.'), 'QIG_SETTINGS_CHANGED');
        freezeQuickImageReferenceSources({ ...context, referenceSources: request.snapshot.quickImageGenReferenceSources });
        for (const parent of parents) if (roleplayHash(mediaDirectoryEvidence(path.join(context.directories.root, parent.relative))) !== roleplayHash(parent.after)) {
            throw fail('The accepted image destination changed.', 'QIG_SOURCE_CHANGED');
        }
    };
    const withAccount = operation => withRoleplayAccount(base, account, operation);
    const read = name => withAccount(() => {
        const saved = readArtifact(context.directories, context.job.id, name);
        if (saved === undefined) return undefined;
        const { hash, ...data } = saved ?? {};
        if (hash !== roleplayHash(data) || data.identity !== identity) throw fail('The saved image workflow evidence changed.');
        return data;
    });
    const save = (name, value) => withAccount(() => {
        const data = { identity, ...value };
        const output = { ...data, hash: roleplayHash(data) };
        const previous = readArtifact(context.directories, context.job.id, name);
        if (previous !== undefined && roleplayHash(previous) !== roleplayHash(output)) throw fail('The saved image workflow input cannot be replaced.');
        if (previous === undefined) writeArtifact(context.directories, context.job.id, name, output);
        return data;
    });
    let prompt = read('image:prompt');
    if (!prompt) {
        withAccount(checkSource);
        if (request.reviewed) {
            prompt = save('image:prompt', { positive: request.reviewed.positive, negative: getProviderNegativePrompt(request.provider, request.reviewed.negative),
                seedOverride: null, reviewed: true });
        } else {
            let choices = read('image:prompt-choices');
            if (!choices) choices = save('image:prompt-choices', { artist: request.options.llmAddArtist
                ? QIG_ARTISTS[draw(random, QIG_ARTISTS.length)] : '' });
            let lore = read('image:world-info');
            if (lore === undefined && request.worldInfo) {
                const selection = await prepareRoleplayWorldInfo(base, request.worldInfo, {
                    macros: request.snapshot.macros, promptChat: [request.scene, ...request.worldInfo.chat],
                    chatLength: (request.worldInfo.chatLength ?? request.worldInfo.chat.length) + 1, random,
                });
                if (selection.hookEvents.actions.length) throw fail('The image lore selection needs its native Quick Reply action.', 'QIG_CONTRIBUTOR_PENDING');
                const text = selection.activeLore.map(entry => `[${entry.title}]\n${entry.content}`).join('\n\n');
                withAccount(checkSource);
                lore = save('image:world-info', { selection, text });
            }
            let sourceText = request.scene;
            if (request.options.useLLMPrompt && request.options.twoStepPrompt && request.mode === 'scene') {
                const instruction = appendWorldInfoToRequest(buildSceneDescriptionInstruction(request.options, request.scene,
                    request.profile, { isMultiMessage: request.isMultiMessage }), lore?.text || '');
                const response = await runQuickImageTextStep(context, { base, account, effectId: 'manual', stage: 'scene-description',
                    instruction, snapshot: request.snapshot, beforeDispatch: checkSource, generate: generateText });
                sourceText = cleanSceneDescription(response.text);
                if (!sourceText) throw fail(uiText('The image scene description contains no usable text.'), 'QIG_TEXT_INVALID');
            }
            let generatedPrompt = sourceText;
            if (request.options.useLLMPrompt) {
                const instruction = appendWorldInfoToRequest(buildImagePromptInstruction(request.options, sourceText,
                    request.profile, { isMultiMessage: request.isMultiMessage && !request.options.twoStepPrompt, artist: choices.artist }), lore?.text || '');
                const response = await runQuickImageTextStep(context, { base, account, effectId: 'manual', stage: 'image-prompt',
                    instruction, snapshot: request.snapshot, prefill: request.snapshot.quickImageGenTextAI.prefill,
                    beforeDispatch: checkSource, generate: generateText });
                generatedPrompt = cleanImagePrompt(response.text, response.prefill, request.profile, sourceText);
                if (!generatedPrompt) throw fail(uiText('The image prompt contains no usable text.'), 'QIG_TEXT_INVALID');
            }
            const styled = await prepareConversationScopedImagePrompt(context, { effectId: 'manual', prompt: generatedPrompt,
                negative: request.negative, snapshot: request.snapshot, matchText: request.scene, llmSceneText: request.scene,
                expectedAccount: account, assertSourceLocked: checkSource, generateClassifier: generateText });
            prompt = save('image:prompt', { positive: dedupePromptTags(styled.prompt),
                negative: dedupePromptTags(getProviderNegativePrompt(request.provider, styled.negative)),
                seedOverride: styled.seedOverride ?? null, reviewed: false });
        }
    }
    if (typeof prompt.positive !== 'string' || !prompt.positive.trim() || typeof prompt.negative !== 'string') throw fail('The saved final image prompt is invalid.');
    let plan = read('image:batch');
    if (!plan) {
        const seed = prompt.seedOverride ?? fixedSeed(request.seed);
        const baseSeed = request.options.sequentialSeeds && request.batchCount > 1 ? seed ?? draw(random, 2147483647) : seed;
        const items = Array.from({ length: request.batchCount }, (_, index) => ({ index,
            seed: request.options.sequentialSeeds && request.batchCount > 1 ? (baseSeed + index) >>> 0 : baseSeed ?? draw(random, 2147483647),
            positive: expandWildcards(prompt.positive, random), negative: expandWildcards(prompt.negative, random) }));
        withAccount(checkSource);
        plan = save('image:batch', { promptHash: roleplayHash(prompt), items });
    }
    if (plan.promptHash !== roleplayHash(prompt) || !Array.isArray(plan.items) || plan.items.length !== request.batchCount
        || plan.items.some((item, index) => item.index !== index || !Number.isSafeInteger(item.seed) || item.seed < 0
            || item.seed > 0xffffffff || typeof item.positive !== 'string' || !item.positive.trim() || typeof item.negative !== 'string')) {
        throw fail('The saved image batch choices are invalid.');
    }
    const outputs = [];
    for (const item of plan.items) {
        context.signal.throwIfAborted();
        const image = await generateQuickImageGenJobImage(context, { effectId: `image:${item.index}`, prompt: item.positive,
            negative: item.negative, seedOverride: item.seed, batch: { index: item.index, count: plan.items.length },
            expectedAccount: account, settingsFingerprint: request.snapshot.quickImageGenSettingsFingerprint, assertSourceLocked: checkSource,
            characterScope: request.snapshot.quickImageGenCharacterScope,
            referenceSources: request.snapshot.quickImageGenReferenceSources,
            ...(request.provider === 'proxy' ? { proxyContext: buildSavedProxyImageContext(request.snapshot), proxyReferences: request.proxyReferences } : {}),
            fetch: fetchImpl, wait });
        const name = `qig-${roleplayHash([context.job.id, item.index])}.${image.format}`;
        const relative = `${request.relativeDirectory}/${name}`;
        const after = publishNativeMediaFile(context, { relative, before: null, bytes: Buffer.from(image.base64, 'base64'),
            checkLocked: lease => {
                assertRoleplaySourceLocked(lease, context.job.intent.source);
                for (const parent of parents) if (roleplayHash(mediaDirectoryEvidence(path.join(context.directories.root, parent.relative))) !== roleplayHash(parent.after)) throw fail('The image destination was replaced.', 'QIG_SOURCE_CHANGED');
            } });
        outputs.push({ index: item.index, seed: item.seed, url: `/${relative.split('/').map(encodeURIComponent).join('/')}`,
            rawHash: after.rawHash, promptHash: roleplayHash({ positive: item.positive, negative: item.negative }) });
        await afterPublication?.(item.index);
    }
    save('image:result', { outputs });
    return { outputs, prompt };
}

const savedResult = context => withNativeMediaReceipt(context, ({ value }) => value.state === 'closed' ? value.result : null, { checkSource: false });

export async function runQuickImageJob(context, options = {}) {
    const request = acceptedImageRequest(context, 'images');
    const prior = savedResult(context);
    if (prior) return { result: prior };
    const { outputs } = await renderQuickImages(context, request, options);
    return finishNativeMediaJob(context, { outputs, promptArtifact: 'image:prompt', batchArtifact: 'image:batch' });
}

/** A model's generate_image call: the parent reply waits for this saved answer, so a failed picture still finishes. */
export async function runQuickImageToolJob(context, options = {}) {
    const declined = context.job.intent?.request;
    const request = context.job.intent?.kind === 'image-tool' && typeof declined?.failure === 'string'
        && declined.tool === QIG_FUNCTION_TOOL_NAME && typeof declined.callId === 'string' ? declined : acceptedImageRequest(context, 'image-tool');
    const prior = savedResult(context);
    if (prior) return { result: prior };
    const answer = result => finishNativeMediaJob(context, { tool: QIG_FUNCTION_TOOL_NAME, callId: request.callId, result });
    if (typeof request.failure === 'string') return answer({ status: 'failed', message: request.failure });
    let rendered;
    try {
        rendered = await renderQuickImages(context, request, options);
    } catch (error) {
        if (context.signal?.aborted || stopsReply(error)) throw error;
        return answer({ status: 'failed', message: String(error?.message || error || 'Image generation failed.').slice(0, 300) });
    }
    return answer({ status: 'success', prompt: rendered.prompt.positive.slice(0, 4000),
        chatImageInput: request.chatImageInput ?? 'display-only',
        images: rendered.outputs.map(output => ({ url: output.url, seed: output.seed })) });
}

registerHandler('media.images', runQuickImageJob);
registerHandler('media.image-tool', runQuickImageToolJob);
