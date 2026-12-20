import { POPUP_RESULT, POPUP_TYPE, Popup } from '../../popup.js';
import { h } from '../ui.js';

let sent = 0;
const requestId = () => globalThis.crypto?.randomUUID?.() || `workshop-${Date.now()}-${++sent}`;

function editor(face, kind, value, limit) {
    const count = h('span', { class: 'bk-prompt-count' });
    const area = h('textarea', { class: `bk-prompt-${kind}`, rows: kind === 'text' ? '6' : '3', 'data-bk-face': face, 'data-i18n-ignore': 'true' });
    area.value = value;
    const tally = () => {
        count.textContent = limit ? `${area.value.length} of ${limit} characters` : `${area.value.length} characters`;
        count.classList.toggle('is-over', Boolean(limit) && area.value.length > limit);
    };
    area.addEventListener('input', tally);
    tally();
    return h('label', { class: 'bk-prompt-field' }, [h('span', { text: kind === 'text' ? 'Prompt' : 'Negative prompt' }), area, count]);
}

// The final words per face, editable. Nothing is sent unless the player approves.
async function approve(preview, prompts) {
    const total = preview.faces.length;
    const provider = preview.provider || 'your image provider';
    const notes = [
        preview.draft ? `Drafted by ${preview.draft.label} in one Text AI request.` : '',
        preview.draft?.appearanceChars ? `It also received ${preview.draft.appearanceChars} characters of appearance notes.` : '',
        total === 1 ? `Approving sends 1 image request to ${provider}. Cancel sends nothing.` : `Approving sends ${total} image requests to ${provider}. Cancel sends nothing.`,
        preview.provider === 'pixai' ? 'PixAI is text-only here: it gets these words and no reference picture.' : '',
        preview.promptHelper ? 'PixAI\'s prompt helper is on, so PixAI may reword this text before drawing.' : '',
    ];
    const wrap = h('div', { id: 'bk-prompt-review' }, [
        h('h3', { text: 'Review the final prompts' }),
        ...notes.filter(Boolean).map(text => h('p', { class: 'bk-prompt-note', text })),
        ...preview.faces.map(face => h('fieldset', { class: 'bk-prompt-face' }, [
            h('legend', { text: face.expression }),
            face.fit?.trimmed ? h('p', { class: 'bk-prompt-note', text: 'Appearance notes were shortened to fit the limit. Your cues are kept in full.' }) : null,
            editor(face.expression, 'text', face.prompt, preview.limits?.prompt),
            editor(face.expression, 'negative', face.negative, preview.limits?.negative),
        ])),
    ]);
    const popup = new Popup(wrap, POPUP_TYPE.CONFIRM, '', {
        okButton: total === 1 ? 'Draw 1 picture' : `Draw ${total} pictures`, cancelButton: 'Cancel', defaultResult: POPUP_RESULT.CANCELLED, allowVerticalScrolling: true,
    });
    requestAnimationFrame(() => popup.cancelButton?.focus?.());
    if (await popup.show() !== POPUP_RESULT.AFFIRMATIVE) return false;
    for (const area of wrap.querySelectorAll('textarea')) {
        prompts[area.dataset.bkFace][area.classList.contains('bk-prompt-text') ? 'prompt' : 'negative'] = area.value.trim();
    }
    return true;
}

/** Drafts once for the whole batch, then draws straight away or after the player approves the final text. */
export async function draftThenDraw({ api, base, review, context, send }) {
    const preview = await api.workshopDo('preview', { ...base, mode: 'draft', context, requestId: requestId() });
    if (!preview?.faces?.length) throw new Error('The draft came back empty, so nothing was drawn. Try again, or switch to Direct.');
    const prompts = Object.fromEntries(preview.faces.map(face => [face.expression, { prompt: face.prompt, negative: face.negative }]));
    if (review && !await approve(preview, prompts)) return { message: 'Cancelled. Nothing was drawn.', notice: true };
    await send({ prompts, requestId: requestId() });
    return { message: `Queued with a draft by ${preview.draft?.label || 'your image Text AI'}.` };
}
