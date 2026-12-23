import {
    createPromptOptionId,
    PROMPT_OPTIONS_MAX_OPTIONS,
    PROMPT_OPTIONS_MAX_SETS,
    PROMPT_OPTIONS_NAME_LENGTH,
    promptOptionLabel,
} from './prompt-options.js';

/**
 * The Options section of the prompt edit form. Loaded when a prompt is first opened for editing.
 * @param {HTMLElement} host
 * @param {{sets: object[]}} draft Changed in place; the form saves it
 * @param {{onChange?: () => void, t: (strings: TemplateStringsArray, ...values: any[]) => string, translate: (text: string, key?: string) => string}} context
 * @returns {{refresh: () => void, addSet: () => void}}
 */
export function mountPromptOptionsEditor(host, draft, { onChange = () => {}, t, translate }) {
    const growsByItself = Boolean(globalThis.CSS?.supports?.('field-sizing', 'content'));

    function element(tag, className, attributes = {}, ...children) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
        node.append(...children);
        return node;
    }

    function button(className, attributes, ...children) {
        return element('button', className, { type: 'button', ...attributes }, ...children);
    }

    function icon(name) {
        return element('i', `fa-solid ${name}`, { 'aria-hidden': 'true' });
    }

    function newId() {
        return createPromptOptionId(new Set(draft.sets.flatMap(set => [set.id, ...set.options.map(option => option.id)])));
    }

    function grow(textarea) {
        if (growsByItself || !textarea.scrollHeight) return;
        textarea.style.height = 'auto';
        textarea.style.height = `${textarea.scrollHeight + textarea.offsetHeight - textarea.clientHeight}px`;
    }

    function findSet(id) {
        return host.querySelector(`.prompt-options-set[data-set-id="${id}"]`);
    }

    function newOption(set) {
        return { id: newId(), name: '', text: '', on: set.pick === 'any' || !set.options.some(option => option.on) };
    }

    /** Shows the current state of a card without rebuilding it, so typing and focus are left alone. */
    function syncSet(set) {
        const card = findSet(set.id);
        if (!card) return;
        for (const pick of card.querySelectorAll('.prompt-options-pick-button')) {
            pick.setAttribute('aria-pressed', String(pick.dataset.pick === set.pick));
        }
        for (const option of set.options) {
            const row = card.querySelector(`[data-option-id="${option.id}"]`);
            if (!row) continue;
            row.classList.toggle('is-off', !option.on);
            const toggle = row.querySelector('.prompt-options-switch');
            toggle.setAttribute('aria-checked', String(option.on));
            toggle.setAttribute('aria-label', promptOptionLabel(option) || t`Option name`);
            toggle.classList.toggle('fa-toggle-on', option.on);
            toggle.classList.toggle('fa-toggle-off', !option.on);
        }
        card.querySelector('.prompt-options-add-option').disabled = set.options.length >= PROMPT_OPTIONS_MAX_OPTIONS;
    }

    function setPick(set, pick) {
        if (set.pick === pick) return;
        set.pick = pick;
        if (pick === 'one') {
            const first = set.options.find(option => option.on);
            for (const option of set.options) option.on = option === first;
        }
        syncSet(set);
        onChange();
    }

    function setOn(set, option, on) {
        if (on && set.pick === 'one') for (const other of set.options) other.on = false;
        option.on = on;
        syncSet(set);
        onChange();
    }

    function renderOption(set, option) {
        const name = element('input', 'text_pole prompt-options-option-name', {
            type: 'text', maxlength: PROMPT_OPTIONS_NAME_LENGTH, placeholder: t`Option name`, 'aria-label': t`Option name`,
        });
        name.value = option.name;
        const toggle = button('prompt-options-switch fa-solid', { role: 'switch', 'data-i18n-ignore': '' });
        const remove = button('menu_button menu_button_icon prompt-options-remove-option', { 'aria-label': t`Remove option`, title: t`Remove option` }, icon('fa-xmark'));
        const text = element('textarea', 'text_pole prompt-options-option-text', {
            rows: 2, placeholder: t`Text sent when this option is on.`, 'aria-label': t`Text sent when this option is on.`, 'data-macros': '',
        });
        text.value = option.text;
        const row = element('div', 'prompt-options-option', { 'data-option-id': option.id }, name, toggle, remove, text);

        name.addEventListener('input', () => {
            option.name = name.value;
            syncSet(set);
            onChange();
        });
        text.addEventListener('input', () => {
            option.text = text.value;
            grow(text);
            syncSet(set);
            onChange();
        });
        text.addEventListener('focus', () => grow(text));
        toggle.addEventListener('click', () => setOn(set, option, !option.on));
        remove.addEventListener('click', () => {
            const index = set.options.indexOf(option);
            set.options.splice(index, 1);
            const next = set.options[index] ?? set.options[index - 1];
            const card = row.closest('.prompt-options-set');
            row.remove();
            syncSet(set);
            (next ? card.querySelector(`[data-option-id="${next.id}"] .prompt-options-remove-option`) : card.querySelector('.prompt-options-add-option')).focus();
            onChange();
        });
        requestAnimationFrame(() => grow(text));
        return row;
    }

    function renderSet(set) {
        const name = element('input', 'text_pole prompt-options-set-name', {
            type: 'text', maxlength: PROMPT_OPTIONS_NAME_LENGTH, placeholder: t`Set name, for example Genre`, 'aria-label': t`Set name`,
        });
        name.value = set.name;
        name.addEventListener('input', () => {
            set.name = name.value;
            onChange();
        });

        const mark = () => element('span', 'prompt-manager-option-mark', { 'aria-hidden': 'true' });
        const any = button('prompt-options-pick-button', { 'data-pick': 'any' }, mark(), element('span', '', {}, t`Any of these`));
        const one = button('prompt-options-pick-button', { 'data-pick': 'one' }, mark(), element('span', '', {}, t`Only one`));
        any.addEventListener('click', () => setPick(set, 'any'));
        one.addEventListener('click', () => setPick(set, 'one'));

        const remove = button('menu_button menu_button_icon prompt-options-remove-set', { 'aria-label': t`Remove set`, title: t`Remove set` }, icon('fa-trash-can'));
        remove.addEventListener('click', () => {
            draft.sets.splice(draft.sets.indexOf(set), 1);
            render();
            host.querySelector('.prompt-options-add-set').focus();
            onChange();
        });

        const add = button('menu_button prompt-options-add-option', {}, icon('fa-plus'), element('span', '', {}, t`Add option`));
        add.addEventListener('click', () => {
            const option = newOption(set);
            set.options.push(option);
            const row = renderOption(set, option);
            add.before(row);
            syncSet(set);
            row.querySelector('.prompt-options-option-name').focus();
            onChange();
        });

        return element('section', 'prompt-options-set', { 'data-set-id': set.id },
            element('div', 'prompt-options-set-head', {},
                name,
                element('div', 'prompt-options-pick', { role: 'group', 'aria-label': t`How many can be on` }, any, one),
                remove),
            ...set.options.map(option => renderOption(set, option)),
            add);
    }

    function addSet() {
        if (draft.sets.length >= PROMPT_OPTIONS_MAX_SETS) return;
        const set = { id: newId(), name: '', pick: 'any', options: [] };
        draft.sets.push(set);
        set.options.push(newOption(set));
        render();
        findSet(set.id).querySelector('.prompt-options-option-name').focus();
        onChange();
    }

    function render() {
        const empty = !draft.sets.length;
        const add = button('menu_button prompt-options-add-set', {}, icon('fa-plus'), element('span', '', {}, empty ? t`Add options` : translate('Add set', 'scoped.prompt_options.add_set')));
        add.disabled = draft.sets.length >= PROMPT_OPTIONS_MAX_SETS;
        add.addEventListener('click', addSet);
        host.replaceChildren(
            element('div', 'prompt-options-editor-head', {},
                element('span', 'prompt-options-editor-title', {}, translate('Options', 'scoped.prompt_options.options')),
                element('small', 'text_muted', {}, t`Extra pieces of this prompt. Only the ones switched on are sent.`)),
            ...draft.sets.map(renderSet),
            add,
        );
        if (!empty) {
            host.append(element('small', 'text_muted prompt-options-placement-hint', {},
                t`Switched-on options are added at the end of the prompt. To place them yourself, write {{options}} or {{options::Set name}} in the prompt text.`));
        }
        draft.sets.forEach(syncSet);
    }

    render();
    return { refresh: () => draft.sets.forEach(syncSet), addSet };
}
