import { liveChoiceText } from './boxes-and-kitties-live-choices-mock.js';

/**
 * Maps an HTTP `/v1/chat/completions` request body from Boxes & Kitties live
 * choice generation onto the matching `stepNamespace` expected by
 * `liveChoiceText`, or `null` for any other prompt.
 */
export function detectLiveChoiceStepNamespace(body) {
    const messages = Array.isArray(body?.messages) ? body.messages : [];
    if (!messages.length) return null;
    const text = messages.map(m => String(m?.content ?? '')).join('\n');

    if (
        text.includes('1 | skill | band | risk | stakes | reward | what the character does')
        && (
            text.includes('Offer the player character their next ')
            || text.includes('choices again, one per line, exactly as: 1 | skill | band | risk | stakes | reward | what the character does')
        )
    ) {
        return text.includes('choices again, one per line') ? 'bk:choices:repair' : 'bk:choices';
    }

    if (
        text.includes('1 | skill | band | risk | stakes | reward | text')
        && text.includes('genuinely different, scene- and relationship-specific actions the player can try right now.')
    ) {
        return 'bk-live:scene:browser';
    }

    if (
        text.includes('Return a JSON array of exactly ')
        && text.includes('{"id":"<beat id or \\"new\\">","kind":"ask|banter|react|follow|tell|probe"')
    ) {
        return 'bk-live:talk:browser';
    }

    if (
        text.includes('while strictly preserving each option')
        && text.includes('Reply ONLY with numbered lines in the exact same order')
    ) {
        return 'bk-reword:browser';
    }

    return null;
}

export function liveChoiceHttpReply(body) {
    const stepNamespace = detectLiveChoiceStepNamespace(body);
    if (!stepNamespace) return undefined;
    const content = liveChoiceText({ stepNamespace, messages: body.messages });
    if (content == null) return undefined;
    return {
        id: 'chatcmpl-bk-live-choices',
        object: 'chat.completion',
        model: body?.model || 'mock-model',
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    };
}

export function enableBkLiveChoices(provider) {
    if (!provider?.mode) return;
    provider.mode.beforeReply = body => liveChoiceHttpReply(body);
}

export function disableBkLiveChoices(provider) {
    if (!provider?.mode) return;
    provider.mode.beforeReply = null;
}
