import {
    chat,
    eventSource,
    event_types,
    extension_prompt_types,
    saveSettingsDebounced,
    sendTextareaMessage,
    setExtensionPrompt,
} from '../../../../script.js';
import { changeRowsForReader } from '../../../chat-render-lifecycle/anchor.js';
import { translate } from '../../../i18n.js';
import { formatLocaleSlots } from '../../../localization-format.js';
import { extension_settings } from '../../../extensions.js';
import {
    areAgentsGloballyEnabled,
    getAgentById,
    getCompanionConfig,
    getEnabledAgents,
    isAgentEnabledForCurrentScope,
    isAgentHidden,
} from '../agent-store.js';
import {
    DICE_SIDES,
    DIFFICULTIES,
    MAX_DICE,
    MAX_MODIFIER,
    OUTCOMES,
    ROLL_MODES,
    formatDiceNotation,
    formatRollLine,
    getOutcomeKey,
    getTotalRange,
    normaliseCount,
    normaliseMode,
    normaliseModifier,
    normaliseSides,
    isSameSkillCheck,
    parseChoiceReferences,
    parseRollLines,
    parseSkillCheck,
    parseSkillChoices,
    resolveTarget,
    rollDice,
    rollSkillCheck,
} from './dice.js';
import { registerComposerSendHook } from '../../../composer-send-hooks.js';
import { COMPANION_RESULTS_EXTRA_KEY, isDiceRollerAgent } from './companion-shared.js';
import { setDiceCompanionRunner } from './dice-companion-local.js';
import {
    DICE_COMPANION_COMPOSER_REQUEST_EVENT,
    DICE_COMPANION_HOST_SELECTOR,
    DICE_COMPANION_HOSTS_CHANGED_EVENT,
    getDiceRunHint,
} from './dice-companion-view.js';

const SETTINGS_KEY = 'diceRoller';
const LEGACY_SETTINGS_KEY = 'dice-roller';
const LEGACY_PROMPT_KEY = 'neco_dice_roller';
const CHIP_CLASS = 'neco-dice-chip';
const ROLL_DURATION_MS = 900;
const FLICKER_INTERVAL_MS = 55;

const DEFAULT_SETTINGS = Object.freeze({
    sides: 20,
    count: 1,
    modifier: 0,
    difficulty: 'normal',
    customTarget: 12,
    mode: ROLL_MODES.NORMAL,
    criticals: true,
    partials: true,
    rollOnOpen: true,
    autoRoll: false,
    autoSend: false,
});

const OUTCOME_LABELS = {
    [OUTCOMES.CRITICAL_SUCCESS]: () => translate('Critical success', 'scoped.dice.critical_success', { fallbackKey: 'Critical success' }),
    [OUTCOMES.SUCCESS]: () => translate('Success', 'scoped.dice.success', { fallbackKey: 'Success' }),
    [OUTCOMES.PARTIAL_SUCCESS]: () => translate('Partial success', 'scoped.dice.partial_success', { fallbackKey: 'Partial success' }),
    [OUTCOMES.FAILURE]: () => translate('Failure', 'scoped.dice.failure', { fallbackKey: 'Failure' }),
    [OUTCOMES.CRITICAL_FAILURE]: () => translate('Critical failure', 'scoped.dice.critical_failure', { fallbackKey: 'Critical failure' }),
};

const OUTCOME_ICONS = Object.freeze({
    [OUTCOMES.CRITICAL_SUCCESS]: 'fa-star',
    [OUTCOMES.SUCCESS]: 'fa-circle-check',
    [OUTCOMES.PARTIAL_SUCCESS]: 'fa-circle-half-stroke',
    [OUTCOMES.FAILURE]: 'fa-circle-xmark',
    [OUTCOMES.CRITICAL_FAILURE]: 'fa-skull',
});

const MODE_LABELS = {
    [ROLL_MODES.NORMAL]: () => translate('Normal', 'scoped.dice.normal', { fallbackKey: 'Normal' }),
    [ROLL_MODES.ADVANTAGE]: () => translate('Advantage', 'scoped.dice.advantage', { fallbackKey: 'Advantage' }),
    [ROLL_MODES.DISADVANTAGE]: () => translate('Disadvantage', 'scoped.dice.disadvantage', { fallbackKey: 'Disadvantage' }),
};

const DIFFICULTY_LABELS = {
    easy: () => translate('Easy', 'scoped.dice.easy', { fallbackKey: 'Easy' }),
    normal: () => translate('Normal', 'scoped.dice.normal_difficulty', { fallbackKey: 'Normal' }),
    hard: () => translate('Hard', 'scoped.dice.hard', { fallbackKey: 'Hard' }),
    extreme: () => translate('Extreme', 'scoped.dice.extreme', { fallbackKey: 'Extreme' }),
};

const STEPPER_LABELS = {
    dice: () => [translate('Less dice', 'scoped.dice.less_dice'), translate('More dice', 'scoped.dice.more_dice')],
    bonus: () => [translate('Less bonus', 'scoped.dice.less_bonus'), translate('More bonus', 'scoped.dice.more_bonus')],
};

const DIE_SHAPES = Object.freeze({
    4: '<polygon points="50,7 95,88 5,88" /><path d="M50,7 L50,62 M50,62 L95,88 M50,62 L5,88" />',
    6: '<rect x="11" y="11" width="78" height="78" rx="14" /><rect x="22" y="22" width="56" height="56" rx="8" />',
    8: '<polygon points="50,4 95,50 50,96 5,50" /><path d="M5,50 L95,50 M50,4 L32,50 L50,96 M50,4 L68,50 L50,96" />',
    10: '<polygon points="50,4 95,40 50,96 5,40" /><path d="M5,40 L50,58 L95,40 M50,58 L50,96 M50,4 L50,58" />',
    12: '<polygon points="50,4 95,36 78,93 22,93 5,36" /><polygon points="50,24 74,42 65,72 35,72 26,42" />',
    20: '<polygon points="50,3 93,27 93,73 50,97 7,73 7,27" /><polygon points="50,24 76,68 24,68" /><path d="M50,3 L50,24 M93,27 L76,68 M93,73 L76,68 M50,97 L76,68 M50,97 L24,68 M7,73 L24,68 M7,27 L24,68 M7,27 L50,24 M93,27 L50,24" />',
    100: '<polygon points="50,4 95,40 50,96 5,40" /><path d="M5,40 L50,58 L95,40 M50,58 L50,96 M50,4 L50,58" /><circle cx="50" cy="50" r="44" class="neco-dice-shape-ring" />',
});

let settings = { ...DEFAULT_SETTINGS };
let widget = null;
let initialised = false;
let hostsRefreshFrame = 0;
let decorateFrame = 0;
let autoRolled = false;

function prefersReducedMotion() {
    return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
}

function getSettingsStore() {
    return extension_settings?.inChatAgents && typeof extension_settings.inChatAgents === 'object'
        ? extension_settings.inChatAgents
        : null;
}

function normaliseSettings(stored = {}) {
    const next = { ...DEFAULT_SETTINGS, ...(stored && typeof stored === 'object' ? stored : {}) };
    delete next.composerButton;
    delete next.introduced;
    next.sides = normaliseSides(next.sides);
    next.count = normaliseCount(next.count);
    next.modifier = normaliseModifier(next.modifier);
    next.mode = normaliseMode(next.mode);
    if (next.difficulty !== 'custom' && !DIFFICULTIES.some(item => item.id === next.difficulty)) {
        next.difficulty = DEFAULT_SETTINGS.difficulty;
    }
    next.criticals = next.criticals !== false;
    next.partials = next.partials !== false;
    next.rollOnOpen = next.rollOnOpen !== false;
    next.autoRoll = next.autoRoll === true;
    next.autoSend = next.autoSend === true;
    return next;
}

function loadSettings() {
    const store = getSettingsStore();
    const legacy = extension_settings?.[LEGACY_SETTINGS_KEY];
    const stored = store?.[SETTINGS_KEY] ?? (legacy && typeof legacy === 'object' ? legacy : null);
    settings = normaliseSettings(stored);
    if (!store?.[SETTINGS_KEY]) {
        saveSettings();
    }
}

function saveSettings() {
    if (!extension_settings || typeof extension_settings !== 'object') {
        return;
    }
    if (!getSettingsStore()) {
        extension_settings.inChatAgents = {};
    }
    extension_settings.inChatAgents[SETTINGS_KEY] = { ...settings };
    saveSettingsDebounced();
}

function el(tag, attributes = {}, children = []) {
    const element = document.createElement(tag);
    for (const [key, value] of Object.entries(attributes)) {
        if (value === undefined || value === null || value === false) {
            continue;
        }
        if (key === 'className') {
            element.className = value;
        } else if (key === 'text') {
            element.textContent = value;
        } else if (key === 'html') {
            element.innerHTML = value;
        } else if (key === 'dataset') {
            Object.assign(element.dataset, value);
        } else {
            element.setAttribute(key, value === true ? '' : String(value));
        }
    }
    for (const child of [children].flat()) {
        if (child !== null && child !== undefined) {
            element.append(child);
        }
    }
    return element;
}

function createSegmented(label, name, options, current, onChoose) {
    const group = el('div', { className: 'neco-dice-segmented', role: 'group', 'aria-label': label, dataset: { name }, 'data-i18n-ignore': true });
    for (const option of options) {
        const button = el('button', {
            type: 'button',
            className: 'neco-dice-segment',
            'aria-pressed': String(String(option.value) === String(current)),
            dataset: { value: String(option.value) },
            title: option.title ? translate(option.title) : option.label,
            text: option.label,
        });
        button.addEventListener('click', () => {
            for (const sibling of group.querySelectorAll('.neco-dice-segment')) {
                sibling.setAttribute('aria-pressed', String(sibling === button));
            }
            onChoose(option.value);
        });
        group.append(button);
    }
    return group;
}

function createStepper(field, label, value, min, max, onChange, formatValue = String) {
    const [less, more] = STEPPER_LABELS[field]();
    let current = value;
    const output = el('output', { className: 'neco-dice-stepper-value', 'aria-live': 'polite', text: formatValue(current) });
    const minus = el('button', { type: 'button', className: 'neco-dice-step', 'data-i18n-ignore': true, 'aria-label': less, title: less }, el('i', { className: 'fa-solid fa-minus', 'aria-hidden': 'true' }));
    const plus = el('button', { type: 'button', className: 'neco-dice-step', 'data-i18n-ignore': true, 'aria-label': more, title: more }, el('i', { className: 'fa-solid fa-plus', 'aria-hidden': 'true' }));
    const sync = () => {
        output.textContent = formatValue(current);
        minus.disabled = current <= min;
        plus.disabled = current >= max;
    };
    minus.addEventListener('click', () => {
        current = Math.max(min, current - 1);
        sync();
        onChange(current);
    });
    plus.addEventListener('click', () => {
        current = Math.min(max, current + 1);
        sync();
        onChange(current);
    });
    sync();
    return el('div', { className: 'neco-dice-stepper', role: 'group', 'aria-label': label, 'data-i18n-ignore': true }, [minus, output, plus]);
}

function formatModifier(value) {
    return value > 0 ? `+${value}` : String(value);
}

function createDie(sides, index) {
    const die = el('span', { className: 'neco-dice-die', dataset: { sides: String(sides) } });
    die.style.setProperty('--neco-dice-delay', `${index * 70}ms`);
    die.innerHTML = `<svg class="neco-dice-shape" viewBox="0 0 100 100" aria-hidden="true" focusable="false">${DIE_SHAPES[sides] ?? DIE_SHAPES[20]}</svg>`;
    die.append(el('span', { className: 'neco-dice-face', text: String(sides) }));
    return die;
}

function createCheckbox(key, label, hint) {
    const input = el('input', { type: 'checkbox', checked: settings[key] === true });
    input.addEventListener('change', () => {
        settings[key] = input.checked;
        saveSettings();
        widget?.onOptionsChanged?.(key);
    });
    return el('label', { className: 'checkbox_label neco-dice-setting', title: hint }, [
        input,
        el('span', { text: label }),
    ]);
}

function buildWidget() {
    const state = {
        rolling: false,
        result: null,
        pending: null,
        spentRoll: null,
        timers: [],
        agentId: '',
    };

    const root = el('div', { className: 'neco-dice', dataset: { outcome: '' } });
    const status = el('p', { className: 'neco-dice-companion-status', role: 'status', hidden: true });
    const burst = el('span', { className: 'neco-dice-burst', 'aria-hidden': 'true' });
    const tray = el('span', { className: 'neco-dice-tray' });
    const rollButton = el('button', {
        type: 'button',
        className: 'neco-dice-roll',
        'aria-label': translate('Roll the dice'),
        title: translate('Roll the dice'),
    }, [burst, tray]);
    const outcome = el('div', { className: 'neco-dice-outcome', text: translate('Tap the dice to roll') });
    const breakdown = el('div', { className: 'neco-dice-breakdown', 'data-i18n-ignore': true });
    const result = el('div', { className: 'neco-dice-result', 'aria-live': 'polite' }, [outcome, breakdown]);
    const stage = el('div', { className: 'neco-dice-stage' }, [rollButton, result]);

    const actionInput = el('input', {
        type: 'text',
        className: 'text_pole neco-dice-action',
        maxlength: '120',
        placeholder: translate('Pick the lock, charm the guard...'),
        autocomplete: 'off',
    });
    const actionField = el('label', { className: 'neco-dice-field' }, [
        el('span', { className: 'neco-dice-label', text: translate('What are you attempting?') }),
        actionInput,
    ]);

    const targetText = el('span', { className: 'neco-dice-target-text', 'data-i18n-ignore': true });
    const targetInput = el('input', {
        type: 'number',
        className: 'text_pole neco-dice-target-input',
        inputmode: 'numeric',
        'aria-label': translate('Target number'),
        title: translate('Target number'),
    });

    const addButton = el('button', {
        type: 'button',
        className: 'menu_button neco-dice-add',
        title: translate('Put the result in the message box so you can add to it'),
        disabled: true,
    }, [el('i', { className: 'fa-solid fa-pen', 'aria-hidden': 'true' }), el('span', { text: translate('Add to message') })]);
    const sendButton = el('button', {
        type: 'button',
        className: 'menu_button menu_button_primary neco-dice-send',
        title: translate('Send the result to the story now'),
        disabled: true,
    }, [el('i', { className: 'fa-solid fa-paper-plane', 'aria-hidden': 'true' }), el('span', { text: translate('Send') })]);
    const actions = el('div', { className: 'neco-dice-actions' }, [addButton, sendButton]);

    const renderTray = (sides = settings.sides, count = settings.count) => {
        tray.replaceChildren(...Array.from({ length: count }, (_, index) => createDie(sides, index)));
        tray.dataset.count = String(count);
        tray.dataset.sides = String(sides);
    };

    const matchTray = (rolled) => {
        if (tray.dataset.sides !== String(rolled.sides) || tray.dataset.count !== String(rolled.count)) {
            renderTray(rolled.sides, rolled.count);
        }
    };

    const syncTarget = () => {
        const { min, max } = getTotalRange(settings);
        targetInput.min = String(min);
        targetInput.max = String(max + 1);
        const target = resolveTarget(settings);
        if (settings.difficulty === 'custom') {
            targetInput.hidden = false;
            targetInput.value = String(target);
        } else {
            targetInput.hidden = true;
        }
        targetText.textContent = formatLocaleSlots(translate('Need ${0}+ (${1}, ${2}-${3})', 'scoped.dice.target', { fallbackKey: 'Need ${0}+ (${1}, ${2}-${3})' }), target, formatDiceNotation(settings), min, max);
    };

    const resetResult = () => {
        if (state.rolling) {
            return;
        }
        state.result = null;
        matchTray(settings);
        root.dataset.outcome = '';
        outcome.textContent = translate('Tap the dice to roll');
        breakdown.textContent = '';
        sendButton.disabled = true;
        addButton.disabled = true;
    };

    const onSettingsChange = ({ redrawDice = false } = {}) => {
        saveSettings();
        if (redrawDice) {
            renderTray();
        }
        syncTarget();
        resetResult();
    };

    targetInput.addEventListener('change', () => {
        const { min, max } = getTotalRange(settings);
        const value = Math.min(max + 1, Math.max(min, Math.round(Number(targetInput.value) || 0)));
        settings.customTarget = value;
        onSettingsChange();
    });

    const dieField = el('div', { className: 'neco-dice-field' }, [
        el('span', { className: 'neco-dice-label', 'data-i18n-ignore': true, text: translate('Die', 'scoped.dice.die', { fallbackKey: 'Die' }) }),
        createSegmented(translate('Die', 'scoped.dice.die', { fallbackKey: 'Die' }), 'sides', DICE_SIDES.map(sides => ({ value: sides, label: `d${sides}` })), settings.sides, value => {
            settings.sides = normaliseSides(value);
            onSettingsChange({ redrawDice: true });
        }),
    ]);

    const countField = el('div', { className: 'neco-dice-field neco-dice-field-compact' }, [
        el('span', { className: 'neco-dice-label', 'data-i18n-ignore': true, text: translate('Dice', 'scoped.dice.count', { fallbackKey: 'Dice' }) }),
        createStepper('dice', translate('Dice', 'scoped.dice.count', { fallbackKey: 'Dice' }), settings.count, 1, MAX_DICE, value => {
            settings.count = normaliseCount(value);
            onSettingsChange({ redrawDice: true });
        }),
    ]);

    const modifierField = el('div', { className: 'neco-dice-field neco-dice-field-compact' }, [
        el('span', { className: 'neco-dice-label', 'data-i18n-ignore': true, text: translate('Bonus', 'scoped.dice.bonus', { fallbackKey: 'Bonus' }) }),
        createStepper('bonus', translate('Bonus', 'scoped.dice.bonus', { fallbackKey: 'Bonus' }), settings.modifier, -MAX_MODIFIER, MAX_MODIFIER, value => {
            settings.modifier = normaliseModifier(value);
            onSettingsChange();
        }, formatModifier),
    ]);

    const difficultyField = el('div', { className: 'neco-dice-field' }, [
        el('span', { className: 'neco-dice-label', 'data-i18n-ignore': true, text: translate('Difficulty', 'scoped.dice.difficulty', { fallbackKey: 'Difficulty' }) }),
        createSegmented(translate('Difficulty', 'scoped.dice.difficulty', { fallbackKey: 'Difficulty' }), 'difficulty', [
            ...DIFFICULTIES.map(item => ({ value: item.id, label: DIFFICULTY_LABELS[item.id]() })),
            { value: 'custom', label: translate('Custom', 'scoped.dice.custom', { fallbackKey: 'Custom' }), title: translate('Set your own target number') },
        ], settings.difficulty, value => {
            if (value === 'custom' && settings.difficulty !== 'custom') {
                settings.customTarget = resolveTarget(settings);
            }
            settings.difficulty = value;
            onSettingsChange();
        }),
        el('div', { className: 'neco-dice-target' }, [targetText, targetInput]),
    ]);

    const modeField = el('div', { className: 'neco-dice-field' }, [
        el('span', { className: 'neco-dice-label', 'data-i18n-ignore': true, text: translate('Luck', 'scoped.dice.luck', { fallbackKey: 'Luck' }) }),
        createSegmented(translate('Luck', 'scoped.dice.luck', { fallbackKey: 'Luck' }), 'mode', Object.values(ROLL_MODES).map(mode => ({
            value: mode,
            label: MODE_LABELS[mode](),
            title: mode === ROLL_MODES.ADVANTAGE ? translate('Roll twice and keep the higher total') : mode === ROLL_MODES.DISADVANTAGE ? translate('Roll twice and keep the lower total') : translate('Roll once'),
        })), settings.mode, value => {
            settings.mode = normaliseMode(value);
            onSettingsChange();
        }),
    ]);

    const options = el('details', { className: 'neco-dice-options' }, [
        el('summary', { text: translate('Roll options') }),
        createCheckbox('criticals', translate('Critical rolls'), translate('All dice on their highest face is a critical success; all ones is a critical failure')),
        createCheckbox('partials', translate('Partial successes'), translate('Just missing the target still succeeds, with a cost')),
        createCheckbox('rollOnOpen', translate('Roll when the Companion panel opens'), translate('Roll straight away the first time the dice appear in a panel or window')),
        createCheckbox('autoRoll', translate('Auto roll'), translate('Roll fresh dice by themselves after every reply, so a roll is always waiting for your next message')),
        createCheckbox('autoSend', translate('Auto send'), translate('Put the waiting roll after each message you send, without adding it to the message box')),
    ]);

    const controls = el('div', { className: 'neco-dice-controls' }, [
        actionField,
        dieField,
        el('div', { className: 'neco-dice-row' }, [countField, modifierField]),
        difficultyField,
        modeField,
        options,
    ]);
    root.append(status, stage, controls, actions);

    const clearTimers = () => {
        for (const timer of state.timers) {
            clearTimeout(timer);
            clearInterval(timer);
        }
        state.timers = [];
    };

    const showResult = (rolled) => {
        state.result = rolled;
        state.pending = null;
        state.rolling = false;
        root.classList.remove('is-rolling');
        const faces = tray.querySelectorAll('.neco-dice-face');
        rolled.dice.forEach((value, index) => {
            if (faces[index]) {
                faces[index].textContent = String(value);
            }
        });
        const isSkillCheck = rolled.check === 'skill';
        const dice = tray.querySelectorAll('.neco-dice-die');
        dice.forEach((die, index) => {
            const value = rolled.dice[index];
            const best = isSkillCheck ? 1 : rolled.sides;
            const worst = isSkillCheck ? rolled.sides : 1;
            die.dataset.face = value === best ? 'max' : value === worst ? 'min' : '';
        });
        root.dataset.outcome = getOutcomeKey(rolled.outcome);
        outcome.replaceChildren(
            el('i', { className: `fa-solid ${OUTCOME_ICONS[rolled.outcome]}`, 'aria-hidden': 'true' }),
            el('span', { 'data-i18n-ignore': true, text: OUTCOME_LABELS[rolled.outcome]?.() ?? rolled.outcome }),
        );
        if (isSkillCheck) {
            breakdown.textContent = formatLocaleSlots(translate('${0}: ${1}, needs ${2} or under', 'scoped.dice.skill_result'),
                rolled.skill || translate('Skill', 'scoped.dice.skill', { fallbackKey: 'Skill' }), rolled.total, rolled.target);
        } else {
            const modifierText = rolled.modifier ? ` ${rolled.modifier > 0 ? '+' : '-'} ${Math.abs(rolled.modifier)}` : '';
            const sum = rolled.dice.join(' + ') + modifierText;
            breakdown.textContent = rolled.droppedDice.length
                ? formatLocaleSlots(translate('${0} = ${1} vs ${2} (other roll ${3})', 'scoped.dice.result_with_other_roll'), sum, rolled.total, rolled.target, rolled.droppedDice.join(' + '))
                : formatLocaleSlots(translate('${0} = ${1} vs ${2}', 'scoped.dice.result'), sum, rolled.total, rolled.target);
        }
        sendButton.disabled = false;
        addButton.disabled = false;
    };

    // A skill check comes from a CYOA or Doors choice: the tag passed in, or
    // the one in the message box when the dice are tapped.
    const roll = ({ check = parseSkillCheck(getComposer()?.value) } = {}) => {
        if (state.rolling) {
            return state.pending ?? state.result;
        }
        clearTimers();
        const rolled = check
            ? rollSkillCheck({ ...check, action: actionInput.value || check.action })
            : rollDice({
                ...settings,
                action: actionInput.value,
            });
        matchTray(rolled);
        if (prefersReducedMotion()) {
            showResult(rolled);
            return rolled;
        }
        state.rolling = true;
        state.pending = rolled;
        root.dataset.outcome = '';
        root.classList.remove('is-rolling');
        void root.offsetWidth;
        root.classList.add('is-rolling');
        outcome.textContent = translate('Rolling...');
        breakdown.textContent = '';
        sendButton.disabled = true;
        addButton.disabled = true;
        const faces = tray.querySelectorAll('.neco-dice-face');
        const flicker = setInterval(() => {
            for (const face of faces) {
                face.textContent = String(Math.floor(Math.random() * rolled.sides) + 1);
            }
        }, FLICKER_INTERVAL_MS);
        state.timers.push(flicker);
        state.timers.push(setTimeout(() => {
            clearInterval(flicker);
            showResult(rolled);
        }, ROLL_DURATION_MS + ((settings.count - 1) * 70)));
        return rolled;
    };

    rollButton.addEventListener('click', () => roll());

    const getRollAction = (rolled) => actionInput.value || (rolled.check === 'skill' ? rolled.action : '');
    const getRollLine = () => (state.result ? formatRollLine({ ...state.result, action: getRollAction(state.result) }) : '');

    addButton.addEventListener('click', () => {
        const line = getRollLine();
        if (!line) {
            return;
        }
        insertIntoComposer(line);
        // The phone panel covers the composer. A deliberate Add reveals it, but
        // only the panel hosting this widget, never an unrelated window.
        const host = root.closest?.(DICE_COMPANION_HOST_SELECTOR);
        if (host?.dataset?.necoDiceSurface === 'panel') {
            globalThis.document?.dispatchEvent?.(new Event(DICE_COMPANION_COMPOSER_REQUEST_EVENT));
        }
        focusComposer();
    });

    sendButton.addEventListener('click', async () => {
        const line = getRollLine();
        if (!line) {
            return;
        }
        insertIntoComposer(line);
        await sendTextareaMessage();
    });

    actionInput.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
            event.preventDefault();
            roll();
        }
    });

    renderTray();
    syncTarget();

    return {
        root,
        state,
        roll,
        getLine: getRollLine,
        focus: () => rollButton.focus({ preventScroll: true }),
        destroy: clearTimers,
        // The roll that goes out with a message: the one waiting (or still
        // spinning) unless it already went, otherwise a fresh one when asked.
        takeForSend({ rollIfNeeded = false, check = null } = {}) {
            const waiting = state.rolling ? state.pending : state.result;
            const usable = waiting && waiting !== state.spentRoll
                && (check ? isSameSkillCheck(waiting, check) : waiting.check !== 'skill');
            const rolled = usable ? waiting : rollIfNeeded ? roll({ check }) : null;
            if (!rolled) {
                return null;
            }
            return { rolled, line: formatRollLine({ ...rolled, action: getRollAction(rolled) }) };
        },
        markSent(rolled = state.pending ?? state.result, { clearAction = false } = {}) {
            state.spentRoll = rolled;
            if (clearAction) {
                actionInput.value = '';
            }
        },
        needsRoll: () => !state.rolling && (!state.result || state.result === state.spentRoll),
        resetForChat() {
            clearTimers();
            state.rolling = false;
            state.result = null;
            state.pending = null;
            state.spentRoll = null;
            renderTray();
            root.classList.remove('is-rolling');
            root.dataset.outcome = '';
            outcome.textContent = translate('Tap the dice to roll');
            breakdown.textContent = '';
            actionInput.value = '';
            sendButton.disabled = true;
            addButton.disabled = true;
        },
        onOptionsChanged: key => {
            if (key === 'criticals' || key === 'partials') {
                resetResult();
            }
            if (key === 'autoRoll') {
                ensureWaitingRoll();
            }
        },
        syncAvailability(agent) {
            const globallyEnabled = areAgentsGloballyEnabled();
            const enabledForScope = agent ? isAgentEnabledForCurrentScope(agent) : false;
            const hidden = agent ? isAgentHidden(agent.id) : false;
            rollButton.disabled = !globallyEnabled || !enabledForScope;
            if (!globallyEnabled) {
                status.hidden = false;
                status.textContent = translate('Agents are off. Turn them on in Agents to roll for a reply.');
            } else if (!enabledForScope) {
                status.hidden = false;
                status.textContent = translate('This companion is off.');
            } else if (hidden) {
                status.hidden = false;
                status.textContent = translate('This companion is hidden, so the next reply will not see the roll.');
            } else {
                status.hidden = true;
                status.textContent = '';
            }
            if (rollButton.disabled) {
                sendButton.disabled = true;
                addButton.disabled = true;
            } else if (state.result) {
                sendButton.disabled = false;
                addButton.disabled = false;
            }
        },
    };
}

function getComposer() {
    return /** @type {HTMLTextAreaElement|null} */ (document.getElementById('send_textarea'));
}

function insertIntoComposer(line) {
    const composer = getComposer();
    if (!composer) {
        return;
    }
    const existing = composer.value.replace(/\s+$/u, '');
    composer.value = existing ? `${existing}\n${line}` : line;
    composer.dispatchEvent(new Event('input', { bubbles: true }));
}

function focusComposer() {
    const composer = getComposer();
    if (!composer) {
        return;
    }
    composer.focus({ preventScroll: true });
    composer.setSelectionRange(composer.value.length, composer.value.length);
}

function ensureWidget() {
    if (!widget) {
        widget = buildWidget();
    }
    return widget;
}

function isHostVisible(host, messageIndex) {
    if (!host?.isConnected) {
        return false;
    }
    const panel = host.closest('#ica--tracker-panel');
    if (panel) {
        if (panel.getAttribute('aria-hidden') === 'true' || isAgentHidden(host.dataset.necoDiceAgent)) {
            return false;
        }
        const currentChat = chat?.[messageIndex];
        if (currentChat && chat.indexOf(currentChat) !== messageIndex) {
            return false;
        }
    }
    if (host.closest('[hidden]')) {
        return false;
    }
    const windowLayer = host.closest('.ica--cwin-layer');
    if (windowLayer?.hidden) {
        return false;
    }
    const windowSection = host.closest('.ica--cwin');
    if (windowSection) {
        if (windowSection.hidden
            || windowSection.getAttribute('aria-hidden') === 'true'
            || windowSection.dataset.collapsed === 'true'
            || windowSection.dataset.temporaryCollapse === 'true') {
            return false;
        }
    }
    return true;
}

function chooseHost() {
    const hosts = [...document.querySelectorAll(DICE_COMPANION_HOST_SELECTOR)];
    let best = null;
    let bestRank = -1;
    let bestMessageIndex = -1;
    for (const host of hosts) {
        const surface = host.dataset.necoDiceSurface || 'card';
        const messageIndex = Number(host.dataset.necoDiceMessageIndex ?? -1);
        if (!isHostVisible(host, messageIndex)) {
            continue;
        }
        const rank = surface === 'window' ? 3 : surface === 'panel' ? 2 : 1;
        if (rank > bestRank || (rank === bestRank && messageIndex > bestMessageIndex)) {
            best = host;
            bestRank = rank;
            bestMessageIndex = messageIndex;
        }
    }
    return best;
}

function syncHost() {
    if (!widget || !document?.body) {
        return;
    }
    const host = chooseHost();
    if (!host) {
        if (widget.root.isConnected) {
            widget.root.remove();
        }
        return;
    }

    const agentId = host.dataset.necoDiceAgent || '';
    const agent = getAgentById(agentId);
    widget.state.agentId = agentId;
    widget.syncAvailability(agent);

    if (widget.root.parentElement !== host) {
        host.append(widget.root);
    }

    const surface = host.dataset.necoDiceSurface || 'card';
    if (!autoRolled && surface !== 'card' && settings.rollOnOpen && !isAgentHidden(agentId) && !widget.state.result && !widget.state.rolling) {
        autoRolled = true;
        globalThis.setTimeout(() => widget?.roll(), 0);
    }
}

function scheduleHostSync() {
    if (hostsRefreshFrame) {
        return;
    }
    hostsRefreshFrame = requestAnimationFrame(() => {
        hostsRefreshFrame = 0;
        syncHost();
    });
}

function syncAfterAgentChange() {
    scheduleHostSync();
}

function handleLocalRun(agentId, messageIndex = -1) {
    const agent = getAgentById(agentId);
    if (!agent || !widget || !areAgentsGloballyEnabled() || !isAgentEnabledForCurrentScope(agent)) {
        return null;
    }
    widget.state.agentId = agentId;
    widget.syncAvailability(agent);
    const rolled = widget.roll();
    if (rolled && !widget.root.isConnected) {
        globalThis.toastr?.info?.(formatLocaleSlots(translate('Rolled ${0} vs ${1}. ${2}', 'scoped.dice.run_result', { fallbackKey: 'Rolled ${0} vs ${1}. ${2}' }), rolled.total, rolled.target, getDiceRunHint(getCompanionConfig(agent).displayMode, translate)));
    }
    return { agentId, messageIndex, changed: false, local: true, result: null };
}

function getActiveDiceAgent() {
    if (!areAgentsGloballyEnabled()) {
        return null;
    }
    const current = getAgentById(widget?.state.agentId);
    const agent = isDiceRollerAgent(current) ? current : getEnabledAgents().find(isDiceRollerAgent);
    if (!agent || !isAgentEnabledForCurrentScope(agent) || isAgentHidden(agent.id)) {
        return null;
    }
    return agent;
}

function ensureWaitingRoll() {
    if (settings.autoRoll && widget?.needsRoll() && getActiveDiceAgent()) {
        widget.roll({ check: null });
    }
}

function rollAfterReply(_messageId, type) {
    if (type === 'first_message' || type === 'impersonate') {
        return;
    }
    ensureWaitingRoll();
}

/**
 * Auto send: the roll goes into the sent message after the typed text, and
 * the message box is left alone. A message carrying a CYOA or Doors skill tag
 * gets that check rolled, and so does a message that starts with the numbers
 * of tagged choices, such as '1, then 2', one roll per choice.
 */
function addRollAfterMessage({ text, type }) {
    if (!widget || type !== 'normal' || !String(text ?? '').trim()) {
        return null;
    }
    if (parseRollLines(text).length) {
        widget.markSent();
        return null;
    }
    if (!settings.autoSend || !getActiveDiceAgent()) {
        return null;
    }
    const tagged = parseSkillCheck(text);
    const [check = null, ...laterChecks] = tagged ? [tagged] : getChosenSkillChecks(text);
    const ready = widget.takeForSend({ rollIfNeeded: settings.autoRoll || Boolean(check), check });
    if (!ready) {
        return null;
    }
    const laterLines = laterChecks.map(later => formatRollLine(rollSkillCheck(later)));
    return {
        text: [ready.line, ...laterLines].join('\n'),
        onSent: () => widget?.markSent(ready.rolled, { clearAction: true }),
    };
}

function getCompanionNotes(message) {
    const swipeExtra = !message.is_user && Array.isArray(message.swipe_info)
        ? message.swipe_info[message.swipe_id]?.extra
        : null;
    const results = swipeExtra && COMPANION_RESULTS_EXTRA_KEY in swipeExtra
        ? swipeExtra[COMPANION_RESULTS_EXTRA_KEY]
        : message.extra?.[COMPANION_RESULTS_EXTRA_KEY];
    return Object.values(results && typeof results === 'object' ? results : {})
        .filter(result => result?.status === 'done')
        .map(result => String(result.content ?? ''));
}

/** The tagged choices offered since the person last wrote, in a reply or its Companion notes. */
function findOfferedSkillChoices() {
    for (let index = chat.length - 1; index >= 0; index--) {
        const message = chat[index];
        if (!message || message.is_user) {
            break;
        }
        for (const text of [...getCompanionNotes(message), message.mes]) {
            const choices = parseSkillChoices(text);
            if (choices.size) {
                return choices;
            }
        }
    }
    return new Map();
}

function getChosenSkillChecks(text) {
    const numbers = parseChoiceReferences(text);
    if (!numbers.length) {
        return [];
    }
    const choices = findOfferedSkillChoices();
    return numbers.map(number => choices.get(number)).filter(Boolean);
}

function describeRollChip(roll) {
    const label = OUTCOME_LABELS[roll.outcome]?.() ?? roll.outcome;
    const outcome = label.toUpperCase() === roll.outcome ? roll.outcome : label;
    const skillSuffix = ' check, d100 roll under';
    const details = roll.details.endsWith(skillSuffix)
        ? formatLocaleSlots(translate('${0} check, d100 roll under', 'scoped.dice.chip_skill'),
            roll.details.slice(0, -skillSuffix.length) || translate('Skill', 'scoped.dice.skill', { fallbackKey: 'Skill' }))
        : roll.details;
    let text;
    if (roll.action && details) {
        text = formatLocaleSlots(translate('${0} - rolled ${1} vs ${2} (${3}) - ${4}', 'scoped.dice.chip_action_details'),
            roll.action, roll.total, roll.target, details, outcome);
    } else if (roll.action) {
        text = formatLocaleSlots(translate('${0} - rolled ${1} vs ${2} - ${3}', 'scoped.dice.chip_action'),
            roll.action, roll.total, roll.target, outcome);
    } else if (details) {
        text = formatLocaleSlots(translate('Rolled ${0} vs ${1} (${2}) - ${3}', 'scoped.dice.chip_details'),
            roll.total, roll.target, details, outcome);
    } else {
        text = formatLocaleSlots(translate('Rolled ${0} vs ${1} - ${2}', 'scoped.dice.chip'),
            roll.total, roll.target, outcome);
    }
    return { details, text: '\u{1F3B2} ' + text };
}

function decorateTextNode(node) {
    const text = node.nodeValue ?? '';
    const rolls = parseRollLines(text);
    if (rolls.length === 0) {
        return;
    }
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    for (const roll of rolls) {
        if (roll.index > cursor) {
            fragment.append(text.slice(cursor, roll.index));
        }
        const { details, text: caption } = describeRollChip(roll);
        const chip = el('span', {
            className: CHIP_CLASS,
            dataset: { outcome: getOutcomeKey(roll.outcome) },
            'data-i18n-ignore': true,
            title: details || undefined,
        }, [
            el('i', { className: `fa-solid ${OUTCOME_ICONS[roll.outcome] ?? 'fa-dice-d20'}`, 'aria-hidden': 'true' }),
            el('span', { text: caption }),
        ]);
        fragment.append(chip);
        cursor = roll.index + roll.text.length;
    }
    if (cursor < text.length) {
        fragment.append(text.slice(cursor));
    }
    node.replaceWith(fragment);
}

function decorateChat() {
    decorateFrame = 0;
    const chatRoot = document.getElementById('chat');
    if (!chatRoot) {
        return;
    }
    const nodes = [];
    for (const messageText of chatRoot.querySelectorAll('.mes[is_user="true"] .mes_text')) {
        if (!messageText.textContent?.includes('\u{1F3B2}')) {
            continue;
        }
        const walker = document.createTreeWalker(messageText, NodeFilter.SHOW_TEXT, {
            acceptNode: node => (node.parentElement?.closest(`.${CHIP_CLASS}`) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
        });
        while (walker.nextNode()) {
            nodes.push(walker.currentNode);
        }
    }
    if (!nodes.length) {
        return;
    }
    // Chips can rewrap an older message above the reader; keep the line being read in place.
    const rows = [...new Set(nodes.map(node => node.parentElement?.closest('.mes')).filter(Boolean))];
    changeRowsForReader(chatRoot, rows, () => nodes.forEach(decorateTextNode));
}

function scheduleDecorate() {
    if (decorateFrame) {
        return;
    }
    decorateFrame = requestAnimationFrame(decorateChat);
}

/**
 * Starts the Dice Roller companion widget and the roll chips in sent messages.
 * Safe to call more than once.
 */
export function initDiceRollerCompanion() {
    if (initialised) {
        return;
    }
    initialised = true;
    loadSettings();
    ensureWidget();
    setDiceCompanionRunner(handleLocalRun);
    setExtensionPrompt(LEGACY_PROMPT_KEY, '', extension_prompt_types.IN_CHAT, 0);
    for (const eventName of [
        event_types.USER_MESSAGE_RENDERED,
        event_types.MESSAGE_UPDATED,
        event_types.MESSAGE_EDITED,
        event_types.MORE_MESSAGES_LOADED,
        event_types.CHAT_LOADED,
        event_types.CHARACTER_MESSAGE_RENDERED,
    ]) {
        if (eventName) {
            eventSource.on(eventName, scheduleDecorate);
        }
    }
    registerComposerSendHook(addRollAfterMessage);
    eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, rollAfterReply);
    eventSource.on(event_types.CHAT_CHANGED, () => {
        autoRolled = false;
        widget?.resetForChat();
        setExtensionPrompt(LEGACY_PROMPT_KEY, '', extension_prompt_types.IN_CHAT, 0);
        scheduleDecorate();
        scheduleHostSync();
    });
    document.addEventListener(DICE_COMPANION_HOSTS_CHANGED_EVENT, scheduleHostSync);
    document.addEventListener('neconyan:agents-changed', syncAfterAgentChange);
    document.addEventListener('toggle', event => {
        const target = event.target;
        if (target?.matches?.('.ica--companion-card') || target?.closest?.('.ica--companion-card')) {
            scheduleHostSync();
        }
    }, true);
    scheduleDecorate();
    scheduleHostSync();
}
