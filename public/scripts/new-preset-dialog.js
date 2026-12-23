import { getCurrentLocale, t, translate } from './i18n.js';
import { getAssistantIconSrc } from './neconyan-assistant-art.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from './popup.js';
import {
    PRESET_GUIDE_QUESTIONS,
    createDefaultPresetAnswers,
    describePresetStart,
    presetGuideLabel,
    recommendPresetStart,
} from './miso-preset-guide.js';

function element(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

function button(label, className) {
    const node = element('button', `menu_button ${className}`, label);
    node.type = 'button';
    return node;
}

function getErrorMessage(reason) {
    switch (reason) {
        case 'taken': return t`A preset with this name already exists. Pick another name.`;
        case 'invalid': return t`This name cannot be used. Try letters and numbers.`;
        default: return t`Could not save preset`;
    }
}

/**
 * Asks for a name, with Miso's optional questions, and creates the preset.
 * @param {object} options Dialog options
 * @param {(name: string) => boolean} options.isNameTaken Whether a preset already uses this name
 * @param {(name: string, start: {mainPrompt: string|null, maxTokens: number, temperature: number}) => Promise<{name?: string, error?: string}>} options.createPreset Saves the preset, or says why it could not
 * @returns {Promise<string|null>} The saved name, or null when nothing was created
 */
export async function openNewPresetDialog({ isNameTaken, createPreset }) {
    const answers = createDefaultPresetAnswers();
    let createdName = null;
    let isSaving = false;

    const root = element('div', 'nn-new-preset');
    const title = element('h3', '', t`New preset`);
    title.id = 'nn-new-preset-title';

    const field = element('div', 'nn-new-preset-field');
    const label = element('label', '', t`Name`);
    label.htmlFor = 'nn-new-preset-name';
    const name = element('input', 'text_pole');
    name.id = 'nn-new-preset-name';
    name.type = 'text';
    name.placeholder = t`For example: Cosy roleplay`;
    name.autocomplete = 'off';
    name.spellcheck = false;
    name.setAttribute('autofocus', '');
    name.setAttribute('aria-describedby', 'nn-new-preset-name-error');
    const error = element('p', 'nn-new-preset-error');
    error.id = 'nn-new-preset-name-error';
    error.setAttribute('role', 'alert');
    error.hidden = true;
    field.append(label, name, error);

    const miso = element('div', 'nn-new-preset-miso');
    const portrait = element('img', 'neconyan-tool-tour-portrait nn-new-preset-portrait');
    portrait.src = getAssistantIconSrc('miso');
    portrait.alt = '';
    portrait.width = 40;
    portrait.height = 40;
    const help = button(t`Help me choose`, 'nn-new-preset-help');
    help.setAttribute('aria-expanded', 'false');
    help.setAttribute('aria-controls', 'nn-preset-miso-guide');
    miso.append(portrait, element('p', '', t`Not sure what to pick? Miso can set it up from three quick questions.`), help);

    const guide = element('div', 'nn-new-preset-guide');
    guide.id = 'nn-preset-miso-guide';
    guide.setAttribute('role', 'group');
    guide.setAttribute('aria-label', t`Miso's quick setup`);
    guide.hidden = true;

    // Stays on screen after the questions are hidden if an answer was changed, because it still applies.
    const summary = element('p', 'nn-new-preset-summary');
    summary.setAttribute('aria-live', 'polite');
    const syncSummary = () => {
        const { purpose, maxTokens, temperature } = describePresetStart(answers);
        const purposeLabel = translate(purpose);
        // German nouns keep their capital inside a sentence.
        const purposeText = /^de\b/i.test(getCurrentLocale()) ? purposeLabel : purposeLabel.toLocaleLowerCase();
        summary.textContent = t`Miso will set: ${purposeText} instructions, replies up to about ${maxTokens} tokens, creativity ${temperature}. You can change all of it later.`;
        const isDefault = PRESET_GUIDE_QUESTIONS.every(question => answers[question.id] === question.initial);
        summary.hidden = guide.hidden && isDefault;
    };

    for (const question of PRESET_GUIDE_QUESTIONS) {
        const block = element('div', 'nn-new-preset-question');
        block.dataset.question = question.id;
        const questionLabel = element('span', 'nn-new-preset-question-label', translate(question.label));
        questionLabel.id = `nn-new-preset-q-${question.id}`;
        const choices = element('div', 'nn-new-preset-choices');
        choices.setAttribute('role', 'group');
        choices.setAttribute('aria-labelledby', questionLabel.id);
        for (const item of question.choices) {
            const option = button(presetGuideLabel(item.label, translate), 'nn-new-preset-choice');
            option.dataset.value = item.id;
            option.setAttribute('aria-pressed', String(item.id === answers[question.id]));
            option.addEventListener('click', () => {
                answers[question.id] = item.id;
                for (const other of choices.children) other.setAttribute('aria-pressed', String(other === option));
                syncSummary();
            });
            choices.append(option);
        }
        block.append(questionLabel, choices);
        guide.append(block);
    }

    root.append(
        title,
        element('p', 'nn-new-preset-lead', t`Starts from Neconyan's built-in instructions and balanced reply settings. Your connection and model stay as they are.`),
        field,
        miso,
        guide,
        summary,
        element('p', 'nn-new-preset-note', t`Unsaved changes to the current preset are not copied into the new one.`),
    );

    const showError = reason => {
        error.textContent = reason ? getErrorMessage(reason) : '';
        error.hidden = !reason;
        name.setAttribute('aria-invalid', String(Boolean(reason)));
    };

    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        okButton: t`Create preset`,
        cancelButton: t`Cancel`,
        allowVerticalScrolling: true,
        onClosing: async closing => {
            if (isSaving) return false;
            if (closing.result !== POPUP_RESULT.AFFIRMATIVE) return true;

            const value = name.value.trim();
            if (!value || isNameTaken(value)) {
                syncName();
                name.focus();
                return false;
            }

            isSaving = true;
            syncCreateButton();
            let result;
            try {
                result = await createPreset(value, recommendPresetStart(answers));
            } catch (cause) {
                console.error('Could not create the preset', cause);
                result = { error: 'failed' };
            } finally {
                isSaving = false;
                syncCreateButton();
            }

            if (!result?.name) {
                showError(result?.error ?? 'failed');
                name.focus();
                return false;
            }
            createdName = result.name;
            return true;
        },
    });

    const syncCreateButton = () => {
        const value = name.value.trim();
        const isBlocked = isSaving || !value || isNameTaken(value);
        popup.okButton.classList.toggle('disabled', isBlocked);
        popup.okButton.setAttribute('aria-disabled', String(isBlocked));
    };
    const syncName = () => {
        const value = name.value.trim();
        showError(value && isNameTaken(value) ? 'taken' : null);
        syncCreateButton();
    };

    popup.dlg.setAttribute('aria-labelledby', title.id);
    popup.okButton.classList.add('menu_button_primary');
    name.addEventListener('input', syncName);
    name.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        void popup.completeAffirmative();
    });
    help.addEventListener('click', () => {
        guide.hidden = !guide.hidden;
        help.setAttribute('aria-expanded', String(!guide.hidden));
        help.textContent = guide.hidden ? t`Help me choose` : t`Hide Miso's questions`;
        syncSummary();
    });

    syncName();
    syncSummary();
    await popup.show();
    return createdName;
}
