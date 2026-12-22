/**
 * Enumerates the texts the Cache Auditor scans, in prompt-assembly order:
 * everything here is re-substituted through the macro engine on every generation
 * (user-typed chat messages excepted. those are baked at send time).
 */
import { getEnabledEntries, getSearchOrder } from '../lorebook-cache.js';
import { uiText } from '../../../../../ui-text.js';

export const CHAT_SCAN_LIMIT = 50;

function loreTitle(entry) {
    const comment = String(entry.comment ?? '').trim();
    if (comment) {
        return comment;
    }
    const firstKey = Array.isArray(entry.key) ? entry.key[0] : undefined;
    return firstKey ? String(firstKey) : String(entry.uid);
}

/**
 * Labels and notes are English for /me-audit. For the window, a source with a
 * value in its label also has the label's `caption` and `values` (null when a
 * preset prompt has no name), and `noteParts` holds the same for every note.
 *
 * @returns {{sources: {kind: string, label: string, text: string, caption?: string, values?: (string|number|null)[], index?: number, isUser?: boolean}[], notes: string[], noteParts: object[]}}
 */
export function collectSources() {
    const ctx = SillyTavern.getContext();
    const sources = [];
    const notes = [];
    const noteParts = [];
    const note = (text, caption = text, values = []) => {
        notes.push(text);
        noteParts.push({ caption, values });
    };
    const push = (kind, label, text, meta = {}) => {
        if (typeof text === 'string' && text.trim()) {
            sources.push({ kind, label, text, ...meta });
        }
    };

    // Preset prompts (Chat Completion only. other APIs assemble prompts differently).
    if (ctx.mainApi === 'openai') {
        for (const prompt of ctx.chatCompletionSettings?.prompts ?? []) {
            if (prompt && !prompt.marker) {
                const name = prompt.name ?? prompt.identifier ?? null;
                push('preset', `Preset prompt: ${name ?? '(unnamed)'}`, prompt.content,
                    { caption: uiText('Preset prompt: ${0}'), values: [name] });
            }
        }
    } else {
        note('Preset prompts were skipped. The current API is not Chat Completion.');
    }

    const character = ctx.characters?.[ctx.characterId];
    if (character) {
        push('card', 'Character: description', character.description);
        push('card', 'Character: personality', character.personality);
        push('card', 'Character: scenario', character.scenario);
        push('card', 'Character: first message', character.first_mes);
        push('card', 'Character: example messages', character.mes_example);
        push('card', 'Character: system prompt', character.data?.system_prompt);
        push('card', 'Character: post-history instructions', character.data?.post_history_instructions);
        push('card', 'Character: depth prompt', character.data?.extensions?.depth_prompt?.prompt);
    } else {
        note('No character is selected. Card fields were skipped.');
    }

    push('persona', 'Persona description', ctx.powerUserSettings?.persona_description);

    // Enabled lorebook entries from the cached search-order books.
    for (const { entry, book } of getEnabledEntries(getSearchOrder(ctx))) {
        const title = loreTitle(entry);
        push('lore', `Lorebook "${book}": ${title}`, String(entry.content ?? ''),
            { caption: uiText('Lorebook "${0}": ${1}'), values: [book, title] });
    }

    // Recent chat. AI messages are re-substituted every generation; user messages
    // were baked at send time and only matter if literal {{...}} survived in them.
    const chat = Array.isArray(ctx.chat) ? ctx.chat : [];
    if (chat.length > CHAT_SCAN_LIMIT) {
        note(`Only the last ${CHAT_SCAN_LIMIT} of ${chat.length} messages were scanned.`,
            uiText('Only the last ${0} of ${1} messages were scanned.'), [CHAT_SCAN_LIMIT, chat.length]);
    }
    for (let i = Math.max(0, chat.length - CHAT_SCAN_LIMIT); i < chat.length; i++) {
        const message = chat[i];
        if (!message || message.is_system) {
            continue;
        }
        const who = message.is_user ? 'you, baked at send time' : 'AI, re-substituted every generation';
        const caption = message.is_user
            ? uiText('Message #${0} (you, baked at send time)')
            : uiText('Message #${0} (AI, re-substituted every generation)');
        push('chat', `Message #${i} (${who})`, message.mes, { index: i, isUser: !!message.is_user, caption, values: [i] });
    }

    return { sources, notes, noteParts };
}
