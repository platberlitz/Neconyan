import path from 'node:path';
import { readArtifact, writeArtifact, isDefiniteProviderRefusal } from '../jobs/artifacts.js';
import { getJob } from '../jobs/store.js';
import { runChatProfile } from '../generation/service.js';
import { createMacroEnvironment } from '../macros/index.js';
import { capturePromptingContext, promptingMaterial } from '../labs/prompting-context.js';
import { promptingTokenCounter } from '../labs/prompting-suites.js';
import { promptingMemoryPreparation } from '../labs/prompting-memory.js';
import { computeLab } from '../labs/compute.js';
import { captureLabConnection, readLabSettings } from '../labs/sources.js';
import { getSettingsRevision } from '../settings-version.js';
import { readRoleplayChatLocked } from '../generation/roleplay-source.js';
import { withRoleplayAccount } from '../roleplay-store.js';
import { normalizePage } from '../generation/roleplay-workflow-named.js';
import { resolveGenerationProfile, withBindingTemperature } from '../generation/profiles.js';
import { matchesRewriteKey, rewriteControlEvidence, rewriteDigest } from '../../public/scripts/story-rewrite-evidence.js';
import { registerOperation } from './jobs.js';
import { operationError, withOperation } from './store.js';
import { uiText } from '../../public/scripts/ui-text.js';

const PROMPT_LIMIT = 256 * 1024;

function confirmedStory(base, account, locator, rewrite) {
    return withRoleplayAccount(base, account, lease => {
        const saved = readRoleplayChatLocked(lease, locator, { enrolMissing: false, keepFile: true });
        if (saved.records.some(message => !message.is_system && message.extra?.story_mode?.compacted)) {
            throw operationError('A compacted passage was unhidden in chat. Use Show passages in Meownuscript, or turn off story chat context for rewrites.', 409);
        }
        const { index, start, end, selected, swipe } = rewrite.target ?? {};
        const message = saved.records[index + 1];
        if (rewrite.owner !== base.owner || !['instanceId', 'revision', 'rawHash'].every(key => saved[key] === rewrite.source?.[key])
            || !Number.isSafeInteger(index) || index < 0 || message?.is_system || message?.extra?.mewmoryKeepHidden
            || typeof message?.mes !== 'string' || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
            || start < 0 || end <= start || end > message.mes.length || (message.swipe_id ?? 0) !== swipe
            || message.mes.slice(start, end) !== selected) throw operationError(uiText('The saved passage changed. Select it again.'), 409);
        return saved;
    });
}

/** The reply length the person set for the connection in use. */
function savedReplyLength(base) {
    const settings = readLabSettings(base);
    const length = Math.floor(Number(settings.main_api === 'openai' ? settings.oai_settings?.openai_max_tokens : settings.amount_gen));
    return length >= 1 ? Math.min(length, 32768) : 300;
}

/**
 * Freeze a background prompt against the saved solo chat. The instruction is added after the native
 * prompt as a system turn. A saved text profile takes it as a final user turn instead.
 */
export async function captureQuietGeneration(base, account, input = {}) {
    const prompt = typeof input.prompt === 'string' ? input.prompt : '';
    if (!prompt.trim()) throw operationError('Write the background prompt first.', 400);
    if (Buffer.byteLength(prompt) > PROMPT_LIMIT) throw operationError(uiText('The background prompt is too long.'), 413);
    const profileId = typeof input.profileId === 'string' ? input.profileId : '';
    const maxTokens = input.maxTokens ?? (profileId ? 300 : savedReplyLength(base));
    if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 32768) throw operationError('The reply limit is invalid.', 400);
    const locator = input.locator;
    if (!locator || locator.group || typeof locator.avatar !== 'string' || typeof locator.chat !== 'string'
        || path.basename(locator.avatar) !== locator.avatar || path.basename(locator.chat) !== locator.chat) {
        throw operationError(uiText('Background prompts need an open solo chat.'), 409);
    }
    const rewrite = input.storyRewrite;
    const pins = { characterAvatar: locator.avatar, connectionProfileId: profileId || undefined, presets: [] };
    let savedChat, profile, page;
    if (rewrite !== undefined) {
        if (!rewrite || !profileId || !['openai', 'textgenerationwebui'].includes(rewrite.backend)) throw operationError('Choose a supported saved Selection Tools connection.', 409);
        const settings = readLabSettings(base);
        profile = settings.extension_settings?.connectionManager?.profiles?.find(item => item.id === profileId);
        if (!profile || rewrite.owner !== base.owner || input.acknowledgement?.account !== base.owner) throw operationError(uiText('The saved Selection Tools connection or account changed.'), 409);
        if (getSettingsRevision(settings) !== input.acknowledgement?.settingsRevision) {
            throw Object.assign(operationError(uiText('Refresh the saved connection settings.'), 409), { code: 'active_settings_ack_required', notAccepted: true });
        }
        if (rewrite.presetName) pins.presets.push({ apiId: rewrite.backend, name: rewrite.presetName });
        if (rewrite.backend === 'textgenerationwebui' && profile.instruct && !profile.exclude?.includes('instruct')) pins.presets.push({ apiId: 'instruct', name: profile.instruct });
        page = normalizePage(rewrite.page);
        savedChat = confirmedStory(base, account, locator, rewrite);
    }
    const context = capturePromptingContext(base, account, pins, { maxTokens, locator: { group: false, avatar: locator.avatar, chat: locator.chat }, savedChat, quiet: !profileId || Boolean(savedChat) });
    if (rewrite) {
        const material = resolveGenerationProfile(base.directories, context.binding);
        if (context.binding.profileId !== profileId || (material.backend === 'text') !== (rewrite.backend === 'textgenerationwebui')
            || await rewriteControlEvidence(profile, material.preset, material.backend === 'text' ? material.instruct : null) !== rewrite.controls) {
            throw operationError('The saved Selection profile or preset changed. Refresh Role routing.', 409);
        }
        context.binding = withBindingTemperature(context.binding, rewrite.temperature);
        // The text compiler must use this profile's effective instruct state, including an explicit off.
        if (material.backend === 'text') {
            context.templates.instruct = material.instruct;
            context.templates.context = material.context;
            context.snapshot.storyTemplate = material.context?.story_string ?? '';
            context.snapshot.storyPosition = material.context?.story_string_position ?? 0;
        }
    } else await captureLabConnection(base, { profileId, acknowledgement: input.acknowledgement, maxTokens }, context.macros);
    return { account, context, prompt, maxTokens, ...(!profileId && input.page !== undefined ? { page: normalizePage(input.page) } : {}), ...(rewrite ? { rewrite: { ...rewrite, page }, locator } : {}) };
}

export async function runQuietGeneration(context, plan, { generate = runChatProfile } = {}) {
    const saved = readArtifact(context.directories, context.job.id, 'quiet-reply');
    if (saved !== undefined) return saved;
    const active = plan.context.binding.kind === 'active';
    // Active prompts saved under the old name were built differently and never sent.
    const captureName = active ? 'quiet-active-capture' : 'quiet-capture';
    let capture = readArtifact(context.directories, context.job.id, captureName);
    const text = plan.context.environment?.apiType === 'tc';
    if (capture === undefined) {
        const material = promptingMaterial(context.directories, plan.context);
        const tokenCount = await promptingTokenCounter(context, plan.context, material);
        capture = await computeLab('prompting.capture', { context: plan.context, material, scene: [],
            userMessage: text && !active && !plan.rewrite ? plan.prompt : '', ...(plan.rewrite ? { storyRewrite: { page: plan.rewrite.page, prompt: plan.prompt } } : {}),
            ...(active ? { quiet: { page: plan.page ?? [], prompt: plan.prompt } } : {}) }, context.signal,
        { tokenCount, prepareMemory: promptingMemoryPreparation(context, plan.context, tokenCount.tokenizer) });
        writeArtifact(context.directories, context.job.id, captureName, capture);
    }
    await context.progress({ stage: 'Writing the background reply', completed: 0, total: 1 });
    // The active connection takes the finished prompt as it is. It would otherwise fill macros and add the instruct template again.
    const request = active ? { messages: capture.messages ?? [], ...(capture.messages ? { preparedMessages: true } : { preparedText: capture.combinedPrompt }) } : {
        messages: capture.messages ? plan.rewrite ? capture.messages : [...capture.messages, { role: 'system', content: plan.prompt }]
            : [{ role: 'user', content: capture.combinedPrompt }],
        rawOptions: { includePreset: true, includeInstruct: !capture.combinedPrompt },
    };
    let reply;
    try {
        reply = await generate({ context: { owner: context.owner, directories: context.directories }, jobContext: context,
            binding: plan.context.binding, ...request, maxTokens: plan.maxTokens, signal: context.signal, stepNamespace: 'quiet',
            macroEnvironment: createMacroEnvironment(plan.context.macros), userName: plan.context.macros.names.user,
            characterName: plan.context.macros.names.char,
            beforeDispatch: () => {
                if (plan.rewrite) {
                    confirmedStory(context, plan.account, plan.locator, plan.rewrite);
                    resolveGenerationProfile(context.directories, plan.context.binding);
                }
                return withOperation(context, () => {});
            } });
    } catch (error) {
        if (error?.code !== 'PROVIDER_OUTCOME_UNKNOWN'
            && getJob(context.directories, context.job.id)?.recoverability !== 'unknown-outcome'
            && isDefiniteProviderRefusal(error?.providerStatus ?? error?.status)) {
            error.operationRefused = true;
        }
        throw error;
    }
    const result = { text: typeof reply === 'string' ? reply : String(reply?.text ?? '') };
    if (!result.text.trim()) throw Object.assign(operationError('The model returned an empty reply.', 422), { operationRefused: true });
    writeArtifact(context.directories, context.job.id, 'quiet-reply', result);
    await context.progress({ stage: 'Background reply saved', completed: 1, total: 1 });
    return result;
}

registerOperation('quiet-generation', {
    label: 'Write a background reply',
    async authorize(_request, input, key) {
        if (input.storyRewrite === undefined) return;
        const intent = { ...input };
        delete intent.acknowledgement;
        if (!matchesRewriteKey(key, await rewriteDigest(intent))) {
            throw operationError('The retained key does not match this story rewrite.', 409);
        }
    },
    capture: captureQuietGeneration,
    run: runQuietGeneration,
});
