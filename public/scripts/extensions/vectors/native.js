import { getActiveGenerationAcknowledgement, saveChatConditional, saveSettings } from '../../../script.js';
import { getContext } from '../../extensions.js';
import { getCurrentUserHandle } from '../../user.js';
import { getOperationClient, mountOperationRecovery } from '../../operations-client.js';
import { generateWebLlmChatPrompt, isWebLlmSupported } from '../shared.js';
import { WebLlmVectorProvider } from './webllm.js';
import { uiText } from '../../ui-text.js';

const active = new Map();
const localResults = new Map();
const webllm = new WebLlmVectorProvider();

function locator() {
    const context = getContext();
    const chat = context.getCurrentChatId();
    if (!chat) return null;
    if (context.groupId != null) return { group: true, chat };
    const avatar = context.characters[context.characterId]?.avatar;
    return avatar ? { group: false, avatar, chat } : null;
}

async function handleBrowserWork(client, key, signal) {
    const record = await client.read(key);
    const work = record.browserWork;
    if (!work) return;
    signal?.throwIfAborted();
    if (!isWebLlmSupported()) throw new Error(uiText('Open this saved vector operation in a browser with WebLLM support to finish its local model step.'));
    const cacheKey = `${getCurrentUserHandle()}:${work.id}`;
    let computation = localResults.get(cacheKey);
    if (!computation) {
        computation = (async () => {
            if (work.kind === 'webllm.embedding') return webllm.embedTexts(work.input.texts, work.input.model);
            if (work.kind === 'webllm.summary') return generateWebLlmChatPrompt(work.input.messages);
            throw new Error(uiText('The saved browser computation is unsupported.'));
        })();
        localResults.set(cacheKey, computation);
        computation.catch(() => localResults.delete(cacheKey));
    }
    const result = await computation;
    signal?.throwIfAborted();
    await client.request(`/api/operations/records/${encodeURIComponent(key)}/browser-result`, {
        method: 'POST', body: JSON.stringify({ id: work.id, result }),
    });
    localResults.delete(cacheKey);
}

/** The only page-owned part of a native reply is its explicitly selected WebLLM computation. */
export async function serviceVectorBrowserWork(job, { signal } = {}) {
    if (job.type !== 'operations.vectors' || job.state !== 'waiting' || !job.resume?.browserId || job.cancellation?.requested) return;
    const client = await getOperationClient();
    await handleBrowserWork(client, job.intent.operations.key, signal);
}

/**
 * Neconyan: `isBusy` returns true while a reply, a server Roleplay job or Agents may still write the chat.
 * Saving it then would change the source they work from, so the work is put off with an error marked
 * `deferred` before anything is saved or sent.
 */
export async function runVectorWork(action, input = {}, { signal, onProgress, automatic = false, isBusy } = {}) {
    const owner = getCurrentUserHandle();
    const selected = locator();
    const scope = `vectors:${action}:${JSON.stringify({ selected, ...input })}`;
    const activeKey = `${owner}:${scope}`;
    if (active.has(activeKey)) return active.get(activeKey);
    // A purge names its own collections. The open chat can be the one that was just deleted, so it is neither saved nor compared.
    const purging = action === 'purge';
    const client = await getOperationClient();
    const promise = client.run(purging ? 'vector-purge' : 'vectors', purging ? input : { ...input, action }, {
        scope, signal, prepareInput: async value => {
            const moved = () => owner !== getCurrentUserHandle() || !purging && JSON.stringify(selected) !== JSON.stringify(locator());
            if (moved()) throw new Error(uiText('The account or chat changed before vector work was accepted.'));
            if (isBusy?.()) throw Object.assign(new Error(uiText('The chat is still being written, so vector work waits for it.')), { deferred: true });
            if (!automatic && !await saveSettings(0, { returnResult: true })) throw new Error(uiText('Save the vector settings before starting this work.'));
            if (selected && !purging) await saveChatConditional({ throwOnError: true, throwOnPromptError: true });
            if (moved()) throw new Error('The account or chat changed before vector work was accepted.');
            const settings = getContext().extensionSettings.vectors || {};
            const maySummarize = ['sync-chat', 'prompt'].includes(action) || action === 'query' && input.queryKind === 'chat';
            const acknowledgement = maySummarize && settings.summarize && settings.summary_source !== 'webllm' ? getActiveGenerationAcknowledgement() : null;
            return purging ? value : { ...value, ...(selected ? { locator: selected } : {}), acknowledgement };
        },
        onProgress: async (progress, job) => {
            await onProgress?.(progress, job);
            if (job.state === 'waiting' && job.resume?.browserId) await handleBrowserWork(client, job.intent.operations.key, signal);
        },
    }).then(record => record.result);
    active.set(activeKey, promise);
    try { return await promise; } finally { active.delete(activeKey); }
}

export function mountSavedVectorWork(container, { onResult = () => {} } = {}) {
    const wrapper = document.createElement('div');
    const select = document.createElement('select'); select.className = 'text_pole'; select.setAttribute('aria-label', 'Saved vector work');
    const stop = document.createElement('button'); stop.type = 'button'; stop.className = 'menu_button'; stop.textContent = 'Stop vector work'; stop.style.display = 'none';
    const status = document.createElement('div'); status.setAttribute('role', 'status');
    wrapper.append(select, stop, status); container.append(wrapper); mountOperationRecovery(wrapper);
    const ready = getOperationClient();
    let controller;
    const refresh = async () => {
        if (controller) return;
        const client = await ready;
        const records = [...await client.list('vectors'), ...await client.list('vector-purge')].sort((a, b) => b.createdAt - a.createdAt);
        const selected = select.value;
        select.replaceChildren(new Option('Choose saved vector work', ''), ...records.map(record => new Option(`${record.label} · ${new Date(record.createdAt).toLocaleString()} · ${record.state}`, record.key)));
        if (records.some(record => record.key === selected)) select.value = selected;
    };
    const report = error => { status.textContent = error.cancelled ? 'Vector work stopped.' : error.message; };
    select.addEventListener('focus', () => { void refresh().catch(report); });
    stop.addEventListener('click', () => controller?.abort('user-stop'));
    select.addEventListener('change', async () => {
        if (controller || !select.value) return;
        controller = new AbortController(); select.disabled = true; stop.style.display = '';
        try {
            const client = await ready;
            const record = await client.observe(await client.read(select.value), { signal: controller.signal,
                onProgress: async (_progress, job) => {
                    status.textContent = job.stage;
                    if (job.state === 'waiting' && job.resume?.browserId) await handleBrowserWork(client, select.value, controller.signal);
                } });
            status.textContent = record.kind === 'vector-purge' ? `${record.result.removed} saved vector files cleared.`
                : `${record.result.collections?.length ?? Object.keys(record.result).length} saved vector collections ready.`;
            onResult(record.result);
        } catch (error) { report(error); } finally { controller = null; select.disabled = false; stop.style.display = 'none'; }
    });
    void refresh().catch(report);
}
