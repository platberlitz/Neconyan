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

function noteText(d) {
    if (!d?.appearanceTruncated) return '';
    const s = d.appearanceNoteTruncated ? ' Scenario Note shortened.' : d.appearanceNoteChars ? ' Scenario Note kept.' : '';
    return `Notes shortened: ${d.appearanceSourceChars} to ${d.appearanceChars} chars (limit ${d.appearanceLimit || 16000}).${s}`;
}

async function approve(preview, prompts) {
    const n = preview.faces.length, d = preview.draft, p = preview.provider || 'your image provider';
    const notes = [
        d ? `Drafted by ${d.label} in one Text AI request.` : '',
        d?.appearanceChars ? `It also received ${d.appearanceChars} characters of appearance notes.` : '',
        noteText(d),
        `Approving sends ${n === 1 ? '1 image request' : `${n} image requests`} to ${p}. Cancel sends nothing.`,
        p === 'pixai' ? 'PixAI is text-only here: it gets these words and no reference picture.' : '',
        preview.promptHelper ? 'PixAI\'s prompt helper is on, so PixAI may reword this text before drawing.' : '',
    ];
    const wrap = h('div', { id: 'bk-prompt-review' }, [
        h('h3', { text: 'Review the final prompts' }),
        ...notes.filter(Boolean).map(text => h('p', { class: 'bk-prompt-note', text })),
        ...preview.faces.map(f => h('fieldset', { class: 'bk-prompt-face' }, [
            h('legend', { text: f.expression }),
            f.fit?.trimmed ? h('p', { class: 'bk-prompt-note', text: f.fit?.drafted ? 'Drafted prompt shortened to fit the image limit.' : 'Appearance notes shortened. Your cues are kept in full.' }) : null,
            editor(f.expression, 'text', f.prompt, preview.limits?.prompt),
            editor(f.expression, 'negative', f.negative, preview.limits?.negative),
        ])),
    ]);
    const popup = new Popup(wrap, POPUP_TYPE.CONFIRM, '', { okButton: n === 1 ? 'Draw 1 picture' : `Draw ${n} pictures`, cancelButton: 'Cancel', defaultResult: POPUP_RESULT.CANCELLED, allowVerticalScrolling: true });
    requestAnimationFrame(() => popup.cancelButton?.focus?.());
    if (await popup.show() !== POPUP_RESULT.AFFIRMATIVE) return false;
    for (const a of wrap.querySelectorAll('textarea')) prompts[a.dataset.bkFace][a.classList.contains('bk-prompt-text') ? 'prompt' : 'negative'] = a.value.trim();
    return true;
}

export async function draftThenDraw({ api, base, review, context, send }) {
    const preview = await api.workshopDo('preview', { ...base, mode: 'draft', context, requestId: requestId() });
    if (!preview?.faces?.length) throw new Error('The draft came back empty, so nothing was drawn. Try again, or switch to Direct.');
    const prompts = Object.fromEntries(preview.faces.map(f => [f.expression, { prompt: f.prompt, negative: f.negative }]));
    if (review && !await approve(preview, prompts)) return { message: 'Cancelled. Nothing was drawn.', notice: true };
    await send({ prompts, requestId: requestId() });
    return { message: [`Queued with a draft by ${preview.draft?.label || 'your image Text AI'}.`, noteText(preview.draft)].filter(Boolean).join(' ') };
}
