import { Buffer } from 'node:buffer';

import { providerNotDispatched, providerStep, readArtifact, writeArtifact } from '../jobs/artifacts.js';
import { getJob } from '../jobs/store.js';
import { roleplayHash } from '../roleplay-store.js';
import { extractProviderImageSource } from '../../public/scripts/extensions/quick-image-gen/lib/provider-adapters.js';
import { validateReplicateSdxlVersion } from '../../public/scripts/extensions/quick-image-gen/lib/provider-capabilities.js';
import { detectImageFormat } from '../../public/scripts/extensions/quick-image-gen/lib/image-metadata.js';
import { abortableSleep, buildCivitaiWorkflowBody, createHostedProviderDeadline, fetchCivitaiOutput,
    getCivitaiWorkflowImageUrls, getRetryAfterMs, isTransientProviderStatus, parseCivitaiLoras,
} from '../../public/scripts/extensions/quick-image-gen/lib/hosted-provider.js';
import { readResponseArrayBuffer, readResponseText } from '../../public/scripts/extensions/quick-image-gen/lib/security.js';
import { buildPixaiImageRequestFromSettings, pollPixaiTask, PIXAI_CREATE_URL } from '../../public/scripts/extensions/quick-image-gen/lib/pixai.js';
import { buildPixaiEditRequest, createPixaiEditTask, pixaiEditFromSettings, pixaiEditHasMediaIds,
    withPlaceholderPixaiMediaIds } from '../../public/scripts/extensions/quick-image-gen/lib/pixai-editing.js';
import { QUEUED_IMAGE_PROVIDERS } from './quick-image-gen-config.js';
import { resolveQueuedPixaiMediaIds } from './quick-image-gen-pixai-edit.js';
import { buildKieImageRequestFromSettings, createKieTask, getKieReferenceLimit, KIE_CREATE_URL, pollKieTask,
    uploadKieReference } from '../../public/scripts/extensions/quick-image-gen/lib/kie.js';
import { prepareQuickImageReference } from './quick-image-gen-reference.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';
import { uiText } from '../../public/scripts/ui-text.js';

const fail = (message, code = 'QIG_PROVIDER_ERROR') => Object.assign(new Error(message), { status: 409, code });
const endpoint = Object.freeze({
    replicate: 'https://api.replicate.com/v1/predictions',
    civitai: 'https://orchestration.civitai.com/v2/consumer/workflows',
    pixai: PIXAI_CREATE_URL,
    kie: KIE_CREATE_URL,
});
const KEY_FIELDS = Object.freeze({ replicate: 'replicateKey', civitai: 'civitaiKey', pixai: 'pixaiKey', kie: 'kieKey' });

export { QUEUED_IMAGE_PROVIDERS };

const kieSources = settings => getKieReferenceLimit(settings.kieModel) && Array.isArray(settings.kieRefImages) ? settings.kieRefImages : [];

/** The uploads are free, so they run before the paid submission; the accepted body keeps their addresses. */
async function buildQueuedKieBody(context, { effectId, settings, input, fingerprint, withAccount, readSettingsLocked, fetchImpl, signal }) {
    const apiKey = providerKey('kie', settings);
    const urls = [];
    for (const [index, source] of kieSources(settings).entries()) {
        const { bytes, format } = await prepareQuickImageReference(context, { name: `input:quick-image:${effectId}:kie-reference:${index}`,
            source, fingerprint, withAccount, readSettingsLocked, fetchImpl });
        urls.push(await uploadKieReference({ dataUrl: `data:${format.mime};base64,${Buffer.from(bytes).toString('base64')}`,
            fileName: `qig-${effectId.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 80)}-${index + 1}.${format.ext}`,
            apiKey, fetchImpl, signal, createError: fail }));
    }
    return buildKieImageRequestFromSettings(settings, input.prompt, input.negative, settings.seed, urls).body;
}

/** A PixAI request with its edit: the body to persist and the address it is posted to. */
function buildQueuedPixaiRequest(settings, prompt, negative) {
    const edit = pixaiEditFromSettings(settings);
    if (!edit) return { ...buildPixaiImageRequestFromSettings(settings, prompt, negative, settings.seed), url: PIXAI_CREATE_URL };
    // The media IDs are unknown until the free uploads ran; placeholders check everything else about the request.
    const request = buildPixaiEditRequest({ edit: withPlaceholderPixaiMediaIds(edit), settings, prompt, negative, seed: settings.seed });
    return { body: request.body, effectiveParameters: request.effectiveParameters, url: request.url };
}

/** Build only the input that may be persisted, never the account's private API key. */
export function buildQueuedImageRequest(provider, settings, prompt, negative) {
    const seed = settings.seed;
    if (!Number.isSafeInteger(seed) || seed < 0) throw fail('The saved image seed is invalid.', 'QIG_INVALID_INPUT');
    if (provider === 'replicate') {
        return { version: validateReplicateSdxlVersion(settings.replicateModel), input: {
            prompt, negative_prompt: negative,
            width: Number(settings.width) || 1024, height: Number(settings.height) || 1024,
            num_inference_steps: Number(settings.steps) || 25, guidance_scale: Number(settings.cfgScale) || 7,
            seed, num_outputs: 1,
            scheduler: ({ euler_a: 'K_EULER_ANCESTRAL', euler: 'K_EULER',
                'dpm++_2m': 'DPMSolverMultistep', 'dpm++_sde': 'DPM++SDE',
                ddim: 'DDIM', lms: 'K_LMS', heun: 'K_HEUN' })[settings.sampler] || 'K_EULER',
        } };
    }
    if (provider === 'civitai') {
        try {
            return buildCivitaiWorkflowBody({ model: settings.civitaiModel, prompt, negativePrompt: negative,
                sampler: settings.civitaiScheduler || settings.sampler, steps: Number(settings.steps) || 25,
                cfgScale: Number(settings.cfgScale) || 7, width: Number(settings.width) || 1024,
                height: Number(settings.height) || 1024, seed, loras: parseCivitaiLoras(settings.civitaiLoras) });
        } catch (error) {
            throw fail(error.message, 'QIG_INVALID_INPUT');
        }
    }
    if (provider === 'pixai') {
        try {
            return buildQueuedPixaiRequest(settings, prompt, negative).body;
        } catch (error) {
            throw fail(error.message, 'QIG_INVALID_INPUT');
        }
    }
    if (provider === 'kie') {
        // Upload addresses do not exist yet; the saved sources stand in for them while the request is checked.
        try {
            return buildKieImageRequestFromSettings(settings, prompt, negative, seed, kieSources(settings)).body;
        } catch (error) {
            throw fail(error.message, 'QIG_INVALID_INPUT');
        }
    }
    throw fail('This provider cannot submit a queued image.', 'QIG_PROVIDER_UNSUPPORTED');
}

function providerKey(provider, settings) {
    const value = settings[KEY_FIELDS[provider]];
    if (typeof value !== 'string' || !value.trim()) throw fail(uiText('The saved image provider key is unavailable.'), 'QIG_MISSING_KEY');
    return value.trim();
}

function imageFromResponse(response) {
    return readResponseArrayBuffer(response).then(value => {
        const bytes = Buffer.from(value);
        const format = detectImageFormat(bytes);
        if (!format) throw fail('The queued provider returned an unsupported image.', 'QIG_BAD_IMAGE');
        return { base64: bytes.toString('base64'), format: format.ext === 'jpeg' ? 'jpg' : format.ext };
    });
}

async function json(response) {
    try { return JSON.parse(await readResponseText(response, 1024 * 1024)); } catch {
        throw fail('The queued provider returned invalid JSON.');
    }
}

function checkResponse(response, action) {
    if (!response.ok) throw fail(formatLocaleSlots(uiText('The queued provider ${0} failed with HTTP ${1}.'), action, response.status));
}

/** The submit receipt is separate from subsequent read-only polling. */
export async function generateQueuedImageJob(context, { effectId, input, settings, fingerprint, fetchImpl,
    readSettings, materializeSource, wait = abortableSleep, referenceContext = context, withAccount, readSettingsLocked } = {}) {
    const provider = input.provider;
    const name = `quick-image:${effectId}`;
    const scoped = { ...settings, seed: input.seed };
    let request;
    if (provider === 'pixai') {
        // The edit's pictures need PixAI media IDs. Those uploads are free, so they run before the paid submission.
        let edit = pixaiEditFromSettings(scoped);
        if (edit && !pixaiEditHasMediaIds(edit)) {
            edit = await resolveQueuedPixaiMediaIds(referenceContext, { effectId, edit, apiKey: providerKey(provider, settings),
                fingerprint, withAccount, readSettingsLocked, fetchImpl });
        }
        request = buildQueuedPixaiRequest(edit ? { ...scoped, pixaiEdit: edit } : scoped, input.prompt, input.negative);
    }
    let body = request ? request.body : buildQueuedImageRequest(provider, scoped, input.prompt, input.negative);
    const sourceHash = roleplayHash({ fingerprint, provider, prompt: input.prompt, negative: input.negative, body });
    const inputName = `input:${name}:queued`;
    const savedInput = readArtifact(context.directories, context.job.id, inputName);
    if (savedInput !== undefined) {
        const { hash, ...data } = savedInput ?? {};
        if (data.sourceHash !== sourceHash || data.provider !== provider || hash !== roleplayHash(data)) {
            throw fail('The queued image input does not match the accepted request.', 'QIG_RESULT_RECOVERY');
        }
    } else {
        if (provider === 'kie' && kieSources(scoped).length) {
            body = await buildQueuedKieBody(referenceContext, { effectId, settings: scoped, input, fingerprint, withAccount,
                readSettingsLocked, fetchImpl, signal: context.signal });
        }
        const data = { sourceHash, provider, body };
        writeArtifact(context.directories, context.job.id, inputName, { ...data, hash: roleplayHash(data) });
    }
    const submitStep = `${name}:submit`;
    if (readArtifact(context.directories, context.job.id, `provider:${submitStep}`) === undefined
        && getJob(context.directories, context.job.id)?.resume === `provider:${submitStep}`) {
        throw fail('The queued image submission outcome is unknown and cannot be repeated automatically.', 'QIG_RESULT_RECOVERY');
    }
    const deadline = createHostedProviderDeadline(context.signal, settings.hostedTimeout, provider);
    try {
        const submission = await providerStep(context, submitStep, async () => {
            if (roleplayHash(readSettings()) !== fingerprint) {
                throw providerNotDispatched(fail('The queued provider settings changed before submission.', 'QIG_SETTINGS_CHANGED'));
            }
            if (provider === 'pixai') {
                const id = await createPixaiEditTask({ url: request?.url ?? PIXAI_CREATE_URL, body: savedInput?.body ?? body,
                    apiKey: providerKey(provider, settings), fetchImpl, signal: deadline.signal, createError: fail });
                return { id, sourceHash };
            }
            if (provider === 'kie') {
                const id = await createKieTask({ body: savedInput?.body ?? body, apiKey: providerKey(provider, settings),
                    fetchImpl, signal: deadline.signal, createError: fail });
                return { id, sourceHash };
            }
            const url = `${endpoint[provider]}${provider === 'civitai' ? '?wait=0' : ''}`;
            const response = await fetchImpl(url, { method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${providerKey(provider, settings)}` },
                body: JSON.stringify(savedInput?.body ?? body), signal: deadline.signal, redirect: 'error' });
            checkResponse(response, 'submission');
            const result = await json(response);
            const id = result?.id;
            if (typeof id !== 'string' || !id.trim() || id.length > 256 || /[\r\n]/.test(id)) {
                throw fail(uiText('The queued provider did not return an image request ID.'));
            }
            return { id, sourceHash };
        });
        if (submission?.sourceHash !== sourceHash || typeof submission.id !== 'string' || !submission.id) {
            throw fail('The saved queued image submission needs recovery.', 'QIG_RESULT_RECOVERY');
        }
        const key = providerKey(provider, settings);
        if (provider === 'pixai') {
            const source = await pollPixaiTask({ taskId: submission.id, apiKey: key, fetchImpl,
                signal: deadline.signal, wait, createError: fail });
            // Await the image body before finally removes timeout and cancellation protection.
            return await materializeSource(source, fetchImpl, deadline.signal, provider, key);
        }
        if (provider === 'kie') {
            const [source] = await pollKieTask({ taskId: submission.id, apiKey: key, fetchImpl,
                signal: deadline.signal, wait, createError: fail });
            return await materializeSource(source, fetchImpl, deadline.signal, provider, key);
        }
        while (true) {
            await wait(1500, deadline.signal);
            const url = `${endpoint[provider]}/${encodeURIComponent(submission.id)}`;
            const status = await fetchImpl(url, { method: 'GET', headers: { Authorization: `Bearer ${key}` },
                signal: deadline.signal, redirect: 'error' });
            if (!status.ok && isTransientProviderStatus(status.status)) {
                await wait(getRetryAfterMs(status), deadline.signal);
                continue;
            }
            checkResponse(status, 'polling');
            const result = await json(status);
            const state = String(result?.status || '').toLowerCase();
            if (state === 'succeeded') {
                // Await the image body before finally removes timeout and cancellation protection.
                if (provider === 'replicate') {
                    const source = extractProviderImageSource({ output: result.output });
                    if (!source) throw fail(uiText('Replicate completed without an image.'), 'QIG_BAD_IMAGE');
                    return await materializeSource(source, fetchImpl, deadline.signal, provider, key);
                }
                const url = getCivitaiWorkflowImageUrls(result)[0];
                if (!url) throw fail(uiText('CivitAI completed without an image.'), 'QIG_BAD_IMAGE');
                const output = await fetchCivitaiOutput(url, key, { fetchImpl, signal: deadline.signal });
                checkResponse(output, 'download');
                return await imageFromResponse(output);
            }
            if (['failed', 'expired', 'canceled', 'cancelled'].includes(state)) throw fail(`The queued image request ${state}.`);
        }
    } finally {
        deadline.dispose();
    }
}
