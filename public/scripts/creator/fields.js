import { rendered, translate } from './captions.js';
import { formatInterfaceCount, formatLocaleSlots } from '../localization-format.js';
import { withCreatorTextEdit } from './model.js';

/** DOM construction uses text nodes: card and model text are never trusted markup. */
export function element(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

export function button(text, action, primary = false, extraClass = '') {
    const cls = ['menu_button', primary ? 'menu_button_primary' : '', extraClass].filter(Boolean).join(' ');
    const node = element('button', cls, text);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
}

/**
 * The progress line under an action. When that action fails, Catelier moves its one status
 * message (with Dismiss) into this box, so the error shows once, beside the button that caused it.
 */
export function actionFeedback(className = '') {
    const box = element('div', ['creator-action-feedback', className].filter(Boolean).join(' '));
    const line = element('p', 'creator-muted');
    line.setAttribute('role', 'status');
    line.hidden = true;
    box.hidden = true;
    box.append(line);
    const say = text => {
        line.textContent = text || '';
        line.hidden = !text;
        box.hidden = !text && ![...box.children].some(child => child !== line && !child.hidden);
    };
    return { box, say };
}

/** `writing: false` keeps the editor plain, for fields such as searches that take no macros. `userLabel: true` shows the label as written. */
export function expandField(input, label, { writing = true, userLabel = false } = {}) {
    const i18n = globalThis.SillyTavern?.getContext?.();
    const selection = [input.selectionStart, input.selectionEnd];
    const scroll = input.scrollTop;
    const dialog = element('dialog', 'creator-fullscreen');
    dialog.setAttribute('aria-label', label);
    const title = element('h2', '', label);
    const editor = element('textarea', 'text_pole creator-expanded-input');
    editor.value = input.value;
    editor.readOnly = input.readOnly;
    if (input.dataset.macros !== undefined) editor.dataset.macros = input.dataset.macros;
    editor.setAttribute('aria-label', label);
    if (userLabel) {
        // The dialog takes its name from the heading, so its own buttons are still translated.
        title.id = `creator-fullscreen-title-${crypto.randomUUID()}`;
        dialog.removeAttribute('aria-label');
        dialog.setAttribute('aria-labelledby', title.id);
        rendered(title);
        rendered(editor);
    }
    const count = element('output', 'creator-muted');
    count.setAttribute('data-i18n-ignore', '');
    const update = () => { count.textContent = formatInterfaceCount('creator_characters', editor.value.length, i18n); };
    const refresh = () => {
        const following = editor.scrollTop + editor.clientHeight >= editor.scrollHeight - 24;
        editor.value = input.value;
        if (following) editor.scrollTop = editor.scrollHeight;
        update();
    };
    if (input.readOnly) input.addEventListener('creator-output', refresh);
    editor.addEventListener('input', () => {
        input.value = editor.value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        // The field may refuse the edit and restore its saved text.
        if (editor.value !== input.value) editor.value = input.value;
        update();
    });
    const toolbar = element('div', 'creator-actions creator-fullscreen-toolbar');
    for (const macro of writing ? ['{{char}}', '{{user}}', '{{poss}}', '{{charposs}}'] : []) {
        const insert = button(macro, () => {
            editor.setRangeText(macro, editor.selectionStart, editor.selectionEnd, 'end');
            editor.dispatchEvent(new Event('input'));
            editor.focus();
        }, false, 'creator-chip-btn');
        insert.title = macro.includes('poss') ? 'Requires Macro Enhanced and experimental macros. Configure pronouns in Macros & pronouns.' : 'Insert a literal macro.';
        insert.disabled = input.readOnly;
        toolbar.append(insert);
    }
    const tokens = button('Count tokens', async () => {
        const value = editor.value;
        tokens.disabled = true;
        try {
            const { getTokenCountAsync } = await import('../tokenizers.js');
            const total = await getTokenCountAsync(value);
            if (dialog.isConnected && editor.value === value) {
                count.textContent = formatLocaleSlots(translate('${0} · ${1}', 'scoped.creator.characters_and_tokens'),
                    formatInterfaceCount('creator_characters', value.length, i18n), formatInterfaceCount('tokens_approx', total, i18n));
            }
        } catch {
            if (dialog.isConnected) count.textContent = translate('Token count unavailable. Your text is unchanged.');
        } finally { tokens.disabled = false; }
    }, false, 'creator-chip-btn');
    if (writing) toolbar.append(tokens);
    toolbar.append(count);
    const close = () => dialog.close();
    // A one-line field cannot hold a line break, so Enter finishes instead.
    if (input.tagName === 'INPUT') editor.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        close();
    });
    const header = element('header', 'creator-actions creator-fullscreen-header');
    header.append(title, button('Done', close, true, 'creator-chip-btn'));
    dialog.append(header, editor, toolbar);
    // Keeping the modal inside the drawer also respects its outside-click policy.
    (input.closest('#sb_character_creator_panel') ?? document.body).append(dialog);
    dialog.addEventListener('close', () => {
        input.removeEventListener('creator-output', refresh);
        input.dispatchEvent(new Event('change', { bubbles: true }));
        const caret = [editor.selectionStart, editor.selectionEnd];
        dialog.remove();
        if (input.isConnected) {
            input.focus({ preventScroll: true });
            input.setSelectionRange(...caret);
            input.scrollTop = scroll;
        }
    }, { once: true });
    update();
    dialog.showModal();
    editor.focus();
    editor.setSelectionRange(...selection);
}

/** The fullscreen button for a text control. Double-clicking a text area opens the same editor; one-line inputs keep double-click for selecting a word. */
export function expandButton(input, label, options) {
    const expand = button('', () => expandField(input, label, options), false, 'creator-chip-btn');
    const icon = element('i', 'fa-solid fa-expand');
    icon.setAttribute('aria-hidden', 'true');
    expand.append(icon);
    expand.title = options?.userLabel ? formatLocaleSlots(translate('Expand ${0}'), label) : `Expand ${label}`;
    expand.setAttribute('aria-label', expand.title);
    if (options?.userLabel) rendered(expand);
    if (input.tagName === 'TEXTAREA') input.addEventListener('dblclick', () => expandField(input, label, options));
    return expand;
}

/** Commits each keystroke to the draft; one field's run of keystrokes is one undo step. */
export function commitTextInput(input, change) {
    input.id ||= `creator-field-${crypto.randomUUID()}`;
    let kept = input.value;
    input.addEventListener('input', () => {
        if (withCreatorTextEdit(input.id, () => change(input.value)) !== false) {
            kept = input.value;
            return;
        }
        // A refused edit (for example during a library save) must not leave text on screen that the draft does not hold.
        const caret = typeof input.selectionStart === 'number' ? Math.min(input.selectionStart, kept.length) : null;
        input.value = kept;
        if (caret !== null && input.matches(':focus')) input.setSelectionRange(caret, caret);
    });
}

/** Every text input except Display name gets the same fullscreen affordance. `userLabel` marks a label that is a name or already translated. */
export function textField(label, value, change, { name = false, rows = 4, hint = '', placeholder = '', className = '', macros = false, userLabel = false } = {}) {
    const wrapper = element('div', ['creator-field', name || rows === 1 ? 'creator-field-compact' : '', className].filter(Boolean).join(' '));
    const heading = element('div', 'creator-field-heading');
    const input = element(name ? 'input' : 'textarea', 'text_pole');
    input.id = `creator-field-${crypto.randomUUID()}`;
    input.value = value ?? '';
    input.dataset.creatorText = name ? 'name' : 'expandable';
    input.dataset.sourceLabel = label;
    if (placeholder) input.placeholder = placeholder;
    if (macros) input.dataset.macros = '';
    if (name) input.type = 'text';
    else input.rows = rows;
    const title = element('label', '', label);
    title.htmlFor = input.id;
    if (userLabel) rendered(title);
    heading.append(title);
    if (!name) heading.append(expandButton(input, label, { userLabel }));
    commitTextInput(input, change);
    wrapper.append(heading, input);
    if (hint) wrapper.append(element('p', 'creator-muted creator-field-hint', hint));
    return wrapper;
}
