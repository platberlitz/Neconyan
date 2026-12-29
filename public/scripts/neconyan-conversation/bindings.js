import { getRequestHeaders, getActiveGenerationAcknowledgement, saveSettings } from '../../script.js';
import { getActiveNanoGptSamplerEvidence } from '../openai.js';
import { getCurrentUserHandle } from '../user.js';
import { waitForSettingsSetup } from '../settings-setup.js';
import { assertConversationAccount, flushConversationStore } from './store-sync.js';
import { uiText } from '../ui-text.js';

export async function requestConversationBinding(path, payload, account, signal) {
    assertConversationAccount(account);
    const response = await fetch(`/api/neconyan-conversation/${path}`, {
        method: 'POST', credentials: 'same-origin', signal,
        headers: { ...getRequestHeaders(), 'Content-Type': 'application/json', 'X-Neconyan-Account': account },
        body: JSON.stringify(payload),
    });
    const body = await response.json();
    assertConversationAccount(account);
    if (!response.ok) throw Object.assign(new Error(body.message || body.error || 'The saved connection could not be used.'), { status: response.status, body });
    return body;
}

/** An empty saved profile deliberately selects the acknowledged active connection. */
export async function preflightConversationBinding(scope, account = getCurrentUserHandle()) {
    // First-start setup still changes settings; landing after the send, it would make the server drop the reply as stale.
    await waitForSettingsSetup();
    assertConversationAccount(account);
    if (!await flushConversationStore(account)) throw new Error(uiText('Conversation changes could not be saved. Try again before sending.'));
    try {
        return await requestConversationBinding('binding/preflight', scope, account);
    } catch (error) {
        if (error.body?.error !== 'active_settings_ack_required') throw error;
        assertConversationAccount(account);
        if (!await saveSettings(0, { returnResult: true })) throw new Error(uiText('The active connection settings could not be saved. Your draft has been kept.'));
        assertConversationAccount(account);
        const samplerEvidence = scope.mode === 'reply' || Array.isArray(scope.messages) ? getActiveNanoGptSamplerEvidence() : null;
        const acknowledgement = { ...getActiveGenerationAcknowledgement(), ...(samplerEvidence ? { samplerEvidence } : {}) };
        return requestConversationBinding('binding/preflight', { ...scope, acknowledgement }, account);
    }
}
