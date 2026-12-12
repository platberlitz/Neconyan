import { button, h, icon } from '../ui.js';
import { SPEECH_HELP, SPEECH_MAX_CHARS, checkSpeech, speechLeft } from '../shared/speech.js';

const PILL_LABEL = 'Add a spoken line';
const FLAGGED_NUDGE = 'The Game Master raises an eyebrow at that line. You can still say it.';

export function speechPill({ onclick, disabled = false } = {}) {
    return button(PILL_LABEL, { iconName: 'fa-quote-left', className: 'bk-say-pill', disabled, onclick });
}

export function spokenLine(speaker, line) {
    if (!line) return null;
    return h('p', { class: 'bk-spoken' }, [
        icon('fa-quote-left'),
        h('span', { class: 'bk-spoken-name', 'data-i18n-ignore': 'true', text: `${speaker || 'You'}:` }),
        h('span', { class: 'bk-spoken-line', 'data-i18n-ignore': 'true', text: `\u2018${line}\u2019` }),
    ]);
}

function leftText(value) {
    const left = speechLeft(value);
    return left === 1 ? '1 left' : `${left} left`;
}

// One field, one line. Enter only closes it: a plaque tap is what sends the line.
export function speechField({ value, onDone, onCancel, onState }) {
    const input = h('input', {
        type: 'text',
        id: 'bk-say-input',
        class: 'bk-say-input',
        maxlength: String(SPEECH_MAX_CHARS),
        enterkeyhint: 'done',
        autocomplete: 'off',
        spellcheck: 'true',
        'aria-label': 'Your spoken line',
        'aria-describedby': 'bk-say-help bk-say-reason',
        'data-i18n-ignore': 'true',
        placeholder: 'Words your character says aloud',
    });
    input.value = value || '';
    const count = h('span', { class: 'bk-say-count', 'aria-live': 'polite' });
    const reason = h('p', { id: 'bk-say-reason', class: 'bk-say-reason', role: 'alert' });
    const done = button('Done', { variant: 'menu', iconName: 'fa-check', className: 'bk-say-done', onclick: () => finish() });
    const cancel = onCancel ? button('Cancel', { className: 'bk-say-cancel', onclick: () => onCancel() }) : null;

    function result() {
        return checkSpeech(input.value);
    }

    function sync() {
        const checked = result();
        count.textContent = leftText(input.value);
        reason.textContent = checked.ok ? '' : checked.reason;
        reason.hidden = checked.ok;
        done.disabled = !checked.ok;
        input.setAttribute('aria-invalid', checked.ok ? 'false' : 'true');
        onState?.(checked, input.value);
    }

    function finish() {
        const checked = result();
        if (!checked.ok) return;
        onDone(checked.spoken || '');
    }

    input.addEventListener('input', sync);
    input.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            finish();
        } else if (event.key === 'Escape' && onCancel) {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
        }
    });
    sync();

    const row = h('div', { class: 'bk-say-row' }, [icon('fa-quote-left'), input, count]);
    const help = h('p', { id: 'bk-say-help', class: 'bk-quiet bk-say-help', text: SPEECH_HELP });
    const actions = h('div', { class: 'bk-say-actions' }, [cancel, done].filter(Boolean));
    return { input, result, parts: [row, help, reason, actions] };
}

/**
 * The spoken line for one table. The draft lives only here: it survives a reroll and
 * is lost on reload, as nothing is saved until a plaque is tapped.
 */
export function createSpeech({ root, onChange, check = null, onOpenPhoneSheet = null }) {
    let draft = '';
    let typed = null;
    let open = false;
    let barField = null;
    let dialog = null;
    let nudge = null;
    let asked = 0;

    const mode = () => root?.dataset.bkSpeech || 'pill';
    const phone = () => root?.dataset.bkDevice === 'phone';
    const barAlways = () => mode() === 'bar' && !phone();

    function changed() {
        onChange?.();
    }

    function setDraft(value) {
        draft = value;
        typed = null;
        open = false;
        barField = null;
        nudge = null;
        changed();
        askAbout(value);
    }

    // A gentle word from the Game Master on the ready line. It never blocks the line,
    // the roll or the effects; a slow or failed check just leaves no note.
    function askAbout(value) {
        const ticket = ++asked;
        if (!value || typeof check !== 'function') return;
        Promise.resolve()
            .then(() => check(value))
            .then(result => {
                if (ticket !== asked || draft !== value || !result) return;
                const own = typeof result.nudge === 'string' ? result.nudge.trim() : '';
                if (!own && !result.warning) return;
                nudge = own ? { text: own, own: true } : { text: FLAGGED_NUDGE, own: false };
                showNudge();
            })
            .catch(() => {});
    }

    // Slots the note in place, so a person typing in the bar keeps their focus.
    function showNudge() {
        const host = root?.querySelector('.bk-say-chip') ?? (barAlways() ? root?.querySelector('.bk-say-bar') : null);
        if (!host) return;
        host.querySelector('.bk-say-nudge')?.remove();
        const note = nudgeNote();
        if (note) host.append(note);
    }

    function nudgeNote() {
        if (!nudge || !draft) return null;
        return h('p', { class: 'bk-say-nudge', role: 'status' }, [
            icon('fa-feather'),
            h('span', nudge.own
                ? { class: 'bk-say-nudge-text', 'data-i18n-ignore': 'true', text: nudge.text }
                : { class: 'bk-say-nudge-text', text: nudge.text }),
        ]);
    }

    function closeSheet({ refocus = true } = {}) {
        const sheet = dialog;
        dialog = null;
        if (!sheet) return;
        if (sheet.open) sheet.close();
        sheet.remove();
        if (refocus) root?.querySelector('.bk-say-pill, .bk-say-edit')?.focus();
    }

    function openSheet() {
        closeSheet({ refocus: false });
        const field = speechField({
            value: draft,
            onDone: value => {
                closeSheet({ refocus: false });
                setDraft(value);
                root?.querySelector(value ? '.bk-say-edit' : '.bk-say-pill')?.focus();
            },
            onCancel: () => closeSheet(),
        });
        const sheet = h('dialog', { class: 'popup bk-say-sheet', 'aria-labelledby': 'bk-say-title' }, [
            h('div', { class: 'popup-body bk-say-sheet-body' }, [
                h('h2', { id: 'bk-say-title', class: 'bk-say-title', text: PILL_LABEL }),
                ...field.parts,
            ]),
        ]);
        sheet.addEventListener('cancel', event => {
            event.preventDefault();
            closeSheet();
        });
        root.append(sheet);
        dialog = sheet;
        sheet.showModal();
        field.input.focus();
    }

    function startEditing() {
        if (phone()) {
            if (typeof onOpenPhoneSheet === 'function') {
                onOpenPhoneSheet('say');
                return;
            }
            openSheet();
            return;
        }
        open = true;
        changed();
        const input = root?.querySelector('#bk-say-input');
        if (input) {
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
        }
    }

    function bar() {
        const always = barAlways();
        const field = speechField({
            value: typed ?? draft,
            onState: (checked, text) => { typed = text; },
            onDone: value => {
                setDraft(value);
                if (!always) root?.querySelector(value ? '.bk-say-edit' : '.bk-say-pill')?.focus();
            },
            onCancel: always ? null : () => {
                open = false;
                typed = null;
                barField = null;
                changed();
                root?.querySelector('.bk-say-pill, .bk-say-edit')?.focus();
            },
        });
        barField = field;
        const note = always && (typed === null || typed === draft) ? nudgeNote() : null;
        return h('div', { class: 'bk-say-bar', role: 'group', 'aria-label': PILL_LABEL }, [...field.parts, note].filter(Boolean));
    }

    return {
        /** Open the speech composer programmatically. */
        open() {
            startEditing();
        },
        /** The control beside the reroll button: a pill, or the bar while writing on a wide screen. */
        control({ disabled = false } = {}) {
            barField = null;
            if (mode() === 'hidden') return null;
            if (barAlways() || (open && !phone())) return bar();
            if (draft) return null;
            return speechPill({ disabled, onclick: () => startEditing() });
        },
        /** The ready line above the plaques. */
        chip() {
            if (mode() === 'hidden' || !draft || barAlways() || (open && !phone())) return null;
            return h('div', { class: 'bk-say-chip' }, [
                icon('fa-quote-left'),
                h('p', { class: 'bk-say-chip-text' }, [
                    h('span', { class: 'bk-quiet', text: 'You will say:' }),
                    h('span', { class: 'bk-say-chip-line', 'data-i18n-ignore': 'true', text: `\u2018${draft}\u2019` }),
                ]),
                button('Edit', { className: 'bk-say-edit', onclick: () => startEditing() }),
                button('Clear', { className: 'bk-say-clear', onclick: () => setDraft('') }),
                nudgeNote(),
            ].filter(Boolean));
        },
        /** The line to send with a choice, or a stop reason when the open field is not speech. */
        take() {
            if (mode() === 'hidden') return { ok: true, spoken: null };
            if (barField) {
                const checked = barField.result();
                if (!checked.ok) return checked;
                return { ok: true, spoken: checked.spoken || null };
            }
            return { ok: true, spoken: draft || null };
        },
        getDraft() {
            return draft;
        },
        hasDraft() {
            return Boolean(draft);
        },
        setDraft(value) {
            setDraft(value);
        },
        sent() {
            asked += 1;
            nudge = null;
            draft = '';
            typed = null;
            open = false;
            barField = null;
        },
        close() {
            closeSheet({ refocus: false });
        },
    };
}
