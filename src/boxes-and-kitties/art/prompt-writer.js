import { failureDetail } from '../llm-dispatch.js';
import { draftFrom, looksToKeep, rememberLooks, savedLook } from './picture-brief.js';

// Puts the Picture prompts model's words into a prepared picture request just
// before it goes to Quick Image Gen. A picture is never lost to this step:
// without an answer the standard prompt already in the request is used.

function stopped() {
    const error = new Error('Artwork generation cancelled.');
    error.code = 'aborted';
    return error;
}

export const standardPromptNote = reason => `Picture prompts could not answer (${String(reason).replace(/[.\s]+$/, '')}), so the standard prompt was used.`;

/**
 * Asks once and keeps the answer in `holder`, which every face of one set
 * shares, so a set costs one request and a retried picture costs none.
 * @returns {Promise<{value: object, model: string, usage: object}|{standard: string}>}
 */
export async function askForPrompt({ brief, ask, holder = {}, signal = null }) {
    if (holder.answer) return holder.answer;
    if (signal?.aborted) throw stopped();
    let answer;
    try {
        answer = await ask(brief, { signal });
    } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError' || error?.code === 'aborted') throw stopped();
        answer = { standard: failureDetail(error) };
    }
    if (signal?.aborted) throw stopped();
    holder.answer = answer;
    return answer;
}

/** A failed answer is shared by one run only; Retry asks again, and keeps words already written. */
export function forgetFailedAnswer(holder) {
    if (holder?.answer && !holder.answer.value) delete holder.answer;
}

/**
 * Changes `prepared` in place and returns the note to show, or ''. A prompt the
 * player approved is sent word for word and asks for nothing.
 */
export async function applyWrittenPrompt({ root = '', prepared, ask, holder = {}, signal = null }) {
    const brief = prepared?.brief;
    if (!brief) return '';
    if (prepared.promptSpec?.fit?.approved) {
        const looks = (brief.people ?? []).filter(person => person.saved && prepared.promptSpec.prompt.includes(person.saved));
        prepared.looks = looks.map(person => ({ name: person.name, key: person.key, text: person.saved }));
        return '';
    }
    if (typeof ask !== 'function') return '';
    // A look settled since this picture was queued is used rather than a second one.
    for (const person of brief.people ?? []) person.saved ||= savedLook(root, person.key);
    const asked = !holder.answer;
    const answer = await askForPrompt({ brief, ask, holder, signal });
    if (!answer.value) {
        if (!answer.standard) return '';
        prepared.writer = { standard: answer.standard };
        return standardPromptNote(answer.standard);
    }
    const draft = draftFrom(brief, answer.value);
    prepared.promptSpec = prepared.compose(draft);
    prepared.looks = looksToKeep(draft);
    rememberLooks(root, prepared.looks);
    prepared.writer = { model: answer.model, ...(asked ? answer.usage : { requests: 0, tokensIn: 0, tokensOut: 0 }) };
    return '';
}
