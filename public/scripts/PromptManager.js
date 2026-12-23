'use strict';

import { DOMPurify } from '../lib.js';

import { event_types, eventSource, is_send_press, main_api, saveSettingsDebounced, substituteParams } from '../script.js';
import { is_group_generating } from './group-chats.js';
import { getCurrentOpenAIPresetPromptOrder, Message, TokenHandler } from './openai.js';
import { power_user } from './power-user.js';
import { debounce, waitUntilCondition, escapeHtml, uuidv4 } from './utils.js';
import { debounce_timeout } from './constants.js';
import { renderTemplateAsync } from './templates.js';
import { Popup } from './popup.js';
import { isUiClosing, setUiVisibility } from './ui-motion.js';
import { t } from './i18n.js';
import { isMobile } from './RossAscends-mods.js';
import { getPromptDisplayTokenCounts, getPromptSourceTokenCounts, isCommentOnlyPromptContent, mergePromptTokenCounts } from './prompt-token-counts.js';
import { getRenderedMarkerPrompt } from './prompt-manager-marker-preview.js';
import { getPromptPreview } from './prompt-preview.js';
import { clearPromptSetVariables, clearStalePromptVariables } from './prompt-variable-cleanup.js';
import { promptSetsVariables } from './prompt-variable-names.js';
import { withReadOnlyVariables } from './variable-read-only.js';
import { createVariablePreview } from './variable-preview.js';
import { RUNTIME_AGENTS_IDENTIFIER, resolveInChatAgentTokenUsage } from './in-chat-agent-inspection.js';
import { PINNED_PROMPTS_FIELD, normalizePinnedPromptIds, setPinnedPromptId } from './pinned-prompt-toggles.js';
import {
    PROMPT_OPTIONS_FIELD,
    compilePromptOptions,
    countPromptOptions,
    hasPromptOptions,
    normalisePromptOptions,
    promptOptionFoldKey,
    promptOptionsTemplate,
    reconcilePromptOptions,
    renderPromptOptionsHtml,
    stripPromptOptionMarkers,
    togglePromptOption,
} from './prompt-options.js';
import {
    resolvePromptManagerRenderState,
    resolvePromptManagerScrollRestore,
} from './prompt-manager-lifecycle/index.js';

function debouncePromise(func, delay) {
    let timeoutId;

    return (...args) => {
        clearTimeout(timeoutId);

        return new Promise((resolve) => {
            timeoutId = setTimeout(() => {
                const result = func(...args);
                resolve(result);
            }, delay);
        });
    };
}

const DEFAULT_DEPTH = 4;
const DEFAULT_ORDER = 100;
const PROMPT_MANAGER_DESKTOP_SPLIT_QUERY = '(min-width: 961px)';

/**
 * @enum {number}
 */
export const INJECTION_POSITION = {
    RELATIVE: 0,
    ABSOLUTE: 1,
};

/**
 * Register migrations for the prompt manager when settings are loaded or an Open AI preset is loaded.
 */
const registerPromptManagerMigration = () => {
    const migrate = (settings, savePreset = null, presetName = null) => {
        if ('Default' === presetName) return;

        if (settings.main_prompt || settings.nsfw_prompt || settings.jailbreak_prompt) {
            console.log('Running prompt manager configuration migration');
            if (settings.prompts === undefined || settings.prompts.length === 0) settings.prompts = structuredClone(chatCompletionDefaultPrompts.prompts);

            const findPrompt = (identifier) => settings.prompts.find(prompt => identifier === prompt.identifier);
            if (settings.main_prompt) {
                findPrompt('main').content = settings.main_prompt;
                delete settings.main_prompt;
            }

            if (settings.nsfw_prompt) {
                findPrompt('nsfw').content = settings.nsfw_prompt;
                delete settings.nsfw_prompt;
            }

            if (settings.jailbreak_prompt) {
                findPrompt('jailbreak').content = settings.jailbreak_prompt;
                delete settings.jailbreak_prompt;
            }

            if (savePreset && presetName) savePreset(presetName, settings, false);
        }
    };

    eventSource.on(event_types.SETTINGS_LOADED_BEFORE, settings => migrate(settings));
    eventSource.on(event_types.OAI_PRESET_CHANGED_BEFORE, event => migrate(event.preset, event.savePreset, event.presetName));
};

/**
 * Represents a prompt.
 */
class Prompt {
    /**
     * Indicates if the prompt is enabled.
     * @type {boolean}
     */
    enabled;

    /**
     * Unique identifier for the prompt.
     * @type {string}
     */
    identifier;

    /**
     * Role of the prompt, e.g., 'system', 'user', etc.
     * @type {string}
     */
    role;

    /**
     * Content of the prompt.
     * @type {string}
     */
    content;

    /**
     * Display name of the prompt.
     * @type {string}
     */
    name;

    /**
     * Indicates if the prompt is a system prompt.
     * @type {boolean}
     */
    system_prompt;

    /**
     * Position of the prompt in the prompt list.
     * @type {string|number}
     */
    position;

    /**
     * Inject position of the prompt (relative = 0 or in-chat = 1)
     * @type {number}
     */
    injection_position;

    /**
     * Depth of the prompt in the chat.
     * @type {number}
     */
    injection_depth;

    /**
     * Order of the prompt in the chat.
     * @type {number}
     */
    injection_order;

    /**
     * Indicates if the prompt should not be overridden.
     * @type {boolean}
     */
    forbid_overrides;

    /**
     * Prompt is added by an extension.
     * @type {boolean}
     */
    extension;

    /**
     * A list of generation type triggers for the prompt injection.
     * @type {string[]}
     */
    injection_trigger;

    /**
     * Indicates if the prompt is a marker prompt.
     * @type {boolean}
     */
    marker;

    /**
     * Create a new Prompt instance.
     *
     * @param {Object} [param0] - Object containing the properties of the prompt.
     * @param {string} [param0.identifier] - The unique identifier of the prompt.
     * @param {string} [param0.role] - The role associated with the prompt.
     * @param {string} [param0.content] - The content of the prompt.
     * @param {string} [param0.name] - The name of the prompt.
     * @param {boolean} [param0.system_prompt] - Indicates if the prompt is a system prompt.
     * @param {string|number} [param0.position] - The position of the prompt in the prompt list.
     * @param {number} [param0.injection_position] - The insert position of the prompt.
     * @param {number} [param0.injection_depth] - The depth of the prompt in the chat.
     * @param {number} [param0.injection_order] - The order of the prompt in the chat.
     * @param {string[]} [param0.injection_trigger] - The generation type trigger for the prompt injection.
     * @param {boolean} [param0.forbid_overrides] - Indicates if the prompt should not be overridden.
     * @param {boolean} [param0.extension] - Prompt is added by an extension.
     */
    constructor({ identifier, role, content, name, system_prompt, position, injection_depth, injection_position, forbid_overrides, extension, injection_order, injection_trigger } = {}) {
        this.identifier = identifier;
        this.role = role;
        this.content = content;
        this.name = name;
        this.system_prompt = system_prompt;
        this.position = position;
        this.injection_depth = injection_depth;
        this.injection_position = injection_position;
        this.forbid_overrides = forbid_overrides;
        this.extension = extension ?? false;
        this.injection_order = injection_order ?? DEFAULT_ORDER;
        this.injection_trigger = injection_trigger ?? [];
    }
}

/**
 * Representing a collection of prompts.
 */
export class PromptCollection {
    /**
     * List of Prompts in the collection.
     * @type {Prompt[]}
     */
    collection = [];

    /**
     * List of identifiers of prompts that have been overridden.
     * @type {string[]}
     */
    overriddenPrompts = [];

    /**
     * Create a new PromptCollection instance.
     *
     * @param {...Prompt} prompts - An array of Prompt instances.
     */
    constructor(...prompts) {
        this.add(...prompts);
    }

    /**
     * Checks if the provided instances are of the Prompt class.
     *
     * @param {...Prompt} prompts - Instances to check.
     * @throws Will throw an error if one or more instances are not of the Prompt class.
     */
    checkPromptInstance(...prompts) {
        for (let prompt of prompts) {
            if (!(prompt instanceof Prompt)) {
                throw new Error('Only Prompt instances can be added to PromptCollection');
            }
        }
    }

    /**
     * Adds new Prompt instances to the collection.
     *
     * @param {...Prompt} prompts - An array of Prompt instances.
     */
    add(...prompts) {
        this.checkPromptInstance(...prompts);
        this.collection.push(...prompts);
    }

    /**
     * Sets a Prompt instance at a specific position in the collection.
     *
     * @param {Prompt} prompt - The Prompt instance to set.
     * @param {number} position - The position in the collection to set the Prompt instance.
     */
    set(prompt, position) {
        this.checkPromptInstance(prompt);
        this.collection[position] = prompt;
    }

    /**
     * Retrieves a Prompt instance from the collection by its identifier.
     *
     * @param {string} identifier - The identifier of the Prompt instance to retrieve.
     * @returns {Prompt} The Prompt instance with the provided identifier, or undefined if not found.
     */
    get(identifier) {
        return this.collection.find(prompt => prompt.identifier === identifier);
    }

    /**
     * Retrieves the index of a Prompt instance in the collection by its identifier.
     *
     * @param {string} identifier - The identifier of the Prompt instance to find.
     * @returns {number} The index of the Prompt instance in the collection, or -1 if not found.
     */
    index(identifier) {
        return this.collection.findIndex(prompt => prompt.identifier === identifier);
    }

    /**
     * Checks if a Prompt instance exists in the collection by its identifier.
     *
     * @param {string} identifier - The identifier of the Prompt instance to check.
     * @returns {boolean} true if the Prompt instance exists in the collection, false otherwise.
     */
    has(identifier) {
        return this.index(identifier) !== -1;
    }

    /**
     * Overrides a prompt at a specific position in the collection.
     *
     * @param {Prompt} prompt - The Prompt instance to override.
     * @param {number} position - The position in the collection to override the Prompt instance.
     */
    override(prompt, position) {
        this.set(prompt, position);
        this.overriddenPrompts.push(prompt.identifier);
    }
}

class PromptManager {
    get promptSources() {
        return {
            charDescription: t`Character Description`,
            charPersonality: t`Character Personality`,
            scenario: t`Character Scenario`,
            personaDescription: t`Persona Description`,
            worldInfoBefore: t`World Info (↑Char)`,
            worldInfoAfter: t`World Info (↓Char)`,
        };
    }

    constructor() {
        this.systemPrompts = [
            'main',
            'nsfw',
            'jailbreak',
            'enhanceDefinitions',
        ];

        this.overridablePrompts = [
            'main',
            'jailbreak',
        ];

        this.overriddenPrompts = [];

        this.configuration = {
            version: 1,
            prefix: '',
            containerIdentifier: '',
            listIdentifier: '',
            listItemTemplateIdentifier: '',
            toggleDisabled: [],
            promptOrder: {
                strategy: 'global',
                dummyId: 100000,
            },
            sortableDelay: 30,
            warningTokenThreshold: 1500,
            dangerTokenThreshold: 500,
            defaultPrompts: {
                main: '',
                nsfw: '',
                jailbreak: '',
                enhanceDefinitions: '',
            },
            // Returns a promise for the original row when the active preset restores its own rows, otherwise null.
            getDefaultPrompt: null,
        };

        // Changes whenever the edit form is cleared or loaded, so a late reset is dropped.
        this.editFormVersion = 0;

        // Chatcompletion configuration object
        this.serviceSettings = null;

        // DOM element containing the prompt manager
        this.containerElement = null;

        // DOM element containing the prompt list
        this.listElement = null;

        // Currently selected character
        this.activeCharacter = null;

        // Message collection of the most recent chatcompletion
        this.messages = null;

        // Detached, inspection-only In-Chat Agent messages from the latest prompt assembly.
        this.runtimeAgentMessages = null;

        // The current token handler instance
        this.tokenHandler = null;

        // Token usage of last dry run
        this.tokenUsage = 0;

        // Prompt row token counts of last dry run/live generation.
        this.promptTokenCounts = {};

        // One-shot scroll restore captured before save-time layout changes.
        this.pendingPromptManagerScrollPosition = null;

        // Prompt row token counts calculated from enabled preset prompt source text.
        this.sourcePromptTokenCounts = {};
        this.sourcePromptTokenUsage = 0;

        // Monotonic render token used to discard stale async renders.
        this.renderRequestId = 0;

        // Error state, contains error message.
        this.error = null;

        // Currently selected prompt shown in the editor pane.
        this.selectedPromptId = null;

        // Unsaved new-prompt draft currently open in the editor; preserved across async redraws until saved or cleared.
        this.pendingNewPromptId = null;

        // Prompt to scroll into view after the next render (just added or put back).
        this.pendingRevealPromptId = null;
        this.pendingRevealEditor = false;

        // Active editor pane area (`edit` / `inspect` / `preview`) when visible.
        this.activePopupArea = '';

        // Prompt preview update state.
        this.previewUpdateDebounced = null;
        this.previewTokenCountRequest = 0;

        // Original popup position before the desktop editor host moves it inline.
        this.popupOriginalParent = null;
        this.popupOriginalNextSibling = null;

        // Media query controlling the desktop split layout.
        this.desktopSplitMediaQuery = window.matchMedia(PROMPT_MANAGER_DESKTOP_SPLIT_QUERY);
        this.handleDesktopSplitChange = () => {
            this.syncPopupPlacement();
            this.syncEditorPaneState();
            this.syncListSelection();
        };

        /** Dry-run for generate, must return a promise  */
        this.tryGenerate = async () => { };

        /** Called to persist the configuration, must return a promise */
        this.saveServiceSettings = () => { return Promise.resolve(); };

        /** Toggle prompt button click */
        this.handleToggle = () => { };

        /** Prompt name click */
        this.handleInspect = () => { };

        /** Edit prompt button click */
        this.handleEdit = () => { };

        /** Prompt row click */
        this.handlePromptRowClick = () => { };

        /** Prompt editor tab click */
        this.handlePromptEditorTabClick = () => { };

        /** Detach prompt button click */
        this.handleDetach = () => { };

        /** Save prompt button click */
        this.handleSavePrompt = () => { };

        /** Reset prompt button click */
        this.handleResetPrompt = () => { };

        /** New prompt button click */
        this.handleNewPrompt = () => { };

        /** Delete prompt button click */
        this.handleDeletePrompt = () => { };

        /** Editor delete button click */
        this.handleEditorDeletePrompt = () => { };

        /** Append prompt button click */
        this.handleAppendPrompt = () => { };

        /** Import button click */
        this.handleImport = () => { };

        /** Full export click */
        this.handleFullExport = () => { };

        /** Character export click */
        this.handleCharacterExport = () => { };

        /** Character reset button click*/
        this.handleCharacterReset = () => { };

        /** Option sets opened with 'N more' in the prompt list, for this session only. */
        this.openOptionSets = new Set();

        /** Unsaved options of the prompt open in the edit form; null for marker prompts. */
        this.editOptionsDraft = null;
        this.optionsEditor = null;

        /** Debounced version of render */
        this.renderDebounced = debounce(this.render.bind(this), debounce_timeout.relaxed);
    }

    getPopupElement() {
        return document.getElementById(this.configuration.prefix + 'prompt_manager_popup');
    }

    getEditorHost() {
        return this.containerElement?.querySelector(`.${this.configuration.prefix}prompt_manager_editor_host`) ?? null;
    }

    capturePopupOrigin() {
        const popup = this.getPopupElement();

        if (!(popup instanceof HTMLElement) || this.popupOriginalParent instanceof HTMLElement) {
            return;
        }

        this.popupOriginalParent = popup.parentElement;
        this.popupOriginalNextSibling = popup.nextSibling;
    }

    restorePopupToOrigin() {
        const popup = this.getPopupElement();

        if (!(popup instanceof HTMLElement) || !(this.popupOriginalParent instanceof HTMLElement) || popup.parentElement === this.popupOriginalParent) {
            return;
        }

        if (this.popupOriginalNextSibling && this.popupOriginalNextSibling.parentNode === this.popupOriginalParent) {
            this.popupOriginalParent.insertBefore(popup, this.popupOriginalNextSibling);
        } else {
            this.popupOriginalParent.appendChild(popup);
        }
    }

    isDesktopSplitLayout() {
        return this.desktopSplitMediaQuery.matches && this.getEditorHost() instanceof HTMLElement;
    }

    syncPopupPlacement() {
        this.capturePopupOrigin();

        const popup = this.getPopupElement();
        const host = this.getEditorHost();

        if (!(popup instanceof HTMLElement)) {
            return;
        }

        if (this.isDesktopSplitLayout() && host instanceof HTMLElement) {
            if (popup.parentElement !== host) {
                host.appendChild(popup);
            }
            return;
        }

        this.restorePopupToOrigin();
    }

    syncEditorPaneState() {
        const isEditorVisible = this.isDesktopSplitLayout()
            && this.isPopupVisible()
            && Boolean(this.activePopupArea);

        this.containerElement?.classList.toggle(`${this.configuration.prefix}prompt_manager_has_editor`, isEditorVisible);
    }

    isPopupVisible() {
        const popup = this.getPopupElement();
        return popup instanceof HTMLElement && popup.style.display !== 'none';
    }

    syncListSelection() {
        const selectedClass = `${this.configuration.prefix}prompt_manager_prompt_selected`;
        const selectedPromptId = this.selectedPromptId;
        const isSelectionVisible = Boolean(selectedPromptId) && Boolean(this.activePopupArea) && this.isPopupVisible();

        this.listElement?.querySelectorAll(`.${this.configuration.prefix}prompt_manager_prompt`).forEach((element) => {
            if (!(element instanceof HTMLElement)) {
                return;
            }

            element.classList.toggle(selectedClass, isSelectionVisible && element.dataset.pmIdentifier === selectedPromptId);
        });
    }


    notifyUpdated(reason) {
        void eventSource.emit(event_types.PROMPT_MANAGER_UPDATED, { manager: this, reason });
    }

    isPromptScopeCurrent({ name, character, prompt, entry }) {
        return !this.isPresetChanging && Boolean(character && this.activeCharacter) && name === this.serviceSettings.preset_settings_openai && String(character.id) === String(this.activeCharacter.id) &&
            this.getPromptById(prompt.identifier) === prompt && this.getPromptOrderEntry(this.activeCharacter, prompt.identifier) === entry;
    }

    /** Mutate the existing order, never the named preset's saved enabled state. */
    setPromptEnabled(identifier, enabled, { deferRender = false, allowRestricted = false } = {}) {
        if (this.isPresetChanging || typeof identifier !== 'string' || !identifier || typeof enabled !== 'boolean' || !this.activeCharacter) return false;
        const prompt = this.getPromptById(identifier);
        const entry = this.getPromptOrderEntry(this.activeCharacter, identifier);
        if (!prompt || !entry || identifier === RUNTIME_AGENTS_IDENTIFIER || (!allowRestricted && !this.isPromptToggleAllowed(prompt)) || Boolean(entry.enabled) === enabled) return false;
        this.tokenHandler.getCounts()[identifier] = null;
        entry.enabled = enabled;
        if (!enabled && prompt.content) clearPromptSetVariables(prompt.content);
        for (const row of this.listElement?.querySelectorAll('[data-pm-identifier]') ?? []) {
            if (row.dataset.pmIdentifier !== identifier) continue;
            row.classList.toggle(`${this.configuration.prefix}prompt_manager_prompt_disabled`, !enabled);
            const button = row.querySelector('.prompt-manager-toggle-action');
            button?.setAttribute('aria-checked', String(enabled));
            button?.classList.toggle('fa-toggle-on', enabled);
            button?.classList.toggle('fa-toggle-off', !enabled);
        }
        this.notifyUpdated('enabled');
        if (!deferRender) {
            this.render();
            this.saveServiceSettings();
        }
        return true;
    }

    /**
     * Switches one option inside a prompt. The prompt list and the pinned panel both call this.
     * @returns {boolean} True when the option changed
     */
    setPromptOption(identifier, setId, optionId, on) {
        if (this.isPresetChanging || typeof identifier !== 'string' || !identifier || typeof on !== 'boolean' || identifier === RUNTIME_AGENTS_IDENTIFIER) return false;
        const prompt = this.getPromptById(identifier);
        const next = hasPromptOptions(prompt) ? togglePromptOption(prompt[PROMPT_OPTIONS_FIELD], setId, optionId, on) : null;
        if (!next) return false;
        const before = prompt.content;
        const { content, options } = compilePromptOptions(promptOptionsTemplate(before, next), next);
        prompt.content = content;
        prompt[PROMPT_OPTIONS_FIELD] = options;
        if (this.getPromptOrderEntry(this.activeCharacter, identifier)?.enabled) clearStalePromptVariables(before, content);
        this.tokenHandler.getCounts()[identifier] = null;
        this.syncPromptOptionChips(identifier);
        this.#syncOptionsDraft(identifier, options);
        this.notifyUpdated('options');
        this.#queuePromptManagerScrollRestore();
        this.render();
        this.saveServiceSettings();
        return true;
    }

    /** The option chips of one prompt, or '' when it has none. */
    getPromptOptionsHtml(prompt, openSets = this.openOptionSets) {
        return renderPromptOptionsHtml(prompt, {
            openSets,
            escape: escapeHtml,
            labels: { options: t`Options`, fewer: t`Show fewer`, more: count => t`${count} more`, count: count => t`${count} options` },
        });
    }

    /**
     * Makes the chips and 'N more' buttons inside a container work.
     * @param {ParentNode} container
     * @param {{openSets?: Set<string>, refresh?: (identifier: string) => void}} [view] Where opened sets are kept and how the chips are redrawn
     */
    bindPromptOptionControls(container, { openSets = this.openOptionSets, refresh = identifier => this.syncPromptOptionChips(identifier) } = {}) {
        for (const button of container.querySelectorAll('.prompt-manager-option-chip, .prompt-manager-option-more')) {
            const identifier = button.closest('[data-pm-identifier]').dataset.pmIdentifier;
            const scope = { name: this.serviceSettings.preset_settings_openai, character: this.activeCharacter,
                prompt: this.getPromptById(identifier), entry: this.getPromptOrderEntry(this.activeCharacter, identifier) };
            button.promptScope = scope;
            button.addEventListener('click', event => {
                event.preventDefault();
                event.stopPropagation();
                if (!this.isPromptScopeCurrent(scope)) return;
                const { setId, optionId } = button.dataset;
                if (optionId) {
                    this.setPromptOption(identifier, setId, optionId, button.getAttribute('aria-pressed') !== 'true');
                    return;
                }
                const key = promptOptionFoldKey(identifier, setId);
                if (!openSets.delete(key)) openSets.add(key);
                refresh(identifier);
            });
        }
    }

    /** Redraws one row's chips at once; the full render waits for a dry run. */
    syncPromptOptionChips(identifier) {
        for (const row of this.listElement?.querySelectorAll('[data-pm-identifier]') ?? []) {
            if (row.dataset.pmIdentifier !== identifier) continue;
            const current = row.querySelector('.prompt-manager-options');
            if (!current) continue;
            const focusSelector = this.getPromptOptionFocus(current);
            current.insertAdjacentHTML('afterend', this.getPromptOptionsHtml(this.getPromptById(identifier)));
            current.remove();
            this.bindPromptOptionControls(row);
            if (focusSelector) this.focusPromptOption(row, focusSelector);
        }
    }

    /** Selectors for the focused chip: itself first, then its set's 'N more' button. */
    getPromptOptionFocus(container) {
        const focused = container?.ownerDocument?.activeElement;
        if (!focused?.dataset?.setId || !container.contains(focused)) return '';
        const { setId, optionId } = focused.dataset;
        const fallback = `.prompt-manager-option-more[data-set-id="${setId}"]`;
        return optionId ? `.prompt-manager-option-chip[data-option-id="${optionId}"]|${fallback}` : `${fallback}|.prompt-manager-option-set[data-set-id="${setId}"] button`;
    }

    focusPromptOption(row, selectors) {
        for (const selector of selectors.split('|')) {
            const target = row.querySelector(selector);
            if (!target) continue;
            target.focus({ preventScroll: true });
            return;
        }
    }

    /** Keeps an open edit form in step with a chip, so saving the form does not undo it. */
    #syncOptionsDraft(identifier, options) {
        if (!this.editOptionsDraft || this.selectedPromptId !== identifier) return;
        const states = new Map(options.sets.flatMap(set => set.options.map(option => [option.id, option.on])));
        for (const set of this.editOptionsDraft.sets) {
            for (const option of set.options) option.on = states.get(option.id) ?? option.on;
        }
        this.optionsEditor?.refresh();
        this.previewUpdateDebounced?.();
    }

    #promptFormElement(name) {
        return document.getElementById(`${this.configuration.prefix}prompt_manager_${name}`);
    }

    /**
     * Shows a reset prompt in the edit form. Nothing is stored until Save.
     * @param {Prompt} resetPrompt - The prompt to show.
     * @param {boolean} [wholeRow] - Also restore the role and triggers, for an original preset row.
     */
    #fillResetForm(resetPrompt, wholeRow = false) {
        const isPulledPrompt = Object.keys(this.promptSources).includes(resetPrompt.identifier);
        const nameField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_name'));
        const roleField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_role'));
        const promptField = /** @type {HTMLTextAreaElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_prompt'));
        const injectionPositionField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_position'));
        const injectionDepthField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_depth'));
        const injectionOrderField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_order'));
        const injectionTriggerField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_trigger'));
        const depthBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_depth_block'));
        const orderBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_order_block'));
        const forbidOverridesField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_forbid_overrides'));
        const forbidOverridesBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_forbid_overrides_block'));
        const entrySourceBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_source_block'));
        const entrySource = /** @type {HTMLSpanElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_source'));
        const resetTriggers = wholeRow && Array.isArray(resetPrompt.injection_trigger)
            ? resetPrompt.injection_trigger
            : [];

        nameField.value = resetPrompt.name ?? '';
        roleField.value = wholeRow ? (resetPrompt.role || 'system') : 'system';
        promptField.value = promptOptionsTemplate(resetPrompt.content ?? '', resetPrompt[PROMPT_OPTIONS_FIELD]);
        this.#loadOptionsDraft(resetPrompt);
        injectionPositionField.value = (resetPrompt.injection_position ?? 0).toString();
        injectionDepthField.value = (resetPrompt.injection_depth ?? DEFAULT_DEPTH).toString();
        injectionOrderField.value = (resetPrompt.injection_order ?? DEFAULT_ORDER).toString();
        Array.from(injectionTriggerField.options).forEach(option => {
            option.selected = resetTriggers.includes(option.value);
        });
        injectionTriggerField.dispatchEvent(new Event('change', { bubbles: true }));
        this.setEditFormBlockVisibility(depthBlock, resetPrompt.injection_position === INJECTION_POSITION.ABSOLUTE);
        this.setEditFormBlockVisibility(orderBlock, resetPrompt.injection_position === INJECTION_POSITION.ABSOLUTE);
        forbidOverridesField.checked = resetPrompt.forbid_overrides ?? false;
        this.setEditFormBlockVisibility(forbidOverridesBlock, this.overridablePrompts.includes(resetPrompt.identifier));
        promptField.disabled = resetPrompt.marker ?? false;
        entrySourceBlock.style.display = isPulledPrompt ? '' : 'none';

        if (isPulledPrompt) {
            const sourceName = this.promptSources[resetPrompt.identifier];
            entrySource.textContent = sourceName;
        }
        promptField.dispatchEvent(new Event('change', { bubbles: true }));
        this.previewUpdateDebounced?.();
    }

    /** Fills the Options section of the edit form. */
    #loadOptionsDraft(prompt) {
        const host = this.#promptFormElement('options_block');
        this.optionsEditor = null;
        this.editOptionsDraft = prompt.marker ? null : normalisePromptOptions(prompt[PROMPT_OPTIONS_FIELD]) ?? { version: 1, sets: [] };
        host?.replaceChildren();
        this.setEditFormBlockVisibility(host, !prompt.marker);
        this.#syncOptionsJump();
        this.#showOptionsError('');
        if (!host || !this.editOptionsDraft) return;
        const draft = this.editOptionsDraft;
        let hadSets = draft.sets.length > 0;
        this.optionsEditorModule ??= import('./prompt-options-editor.js');
        this.optionsEditorReady = this.optionsEditorModule.then(({ mountPromptOptionsEditor }) => {
            // Another prompt may have been opened while the editor loaded.
            if (this.editOptionsDraft !== draft) return null;
            this.optionsEditor = mountPromptOptionsEditor(host, draft, {
                t,
                onChange: () => {
                    this.#syncOptionsJump();
                    this.#showOptionsError('');
                    this.previewUpdateDebounced?.();
                    const hasSets = draft.sets.length > 0;
                    if (hasSets === hadSets) return;
                    hadSets = hasSets;
                    // {{options}} is only a known macro while there are options, so check the text again.
                    this.#promptFormElement('popup_entry_form_prompt')?.dispatchEvent(new Event('change', { bubbles: true }));
                },
            });
            return this.optionsEditor;
        }).catch(error => {
            this.optionsEditorModule = null;
            console.error('The prompt options editor could not be loaded', error);
            return null;
        });
    }

    #syncOptionsJump() {
        const button = this.#promptFormElement('popup_entry_form_options_jump');
        if (!button) return;
        button.style.display = this.editOptionsDraft ? '' : 'none';
        const { total } = countPromptOptions(this.editOptionsDraft);
        button.querySelector('.prompt-options-count').textContent = total ? String(total) : '';
    }

    #showOptionsError(text) {
        const error = this.#promptFormElement('popup_entry_form_options_error');
        if (!error) return;
        error.textContent = text;
        error.hidden = !text;
    }

    #optionsErrorText({ code, name }) {
        switch (code) {
            case 'unknown-set': return t`No set is called ${name}. Check the name inside {{options::...}}.`;
            case 'duplicate-all': return t`Use {{options}} only once in a prompt.`;
            case 'duplicate-set': return t`Place each set only once.`;
            default: return t`Put only one options placeholder inside another macro.`;
        }
    }

    syncPinnedPromptControls() {
        const pins = new Set(normalizePinnedPromptIds(this.serviceSettings?.extensions?.[PINNED_PROMPTS_FIELD]));
        for (const button of this.listElement?.querySelectorAll('.prompt-manager-pin-action') ?? []) {
            const identifier = button.closest('[data-pm-identifier]')?.dataset.pmIdentifier;
            const prompt = this.getPromptById(identifier);
            const pinned = pins.has(identifier);
            button.setAttribute('aria-pressed', String(pinned));
            // Preset selection finishes before the debounced render replaces old row actions.
            button.disabled = Boolean(this.pendingPinWrite || !button.promptScope || !this.isPromptScopeCurrent(button.promptScope));
            button.setAttribute('aria-busy', String(Boolean(this.pendingPinWrite)));
            const label = pinned ? t`Unpin ${prompt?.name ?? identifier} from chat` : t`Pin ${prompt?.name ?? identifier} to chat`;
            button.title = label;
            button.setAttribute('aria-label', label);
            button.querySelector('.prompt-manager-pin-label').textContent = pinned ? t`Pinned` : t`Pin`;
        }
    }

    /** One metadata write at a time, scoped before loading the preset dependency. */
    async setPromptPinned(identifier, pinned) {
        if (this.isPresetChanging || this.pendingPinWrite || typeof identifier !== 'string' || !identifier.trim() || typeof pinned !== 'boolean' || !this.activeCharacter) return false;
        const name = this.serviceSettings.preset_settings_openai;
        const character = this.activeCharacter;
        const prompt = this.getPromptById(identifier);
        const entry = this.getPromptOrderEntry(character, identifier);
        if (!name || !prompt || !entry || identifier === RUNTIME_AGENTS_IDENTIFIER || !this.isPromptToggleAllowed(prompt)) return false;
        const previous = structuredClone(this.serviceSettings.extensions?.[PINNED_PROMPTS_FIELD]);
        const next = setPinnedPromptId(previous, identifier, pinned);
        if (JSON.stringify(previous) === JSON.stringify(next)) return false;
        const operation = { name };
        const focusedPin = this.listElement?.ownerDocument?.activeElement;
        const restorePinFocus = this.listElement?.contains(focusedPin) && focusedPin.matches('.prompt-manager-pin-action') &&
            focusedPin.closest('[data-pm-identifier]')?.dataset.pmIdentifier === identifier;
        this.pendingPinWrite = operation;
        this.syncPinnedPromptControls();
        let presetManager;
        let savedPreset;
        let savedPrevious;
        let started = false;
        const matches = (value, other) => JSON.stringify(value) === JSON.stringify(other);
        const restoreField = (target, value) => {
            if (value === undefined) delete target.extensions?.[PINNED_PROMPTS_FIELD];
            else (target.extensions ??= {})[PINNED_PROMPTS_FIELD] = structuredClone(value);
        };
        try {
            ({ getPresetManager: presetManager } = await import('./preset-manager.js'));
            presetManager = presetManager('openai');
            if (!this.isPromptScopeCurrent({ name, character, prompt, entry })) return false;
            savedPreset = presetManager?.getCompletionPresetByName(name);
            if (!savedPreset || presetManager.getSelectedPresetName() !== name) return false;
            savedPrevious = structuredClone(savedPreset.extensions?.[PINNED_PROMPTS_FIELD]);
            started = true;
            const saving = presetManager.writePresetExtensionField({ name, path: PINNED_PROMPTS_FIELD, value: next, requireSettingsSave: true, quiet: true,
                isCurrent: preset => preset === savedPreset });
            this.syncPinnedPromptControls();
            this.notifyUpdated('pin-pending');
            await saving;
            const currentSaved = presetManager.getCompletionPresetByName(name);
            if (!currentSaved || (currentSaved !== savedPreset && !matches(currentSaved.extensions?.[PINNED_PROMPTS_FIELD], next))) throw new Error('The preset was removed or replaced while saving pins.');
            // A -> B -> A may have cloned the pre-write saved metadata while settings were saving.
            if (this.serviceSettings.preset_settings_openai === name && this.pendingPinWrite === operation &&
                (matches(this.serviceSettings.extensions?.[PINNED_PROMPTS_FIELD], previous) || matches(this.serviceSettings.extensions?.[PINNED_PROMPTS_FIELD], savedPrevious))) {
                restoreField(this.serviceSettings, next);
                this.saveServiceSettings();
            }
            this.notifyUpdated('pin-saved');
            return true;
        } catch (error) {
            // A deliberate full save may already have saved these pins while the
            // settings request was pending. Do not overwrite that newer preset.
            const currentSaved = presetManager?.getCompletionPresetByName?.(name);
            if (error.name === 'AbortError' && currentSaved && currentSaved !== savedPreset && matches(currentSaved.extensions?.[PINNED_PROMPTS_FIELD], next)) {
                this.notifyUpdated('pin-saved');
                return true;
            }
            if (started) {
                if (matches(savedPreset?.extensions?.[PINNED_PROMPTS_FIELD], next)) restoreField(savedPreset, savedPrevious);
                if (this.serviceSettings.preset_settings_openai === name && matches(this.serviceSettings.extensions?.[PINNED_PROMPTS_FIELD], next) &&
                    !(currentSaved && currentSaved !== savedPreset && matches(currentSaved.extensions?.[PINNED_PROMPTS_FIELD], next))) {
                    restoreField(this.serviceSettings, previous);
                    this.saveServiceSettings();
                }
                this.notifyUpdated('pin-failed');
            }
            toastr.error(t`Could not save pinned prompts. Check the connection and try again.`);
            console.error('Pinned prompts could not be saved', error);
            return false;
        } finally {
            if (this.pendingPinWrite === operation) this.pendingPinWrite = null;
            this.syncPinnedPromptControls();
            // Disabling a focused native button blurs it in Chromium. Restore only the
            // originating action, only in the same scope, and never over another focus.
            if (restorePinFocus && this.isPromptScopeCurrent({ name, character, prompt, entry }) &&
                this.listElement?.ownerDocument.activeElement === this.listElement.ownerDocument.body) {
                const row = [...this.listElement.querySelectorAll('[data-pm-identifier]')].find(row => row.dataset.pmIdentifier === identifier);
                row?.querySelector('.prompt-manager-pin-action')?.focus({ preventScroll: true });
            }
            this.notifyUpdated('pin-settled');
        }
    }

    /**
     * Initializes the PromptManager with provided configuration and service settings.
     *
     * Sets up various handlers for user interactions, event listeners and initial rendering of prompts.
     * It is also responsible for preparing prompt edit form buttons, managing popup form close and clear actions.
     *
     * @param {Object} moduleConfiguration - Configuration object for the PromptManager.
     * @param {Object} serviceSettings - Service settings object for the PromptManager.
     */
    init(moduleConfiguration, serviceSettings) {
        this.configuration = Object.assign(this.configuration, moduleConfiguration);
        this.tokenHandler = this.tokenHandler || new TokenHandler(() => { throw new Error('Token handler not set'); });
        this.serviceSettings = serviceSettings;
        this.containerElement = document.getElementById(this.configuration.containerIdentifier);
        this.capturePopupOrigin();

        if (typeof this.desktopSplitMediaQuery.addEventListener === 'function') {
            this.desktopSplitMediaQuery.addEventListener('change', this.handleDesktopSplitChange);
        } else {
            this.desktopSplitMediaQuery.addListener(this.handleDesktopSplitChange);
        }

        if ('global' === this.configuration.promptOrder.strategy) this.activeCharacter = { id: this.configuration.promptOrder.dummyId };

        this.sanitizeServiceSettings();
        import('./macro-field-warnings.js')
            .then(module => module.registerMacroFieldDialect('prompt-options', () => this.editOptionsDraft?.sets.length ? ['options'] : []))
            .catch(error => console.error('Macro field warnings could not be loaded', error));

        // Enable and disable prompts
        this.handleToggle = (event) => {
            event.preventDefault();
            event.stopPropagation();

            const promptID = event.target.closest('.' + this.configuration.prefix + 'prompt_manager_prompt')?.dataset.pmIdentifier;
            const entry = this.getPromptOrderEntry(this.activeCharacter, promptID);
            if (entry) this.setPromptEnabled(promptID, !entry.enabled);
        };

        const editPromptById = (promptID) => {
            if (!promptID) return false;
            this.clearEditForm();
            this.clearInspectForm();

            const prompt = this.getPromptById(promptID);
            if (!prompt || !this.isPromptEditAllowed(prompt)) return false;

            this.selectedPromptId = promptID;
            this.activePopupArea = 'edit';

            this.loadPromptIntoEditForm(prompt);

            this.showPopup('edit');
            return true;
        };

        // Open edit form and load selected prompt
        this.handleEdit = (event) => {
            event.preventDefault();
            event.stopPropagation();

            const promptID = event.target.closest('.' + this.configuration.prefix + 'prompt_manager_prompt')?.dataset.pmIdentifier;
            editPromptById(promptID);
        };

        this.handlePromptRowClick = (event) => {
            if (!(event.target instanceof Element) || event.defaultPrevented) return;

            const ignoredClickTarget = event.target.closest([
                '.drag-handle',
                '.prompt-manager-detach-action',
                '.prompt-manager-edit-action',
                '.prompt-manager-inspect-action',
                '.prompt-manager-toggle-action',
                '.prompt-manager-send-to-agents-action',
                'input',
                'select',
                'textarea',
                'button',
                '[contenteditable="true"]',
            ].join(','));

            if (ignoredClickTarget) return;

            const promptID = event.currentTarget?.dataset?.pmIdentifier;
            if (editPromptById(promptID)) {
                event.preventDefault();
                event.stopPropagation();
            }
        };

        // Neconyan: the prompt editor now exposes a preview tab that needs its own
        // click handler and state sync separate from upstream edit/inspect flows.
        this.handlePromptEditorTabClick = (event) => {
            const tabName = event.currentTarget?.dataset?.tab;
            if (!['edit', 'preview'].includes(tabName)) return;

            event.preventDefault();
            this.showPopup(tabName);
        };

        // Open edit form and load selected prompt
        this.handleInspect = (event) => {
            this.clearEditForm();
            this.clearInspectForm();

            const promptID = event.target.closest('.' + this.configuration.prefix + 'prompt_manager_prompt').dataset.pmIdentifier;
            const messages = promptID === RUNTIME_AGENTS_IDENTIFIER
                ? this.runtimeAgentMessages
                : this.messages?.getItemByIdentifier(promptID);
            if (messages) {
                this.selectedPromptId = promptID;
                this.activePopupArea = 'inspect';

                this.loadMessagesIntoInspectForm(messages);
                this.setPopupTitle(t`Inspect`);

                this.showPopup('inspect');
            }
        };

        // Inspect actions are anchors without href, so they need explicit key activation.
        this.handleInspectKeydown = (event) => {
            if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;

            event.preventDefault();
            event.stopPropagation();
            this.handleInspect(event);
        };

        // Detach selected prompt from list form and close edit form
        this.handleDetach = (event) => {
            if (null === this.activeCharacter) return;
            const promptID = event.target.closest('.' + this.configuration.prefix + 'prompt_manager_prompt').dataset.pmIdentifier;
            const prompt = this.getPromptById(promptID);

            this.detachPrompt(prompt, this.activeCharacter);
            this.hidePopup();
            this.clearEditForm();
            this.clearInspectForm();
            if (this.selectedPromptId === promptID) {
                this.selectedPromptId = null;
                this.activePopupArea = '';
            }
            this.render();
            this.saveServiceSettings();
        };

        // Send prompt to In-Chat Agents
        this.handleSendToAgents = (event) => {
            event.preventDefault();
            event.stopPropagation();
            const promptID = event.target.closest('.' + this.configuration.prefix + 'prompt_manager_prompt').dataset.pmIdentifier;
            const prompt = this.getPromptById(promptID);
            if (!prompt || prompt.marker) return;
            const sent = hasPromptOptions(prompt) ? { ...prompt, content: stripPromptOptionMarkers(prompt.content) } : prompt;
            window.dispatchEvent(new CustomEvent('PromptManagerSendToAgents', { detail: { prompt: sent } }));
        };

        // Save prompt edit form to settings and close form.
        this.handleSavePrompt = () => {
            const promptId = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_save')?.dataset.pmPrompt;
            if (!promptId) return;
            const prompt = this.getPromptById(promptId);
            const isDesktopSplit = this.isDesktopSplitLayout();

            const promptField = this.#promptFormElement('popup_entry_form_prompt');
            const [optionsError] = compilePromptOptions(promptField?.value, this.editOptionsDraft).errors;
            if (optionsError) {
                this.#showOptionsError(this.#optionsErrorText(optionsError));
                promptField.focus();
                return;
            }

            if (null === prompt) {
                // Neconyan: a new prompt goes straight into the list, switched on,
                // where the editor said, instead of waiting in the footer picker.
                const newPrompt = {};
                this.updatePromptWithPromptEditForm(newPrompt);
                if (!newPrompt.name?.trim()) newPrompt.name = t`Untitled prompt`;
                this.addPrompt(newPrompt, promptId);
                if (this.pendingNewPromptId === promptId) {
                    this.pendingNewPromptId = null;
                }
                const placement = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_placement'));
                this.appendPrompt(this.getPromptById(promptId), this.activeCharacter, placement?.value ?? null);
                this.pendingRevealPromptId = promptId;
                this.loadPromptIntoEditForm(this.getPromptById(promptId));
            } else {
                this.#queuePromptManagerScrollRestore();
                const contentBefore = prompt.content;
                const hadOptions = hasPromptOptions(prompt);
                this.updatePromptWithPromptEditForm(prompt);
                if ((hadOptions || hasPromptOptions(prompt)) && this.getPromptOrderEntry(this.activeCharacter, promptId)?.enabled) {
                    clearStalePromptVariables(contentBefore, prompt.content);
                }
            }

            if ('main' === promptId) this.updateQuickEdit('main', prompt);
            if ('nsfw' === promptId) this.updateQuickEdit('nsfw', prompt);
            if ('jailbreak' === promptId) this.updateQuickEdit('jailbreak', prompt);

            this.log('Saved prompt: ' + promptId);

            this.selectedPromptId = promptId;
            this.activePopupArea = 'edit';

            if (!isDesktopSplit) {
                this.hidePopup();
                this.clearEditForm();
                this.selectedPromptId = null;
                this.activePopupArea = '';
            }

            this.render(false);
            this.saveServiceSettings();
        };

        // Reset prompt should it be a system prompt
        this.handleResetPrompt = () => {
            const promptId = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_reset')?.dataset.pmPrompt;
            const prompt = this.getPromptById(promptId);
            if (!prompt) return;
            const bundledRow = this.configuration.getDefaultPrompt?.(promptId);

            if (bundledRow) {
                const form = this.editFormVersion;
                bundledRow.then(row => {
                    // The editor may have been closed or moved to another prompt while the original loaded.
                    if (row && form === this.editFormVersion) this.#fillResetForm({ ...row, identifier: promptId }, true);
                }).catch(error => console.error('The original prompt could not be loaded', error));
                return;
            }

            // Fill the form from a copy, so Cancel leaves the prompt as it was.
            const resetPrompt = structuredClone(prompt);
            switch (promptId) {
                case 'main':
                    resetPrompt.name = PROMPT_RESET_NAMES[promptId];
                    resetPrompt.content = this.configuration.defaultPrompts.main;
                    resetPrompt.forbid_overrides = false;
                    break;
                case 'nsfw':
                    resetPrompt.name = PROMPT_RESET_NAMES[promptId];
                    resetPrompt.content = this.configuration.defaultPrompts.nsfw;
                    break;
                case 'jailbreak':
                    resetPrompt.name = PROMPT_RESET_NAMES[promptId];
                    resetPrompt.content = this.configuration.defaultPrompts.jailbreak;
                    resetPrompt.forbid_overrides = false;
                    break;
                case 'enhanceDefinitions':
                    resetPrompt.name = PROMPT_RESET_NAMES[promptId];
                    resetPrompt.content = this.configuration.defaultPrompts.enhanceDefinitions;
                    break;
            }
            // Resetting restores the text and keeps the options the user made.
            reconcilePromptOptions(resetPrompt);
            this.#fillResetForm(resetPrompt);
        };

        // Put a removed prompt back in the list, after the selected prompt or at the end
        this.handleAppendPrompt = () => {
            const appendPromptFooter = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_footer_append_prompt'));
            const promptID = appendPromptFooter?.value;
            const prompt = this.getPromptById(promptID);

            if (prompt) {
                this.appendPrompt(prompt, this.activeCharacter, this.selectedPromptId);
                this.pendingRevealPromptId = promptID;
                this.render();
                this.saveServiceSettings();
            }
        };

        const deletePromptAfterConfirm = async (promptID) => {
            const prompt = this.getPromptById(promptID);
            if (!prompt || true !== this.isPromptDeletionAllowed(prompt)) return;

            const userChoice = await Popup.show.confirm(t`Are you sure you want to delete this prompt?`, null);
            if (!userChoice || !this.getPromptById(promptID)) return;

            const promptIndex = this.getPromptIndexById(promptID);
            this.serviceSettings.prompts.splice(Number(promptIndex), 1);
            this.detachPrompt(prompt, this.activeCharacter);

            this.log('Deleted prompt: ' + prompt.identifier);

            this.hidePopup();
            this.clearEditForm();
            this.clearInspectForm();
            if (this.selectedPromptId === promptID) {
                this.selectedPromptId = null;
                this.activePopupArea = '';
            }
            this.render();
            this.saveServiceSettings();
        };

        // Delete the prompt picked in the removed prompts footer
        this.handleDeletePrompt = async () => {
            const appendPromptFooter = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_footer_append_prompt'));
            await deletePromptAfterConfirm(appendPromptFooter?.value);
        };

        // Delete the prompt open in the editor
        this.handleEditorDeletePrompt = async () => {
            const deleteButton = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_delete');
            await deletePromptAfterConfirm(deleteButton?.dataset.pmPrompt);
        };

        // Open an empty editor; saving it adds the prompt to the list.
        this.handleNewPrompt = () => {
            const prompt = {
                identifier: this.getUuidv4(),
                name: '',
                role: 'system',
                content: '',
            };
            const placeAfter = this.selectedPromptId;
            this.clearEditForm();
            this.clearInspectForm();
            this.selectedPromptId = prompt.identifier;
            this.pendingNewPromptId = prompt.identifier;
            this.activePopupArea = 'edit';

            this.loadPromptIntoEditForm(prompt, { placeAfter });
            this.showPopup('edit');
            requestAnimationFrame(() => {
                // The name is the first thing to fill in for a blank prompt.
                document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_name')?.focus({ preventScroll: true });
            });
        };

        // Export all user prompts
        this.handleFullExport = () => {
            const prompts = this.serviceSettings.prompts.reduce((userPrompts, prompt) => {
                if (false === prompt.system_prompt && false === prompt.marker) userPrompts.push(prompt);
                return userPrompts;
            }, []);

            let promptOrder = [];
            if ('global' === this.configuration.promptOrder.strategy) {
                promptOrder = this.getPromptOrderForCharacter({ id: this.configuration.promptOrder.dummyId });
            } else if ('character' === this.configuration.promptOrder.strategy) {
                promptOrder = [];
            } else {
                throw new Error('Prompt order strategy not supported.');
            }

            const exportPrompts = {
                prompts: prompts,
                prompt_order: promptOrder,
            };

            this.export(exportPrompts, 'full', 'st-prompts');
        };

        // Export user prompts and order for this character
        this.handleCharacterExport = () => {
            const characterPrompts = this.getPromptsForCharacter(this.activeCharacter).reduce((userPrompts, prompt) => {
                if (false === prompt.system_prompt && !prompt.marker) userPrompts.push(prompt);
                return userPrompts;
            }, []);

            const characterList = this.getPromptOrderForCharacter(this.activeCharacter);

            const exportPrompts = {
                prompts: characterPrompts,
                prompt_order: characterList,
            };

            const name = this.activeCharacter.name + '-prompts';
            this.export(exportPrompts, 'character', name);
        };

        // Import prompts for the selected character
        this.handleImport = () => {
            Popup.show.confirm(t`Existing prompts with the same ID will be overridden. Do you want to proceed?`, null)
                .then(userChoice => {
                    if (!userChoice) return;

                    const fileOpener = document.createElement('input');
                    fileOpener.type = 'file';
                    fileOpener.accept = '.json';

                    fileOpener.addEventListener('change', (event) => {
                        if (!(event.target instanceof HTMLInputElement)) return;
                        const file = event.target.files[0];
                        if (!file) return;

                        const reader = new FileReader();

                        reader.onload = (event) => {
                            const fileContent = event.target.result;

                            try {
                                const data = JSON.parse(fileContent.toString());
                                this.import(data);
                            } catch (err) {
                                toastr.error(t`An error occurred while importing prompts. More info available in console.`);
                                console.log('An error occurred while importing prompts');
                                console.log(err.toString());
                            }
                        };

                        reader.readAsText(file);
                    });

                    fileOpener.click();
                });
        };

        // Restore default state of a characters prompt order
        this.handleCharacterReset = () => {
            Popup.show.confirm(t`This will reset the prompt order for this character. You will not lose any prompts.`, null)
                .then(userChoice => {
                    if (!userChoice) return;

                    // Neconyan: reset to the selected preset's saved order before falling back to the upstream default.
                    const presetPromptOrder = getCurrentOpenAIPresetPromptOrder(this.activeCharacter?.id);
                    const resetPromptOrder = presetPromptOrder.length ? presetPromptOrder : promptManagerDefaultPromptOrder;

                    this.removePromptOrderForCharacter(this.activeCharacter);
                    this.addPromptOrderForCharacter(this.activeCharacter, resetPromptOrder);

                    this.render();
                    this.saveServiceSettings();
                });
        };

        // Fill quick edit fields for the first time
        if ('global' === this.configuration.promptOrder.strategy) {
            const handleQuickEditSave = (event) => {
                const promptId = event.target.dataset.pmPrompt;
                const prompt = this.getPromptById(promptId);

                const { content, options } = compilePromptOptions(event.target.value, prompt[PROMPT_OPTIONS_FIELD]);
                prompt.content = content;
                if (options) prompt[PROMPT_OPTIONS_FIELD] = options;

                // Update edit form if present
                // @see https://developer.mozilla.org/en-US/docs/Web/API/HTMLElement/offsetParent
                const popupEditFormPrompt = /** @type {HTMLTextAreaElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_prompt'));
                if (popupEditFormPrompt.offsetParent && this.selectedPromptId === promptId) {
                    popupEditFormPrompt.value = event.target.value;
                }

                this.log('Saved prompt: ' + promptId);
                this.saveServiceSettings().then(() => this.render());
            };

            // Neconyan: the expand button's editor writes back with a jQuery 'input' trigger and never blurs the field.
            const saveExpandedQuickEdit = debounce((textarea) => handleQuickEditSave({ target: textarea }), debounce_timeout.relaxed);
            const bindQuickEditSave = (elementId) => {
                const textarea = document.getElementById(elementId);
                textarea.addEventListener('blur', handleQuickEditSave);
                $(textarea).on('input', (event) => {
                    if (event.isTrigger) {
                        saveExpandedQuickEdit(textarea);
                    }
                });
            };

            const mainPrompt = this.getPromptById('main');
            bindQuickEditSave(this.updateQuickEdit('main', mainPrompt));

            const nsfwPrompt = this.getPromptById('nsfw');
            bindQuickEditSave(this.updateQuickEdit('nsfw', nsfwPrompt));

            const jailbreakPrompt = this.getPromptById('jailbreak');
            bindQuickEditSave(this.updateQuickEdit('jailbreak', jailbreakPrompt));
        }

        // Re-render when chat history changes.
        eventSource.on(event_types.MESSAGE_DELETED, () => this.renderDebounced());
        eventSource.on(event_types.MESSAGE_EDITED, () => this.renderDebounced());
        eventSource.on(event_types.MESSAGE_RECEIVED, () => this.renderDebounced());

        // Re-render when chatcompletion settings change
        eventSource.on(event_types.CHATCOMPLETION_SOURCE_CHANGED, () => this.renderDebounced());

        eventSource.on(event_types.CHATCOMPLETION_MODEL_CHANGED, () => this.renderDebounced());

        // Re-render when the character changes.
        eventSource.on(event_types.CHAT_LOADED, (event) => {
            // Neconyan: a chat that only caught up with its saved copy keeps its character, so there is
            // nothing to select or save.
            if (event?.detail?.sameChat === true) {
                this.renderDebounced();
                return;
            }
            this.handleCharacterSelected(event);
            this.saveServiceSettings().then(() => this.renderDebounced());
        });

        // Re-render when the character gets edited.
        eventSource.on(event_types.CHARACTER_EDITED, (event) => {
            this.handleCharacterUpdated(event);
            this.saveServiceSettings().then(() => this.renderDebounced());
        });

        // Re-render when the group changes.
        eventSource.on('groupSelected', (event) => {
            this.handleGroupSelected(event);
            this.saveServiceSettings().then(() => this.renderDebounced());
        });

        // Sanitize settings after character has been deleted.
        eventSource.on(event_types.CHARACTER_DELETED, (event) => {
            this.handleCharacterDeleted(event);
            this.saveServiceSettings().then(() => this.renderDebounced());
        });

        // Trigger re-render when token settings are changed
        document.getElementById('openai_max_context').addEventListener('change', (event) => {
            if (!(event.target instanceof HTMLInputElement)) return;
            this.serviceSettings.openai_max_context = event.target.value;
            if (this.activeCharacter) this.renderDebounced();
        });

        document.getElementById('openai_max_tokens').addEventListener('change', (event) => {
            if (this.activeCharacter) this.renderDebounced();
        });

        // Prepare prompt edit form buttons
        document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_save').addEventListener('click', this.handleSavePrompt);
        document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_reset').addEventListener('click', this.handleResetPrompt);
        document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_delete')?.addEventListener('click', this.handleEditorDeletePrompt);

        const closeAndClearPopup = () => {
            this.hidePopup();
            this.clearEditForm();
            this.clearInspectForm();
            this.selectedPromptId = null;
            this.activePopupArea = '';
            this.syncEditorPaneState();
            this.syncListSelection();
        };

        // Clear forms on closing the popup
        document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_close').addEventListener('click', closeAndClearPopup);
        document.getElementById(this.configuration.prefix + 'prompt_manager_popup_close_button').addEventListener('click', closeAndClearPopup);
        // Neconyan: the edit and preview views share the close button in the popup head.
        document.querySelectorAll('.' + this.configuration.prefix + 'prompt_manager_tab_button').forEach(button => {
            button.addEventListener('click', this.handlePromptEditorTabClick);
        });
        this.setupPreviewListeners();
        this.#promptFormElement('popup_entry_form_options_jump')?.addEventListener('click', async () => {
            const editor = await this.optionsEditorReady;
            if (!editor || editor !== this.optionsEditor) return;
            if (!this.editOptionsDraft.sets.length) editor.addSet();
            this.#promptFormElement('options_block')?.scrollIntoView({ block: 'start' });
        });
        this.#promptFormElement('popup_entry_form_prompt')?.addEventListener('input', () => this.#showOptionsError(''));
        closeAndClearPopup();

        // Re-render prompt manager on openai preset change
        eventSource.on(event_types.OAI_PRESET_CHANGED_BEFORE, () => {
            this.isPresetChanging = true;
            this.#lockReplacedRows();
            this.syncPinnedPromptControls();
            this.notifyUpdated('preset-before');
        });
        eventSource.on(event_types.OAI_PRESET_CHANGED_AFTER, () => {
            this.isPresetChanging = false;
            this.syncPinnedPromptControls();
            this.sanitizeServiceSettings();
            const mainPrompt = this.getPromptById('main');
            this.updateQuickEdit('main', mainPrompt);

            const nsfwPrompt = this.getPromptById('nsfw');
            this.updateQuickEdit('nsfw', nsfwPrompt);

            const jailbreakPrompt = this.getPromptById('jailbreak');
            this.updateQuickEdit('jailbreak', jailbreakPrompt);

            this.hidePopup();
            this.clearEditForm();
            this.clearInspectForm();
            this.selectedPromptId = null;
            this.activePopupArea = '';
            this.#drawReplacedRows();
            this.renderDebounced();
        });

        // Re-render prompt manager on world settings update
        eventSource.on(event_types.WORLDINFO_SETTINGS_UPDATED, () => this.renderDebounced());

        this.log('Initialized');
    }

    /**
     * Get the scroll position of the prompt manager
     * @returns {number} - Scroll position of the prompt manager
     */
    #getScrollPosition() {
        if (this.pendingPromptManagerScrollPosition !== null) {
            const scrollPosition = this.pendingPromptManagerScrollPosition;
            this.pendingPromptManagerScrollPosition = null;
            return scrollPosition;
        }

        return this.#readScrollPosition();
    }

    #readScrollPosition() {
        return this.#getScrollContainer()?.scrollTop;
    }

    #getScrollContainer() {
        const promptManager = document.getElementById(this.configuration.prefix + 'prompt_manager');
        const listElement = this.listElement ?? promptManager?.querySelector(`#${this.configuration.prefix}prompt_manager_list`);

        // Neconyan: desktop split scrolls the constrained prompt list itself; mobile
        // still scrolls through the shell/upstream panel container.
        if (this.isDesktopSplitLayout() && listElement instanceof HTMLElement) {
            return listElement;
        }

        return promptManager?.closest('.sb-shell-panel-scroller, .scrollableInner') ?? null;
    }

    #queuePromptManagerScrollRestore() {
        const restoreState = resolvePromptManagerScrollRestore({ scrollPosition: this.#readScrollPosition() });
        this.pendingPromptManagerScrollPosition = restoreState.shouldRestore ? restoreState.scrollPosition : null;
    }

    /**
     * Set the scroll position of the prompt manager
     * @param {number} scrollPosition - The scroll position to set
     */
    #setScrollPosition(scrollPosition) {
        const restoreState = resolvePromptManagerScrollRestore({ scrollPosition });
        if (!restoreState.shouldRestore) return;
        const container = this.#getScrollContainer();
        if (!container) return;
        container.scrollTo(0, restoreState.scrollPosition);
        // Defer a second restore to handle the reflow that occurs when renderPromptManager
        // clears innerHTML; the browser may reset scrollTop before content is re-added.
        if (restoreState.shouldRestoreAfterAnimationFrame) {
            requestAnimationFrame(() => container.scrollTo(0, restoreState.scrollPosition));
        }
    }

    /**
     * Scrolls a prompt that was just added or put back into view, after the
     * usual scroll restore has run.
     */
    #revealPendingPrompt() {
        if (this.pendingRevealEditor) {
            this.pendingRevealEditor = false;
            const pane = this.containerElement?.querySelector(`.${this.configuration.prefix}prompt_manager_editor_pane`);
            requestAnimationFrame(() => pane?.scrollIntoView({ block: 'nearest' }));
        }
        const identifier = this.pendingRevealPromptId;
        if (!identifier) return;
        this.pendingRevealPromptId = null;
        const row = this.listElement?.querySelector(`li[data-pm-identifier="${CSS.escape(identifier)}"]`);
        const container = this.#getScrollContainer();
        if (!(row instanceof HTMLElement) || !container) return;
        requestAnimationFrame(() => {
            const rowRect = row.getBoundingClientRect();
            const containerRect = container.getBoundingClientRect();
            if (rowRect.top < containerRect.top) {
                container.scrollTop += rowRect.top - containerRect.top - 12;
            } else if (rowRect.bottom > containerRect.bottom) {
                container.scrollTop += rowRect.bottom - containerRect.bottom + 12;
            }
        });
    }

    #isRenderCurrent(renderRequestId) {
        return renderRequestId === this.renderRequestId;
    }

    #deferredRender = null;
    #renderVisibilityObserver = null;
    #renderVisibilityTarget = null;

    /**
     * A render builds the whole prompt as a dry run (history, lorebook scan, token counts)
     * after every reply and chat open. While the panel is out of sight that work only
     * slows phones down, so it waits until the panel is shown again.
     * @param {boolean} afterTryGenerate
     * @returns {boolean} True when the render was put off.
     */
    #deferRenderWhileHidden(afterTryGenerate) {
        const container = this.containerElement;
        if (!container?.isConnected || typeof container.checkVisibility !== 'function' || typeof IntersectionObserver !== 'function') {
            return false;
        }
        if (container.checkVisibility()) {
            this.#deferredRender = null;
            return false;
        }
        this.#deferredRender = { afterTryGenerate: Boolean(this.#deferredRender?.afterTryGenerate || afterTryGenerate) };
        if (this.#renderVisibilityTarget !== container) {
            this.#renderVisibilityObserver?.disconnect();
            this.#renderVisibilityTarget = container;
            this.#renderVisibilityObserver = new IntersectionObserver((entries) => {
                if (!this.#deferredRender || !entries.some(entry => entry.isIntersecting)) return;
                const { afterTryGenerate: pendingDryRun } = this.#deferredRender;
                this.#deferredRender = null;
                this.render(pendingDryRun);
            });
            this.#renderVisibilityObserver.observe(container);
        }
        return true;
    }

    #rowsReplaced = false;
    #tokensCounted = true;

    /**
     * The rows on screen belong to prompts that are being replaced. They cannot act on the new
     * prompts, so they stop taking presses until the new rows are drawn.
     */
    #lockReplacedRows() {
        this.#rowsReplaced = true;
        this.#syncRowLock();
    }

    #syncRowLock() {
        if (!this.listElement) return;
        this.listElement.inert = this.#rowsReplaced;
        this.listElement.setAttribute?.('aria-busy', String(this.#rowsReplaced));
    }

    /** Draws the new rows at once. The dry run and its token counts follow in the usual render. */
    #drawReplacedRows() {
        const { shouldRender, shouldWaitForGeneration } = resolvePromptManagerRenderState({
            mainApi: main_api,
            promptOrderStrategy: this.configuration.promptOrder.strategy,
            hasActiveCharacter: this.activeCharacter !== null,
            isSendPressed: is_send_press,
            isGroupGenerating: is_group_generating,
        });
        if (!shouldRender && !shouldWaitForGeneration) return;
        // A hidden list is drawn by the render that runs when it is shown.
        if (this.containerElement?.checkVisibility?.() === false) return;
        this.#drawPromptManager(++this.renderRequestId, { counted: false }).catch(error => console.error('Could not draw the prompt list', error));
    }

    /**
     * @param {number} renderRequestId
     * @param {{ counted?: boolean }} [options] Without counts the rows show no numbers, as the last ones belong to other prompts.
     */
    async #drawPromptManager(renderRequestId, { counted = true } = {}) {
        this.profileStart('render');
        try {
            const scrollPosition = this.#getScrollPosition();
            if (counted) await this.populateSourcePromptTokenCounts();
            if (!this.#isRenderCurrent(renderRequestId)) {
                return;
            }

            this.#tokensCounted = counted;
            const renderedPromptManager = await this.renderPromptManager(renderRequestId);
            if (!renderedPromptManager || !this.#isRenderCurrent(renderRequestId)) {
                return;
            }

            const renderedListItems = await this.renderPromptManagerListItems(renderRequestId);
            if (!renderedListItems || !this.#isRenderCurrent(renderRequestId)) {
                return;
            }

            this.makeDraggable();
            this.#setScrollPosition(scrollPosition);
            this.#revealPendingPrompt();
        } finally {
            this.profileEnd('render');
        }
    }

    /**
     * Main rendering function
     *
     * @param afterTryGenerate - Whether a dry run should be attempted before rendering
     */
    render(afterTryGenerate = true) {
        this.notifyUpdated('render');
        const renderRequestId = ++this.renderRequestId;
        const renderState = resolvePromptManagerRenderState({
            mainApi: main_api,
            promptOrderStrategy: this.configuration.promptOrder.strategy,
            hasActiveCharacter: this.activeCharacter !== null,
            afterTryGenerate,
            isSendPressed: is_send_press,
            isGroupGenerating: is_group_generating,
        });
        if (!renderState.shouldRender && !renderState.shouldWaitForGeneration) return;
        if (this.#deferRenderWhileHidden(afterTryGenerate)) return;
        this.error = null;

        const renderPromptManagerDom = () => this.#drawPromptManager(renderRequestId);

        // First opening during a reply still needs usable controls. Only the dry run
        // waits for generation; display-only counts cannot change chat variables.
        // Rows of replaced prompts are redrawn first too, as they no longer accept presses.
        const initialRender = this.#rowsReplaced && !this.isPresetChanging ? this.#drawPromptManager(renderRequestId, { counted: false })
            : renderState.shouldWaitForGeneration ? renderPromptManagerDom() : Promise.resolve();
        Promise.all([initialRender, waitUntilCondition(() => !is_send_press && !is_group_generating, 1024 * 1024, 100)]).then(async () => {
            if (!this.#isRenderCurrent(renderRequestId)) {
                return;
            }

            const readyRenderState = resolvePromptManagerRenderState({
                mainApi: main_api,
                promptOrderStrategy: this.configuration.promptOrder.strategy,
                hasActiveCharacter: this.activeCharacter !== null,
                afterTryGenerate,
            });
            if (!readyRenderState.shouldRender) {
                return;
            }

            if (readyRenderState.shouldRunDryGenerate) {
                // Executed during dry-run for determining context composition
                this.profileStart('filling context');
                this.tryGenerate().finally(async () => {
                    this.profileEnd('filling context');
                    if (!this.#isRenderCurrent(renderRequestId)) {
                        return;
                    }

                    await renderPromptManagerDom();
                });
            } else {
                // Executed during live communication
                await renderPromptManagerDom();
            }
        }).catch(() => {
            console.log('Timeout while waiting for send press to be false');
        });
    }

    /**
     * Update a prompt with the values from the HTML form.
     * @param {Partial<Prompt>} prompt - The prompt to be updated.
     * @returns {void}
     */
    updatePromptWithPromptEditForm(prompt) {
        const nameField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_name'));
        const roleField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_role'));
        const promptField = /** @type {HTMLTextAreaElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_prompt'));
        const injectionPositionField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_position'));
        const injectionDepthField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_depth'));
        const injectionOrderField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_order'));
        const injectionTriggerField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_trigger'));
        const forbidOverridesField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_forbid_overrides'));

        prompt.name = nameField.value;
        prompt.role = roleField.value;
        const { content, options } = compilePromptOptions(promptField.value, this.editOptionsDraft);
        prompt.content = content;
        if (options) prompt[PROMPT_OPTIONS_FIELD] = options;
        else if (this.editOptionsDraft) delete prompt[PROMPT_OPTIONS_FIELD];
        prompt.injection_position = Number(injectionPositionField.value);
        prompt.injection_depth = Number(injectionDepthField.value);
        prompt.injection_order = Number(injectionOrderField.value);
        prompt.injection_trigger = Array.from(injectionTriggerField.selectedOptions).map(option => option.value);
        prompt.forbid_overrides = forbidOverridesField.checked;
    }

    /**
     * Find a prompt by its identifier and update it with the provided object.
     * @param {string} identifier - The identifier of the prompt.
     * @param {Prompt} updatePrompt - An object with properties to be updated in the prompt.
     * @returns {void}
     */
    updatePromptByIdentifier(identifier, updatePrompt) {
        let prompt = this.serviceSettings.prompts.find((item) => identifier === item.identifier);
        if (prompt) prompt = Object.assign(prompt, updatePrompt);
    }

    /**
     * Iterate over an array of prompts, find each one by its identifier, and update them with the provided data.
     * @param {Prompt[]} prompts - An array of prompt updates.
     * @returns {void}
     */
    updatePrompts(prompts) {
        prompts.forEach((update) => {
            let prompt = this.getPromptById(update.identifier);
            if (prompt) Object.assign(prompt, update);
        });
    }

    getTokenHandler() {
        return this.tokenHandler;
    }

    isPromptDisabledForActiveCharacter(identifier) {
        const promptOrderEntry = this.getPromptOrderEntry(this.activeCharacter, identifier);
        if (promptOrderEntry) return !promptOrderEntry.enabled;
        return false;
    }

    /**
     * Add a prompt to the current character's prompt list.
     * @param {Prompt} prompt - The prompt to be added.
     * @param {object} character - The character whose prompt list will be updated.
     * @param {string|null} [afterIdentifier] - Place it after this prompt. An empty string puts it first; null or an id not in the list puts it last.
     * @returns {void}
     */
    appendPrompt(prompt, character, afterIdentifier = null) {
        if (!prompt) return;
        const promptOrder = this.getPromptOrderForCharacter(character);
        if (promptOrder.some(entry => entry.identifier === prompt.identifier)) return;

        // Neconyan: added prompts land where people asked and switched on, not
        // disabled at the top where they had to be dragged back down.
        const anchorIndex = afterIdentifier ? promptOrder.findIndex(entry => entry.identifier === afterIdentifier) : -1;
        const insertAt = afterIdentifier === '' ? 0 : (anchorIndex === -1 ? promptOrder.length : anchorIndex + 1);
        promptOrder.splice(insertAt, 0, { identifier: prompt.identifier, enabled: true });
    }

    /**
     * Remove a prompt from the current character's prompt list.
     * @param {Prompt} prompt - The prompt to be removed.
     * @param {object} character - The character whose prompt list will be updated.
     * @returns {void}
     */
    // Remove a prompt from the current characters prompt list
    detachPrompt(prompt, character) {
        const promptOrder = this.getPromptOrderForCharacter(character);
        const index = promptOrder.findIndex(entry => entry.identifier === prompt.identifier);
        if (-1 === index) return;
        promptOrder.splice(index, 1);
    }

    /**
     * Create a new prompt and add it to the list of prompts.
     * @param {Partial<Prompt>} prompt - The prompt to be added.
     * @param {string} identifier - The identifier for the new prompt.
     * @returns {void}
     */
    addPrompt(prompt, identifier) {
        if (typeof prompt !== 'object' || prompt === null) throw new Error('Object is not a prompt');

        const newPrompt = {
            identifier: identifier,
            system_prompt: false,
            enabled: false,
            marker: false,
            ...prompt,
        };

        this.serviceSettings.prompts.push(newPrompt);
    }

    /**
     * Sanitize the service settings, ensuring each prompt has a unique identifier.
     * @returns {void}
     */
    sanitizeServiceSettings() {
        this.serviceSettings.prompts = this.serviceSettings.prompts ?? [];
        this.serviceSettings.prompt_order = this.serviceSettings.prompt_order ?? [];

        if ('global' === this.configuration.promptOrder.strategy) {
            const dummyCharacter = { id: this.configuration.promptOrder.dummyId };
            const promptOrder = this.getPromptOrderForCharacter(dummyCharacter);

            if (0 === promptOrder.length) this.addPromptOrderForCharacter(dummyCharacter, promptManagerDefaultPromptOrder);
        }

        // Check whether the referenced prompts are present.
        this.serviceSettings.prompts.length === 0
            ? this.setPrompts(structuredClone(chatCompletionDefaultPrompts.prompts))
            : this.checkForMissingPrompts(this.serviceSettings.prompts);

        // Add identifiers if there are none assigned to a prompt
        this.serviceSettings.prompts.forEach(prompt => prompt && (prompt.identifier = prompt.identifier ?? this.getUuidv4()));

        // A preset may have been edited in another app, which only knows the compiled text.
        this.serviceSettings.prompts.forEach(reconcilePromptOptions);

        if (this.activeCharacter) {
            const promptReferences = this.getPromptOrderForCharacter(this.activeCharacter);
            for (let i = promptReferences.length - 1; i >= 0; i--) {
                const reference = promptReferences[i];
                if (reference && -1 === this.serviceSettings.prompts.findIndex(prompt => prompt.identifier === reference.identifier)) {
                    promptReferences.splice(i, 1);
                    this.log('Removed unused reference: ' + reference.identifier);
                }
            }
        }
    }

    /**
     * Checks whether entries of a characters prompt order are orphaned
     * and if all mandatory system prompts for a character are present.
     *
     * @param prompts
     */
    checkForMissingPrompts(prompts) {
        const defaultPromptIdentifiers = chatCompletionDefaultPrompts.prompts.reduce((list, prompt) => { list.push(prompt.identifier); return list; }, []);

        const missingIdentifiers = defaultPromptIdentifiers.filter(identifier =>
            !prompts.some(prompt => prompt.identifier === identifier),
        );

        missingIdentifiers.forEach(identifier => {
            const defaultPrompt = chatCompletionDefaultPrompts.prompts.find(prompt => prompt?.identifier === identifier);
            if (defaultPrompt) {
                prompts.push(structuredClone(defaultPrompt));
                this.log(`Missing system prompt: ${defaultPrompt.identifier}. Added default.`);
            }
        });
    }

    /**
     * Check whether a prompt can be inspected.
     * @param {Prompt} prompt - The prompt to check.
     * @returns {boolean} True if the prompt is a marker, false otherwise.
     */
    isPromptInspectionAllowed(prompt) {
        return true;
    }

    /**
     * Check whether a prompt can be deleted. System prompts cannot be deleted.
     * @param {Prompt} prompt - The prompt to check.
     * @returns {boolean} True if the prompt can be deleted, false otherwise.
     */
    isPromptDeletionAllowed(prompt) {
        return false === prompt.system_prompt;
    }

    /**
     * Check whether a prompt can be edited.
     * @param {Prompt} prompt - The prompt to check.
     * @returns {boolean} True if the prompt can be edited, false otherwise.
     */
    isPromptEditAllowed(prompt) {
        const forceEditPrompts = [
            'charDescription',
            'charPersonality',
            'scenario',
            'personaDescription',
            'worldInfoBefore',
            'worldInfoAfter',
        ];
        return forceEditPrompts.includes(prompt.identifier) || !prompt.marker;
    }

    /**
     * Check whether a prompt can be toggled on or off.
     * @param {Prompt} prompt - The prompt to check.
     * @returns {boolean} True if the prompt can be deleted, false otherwise.
     */
    isPromptToggleAllowed(prompt) {
        const forceTogglePrompts = [
            'charDescription',
            'charPersonality',
            'scenario',
            'personaDescription',
            'worldInfoBefore',
            'worldInfoAfter',
            'main',
            'chatHistory',
            'dialogueExamples',
        ];
        return prompt.marker && !forceTogglePrompts.includes(prompt.identifier) ? false : !this.configuration.toggleDisabled.includes(prompt.identifier);
    }

    /**
     * Handle the deletion of a character by removing their prompt list and nullifying the active character if it was the one deleted.
     * @param {object} event - The event object containing the character's ID.
     * @returns void
     */
    handleCharacterDeleted(event) {
        if ('global' === this.configuration.promptOrder.strategy) return;
        this.removePromptOrderForCharacter(this.activeCharacter);
        if (this.activeCharacter.id === event.detail.id) this.activeCharacter = null;
    }

    /**
     * Handle the selection of a character by setting them as the active character and setting up their prompt list if necessary.
     * @param {object} event - The event object containing the character's ID and character data.
     * @returns {void}
     */
    handleCharacterSelected(event) {
        if ('global' === this.configuration.promptOrder.strategy) {
            this.activeCharacter = { id: this.configuration.promptOrder.dummyId };
        } else if ('character' === this.configuration.promptOrder.strategy) {
            console.log('FOO');
            this.activeCharacter = { id: event.detail.id, ...event.detail.character };
            const promptOrder = this.getPromptOrderForCharacter(this.activeCharacter);

            // ToDo: These should be passed as parameter or attached to the manager as a set of default options.
            // Set default prompts and order for character.
            if (0 === promptOrder.length) this.addPromptOrderForCharacter(this.activeCharacter, promptManagerDefaultPromptOrder);
        } else {
            throw new Error('Unsupported prompt order mode.');
        }
        this.notifyUpdated('character');
    }

    /**
     * Set the most recently selected character
     *
     * @param event
     */
    handleCharacterUpdated(event) {
        if ('global' === this.configuration.promptOrder.strategy) {
            this.activeCharacter = { id: this.configuration.promptOrder.dummyId };
        } else if ('character' === this.configuration.promptOrder.strategy) {
            this.activeCharacter = { id: event.detail.id, ...event.detail.character };
        } else {
            throw new Error('Prompt order strategy not supported.');
        }
        this.notifyUpdated('character-updated');
    }

    /**
     * Set the most recently selected character group
     *
     * @param event
     */
    handleGroupSelected(event) {
        if ('global' === this.configuration.promptOrder.strategy) {
            this.activeCharacter = { id: this.configuration.promptOrder.dummyId };
        } else if ('character' === this.configuration.promptOrder.strategy) {
            const characterDummy = { id: event.detail.id, group: event.detail.group };
            this.activeCharacter = characterDummy;
            const promptOrder = this.getPromptOrderForCharacter(characterDummy);

            if (0 === promptOrder.length) this.addPromptOrderForCharacter(characterDummy, promptManagerDefaultPromptOrder);
        } else {
            throw new Error('Prompt order strategy not supported.');
        }
        this.notifyUpdated('group');
    }

    /**
     * Get a list of group characters, regardless of whether they are active or not.
     *
     * @returns {string[]}
     */
    getActiveGroupCharacters() {
        // ToDo: Ideally, this should return the actual characters.
        return (this.activeCharacter?.group?.members || []).map(member => member && member.substring(0, member.lastIndexOf('.')));
    }

    /**
     * Get the prompts for a specific character. Can be filtered to only include enabled prompts.
     * @returns {Prompt[]} The prompts for the character.
     * @param character
     * @param onlyEnabled
     */
    getPromptsForCharacter(character, onlyEnabled = false) {
        return this.getPromptOrderForCharacter(character)
            .map(item => true === onlyEnabled ? (true === item.enabled ? this.getPromptById(item.identifier) : null) : this.getPromptById(item.identifier))
            .filter(prompt => null !== prompt);
    }

    /**
     * Get the order of prompts for a specific character. If no character is specified or the character doesn't have a prompt list, an empty array is returned.
     * @param {object|null} character - The character to get the prompt list for.
     * @returns {Partial<Prompt>[]} The prompt list for the character, or an empty array.
     */
    getPromptOrderForCharacter(character) {
        return !character ? [] : (this.serviceSettings.prompt_order.find(list => String(list.character_id) === String(character.id))?.order ?? []);
    }

    /**
     * Set the prompts for the manager.
     * @param {Partial<Prompt>[]} prompts - The prompts to be set.
     * @returns {void}
     */
    setPrompts(prompts) {
        this.serviceSettings.prompts = prompts;
    }

    /**
     * Remove the prompt list for a specific character.
     * @param {object} character - The character whose prompt list will be removed.
     * @returns {void}
     */
    removePromptOrderForCharacter(character) {
        const index = this.serviceSettings.prompt_order.findIndex(list => String(list.character_id) === String(character.id));
        if (-1 !== index) this.serviceSettings.prompt_order.splice(index, 1);
    }

    /**
     * Adds a new prompt list for a specific character.
     * @param {Object} character - Object with at least an `id` property
     * @param {Array<Object>} promptOrder - Array of prompt objects
     */
    addPromptOrderForCharacter(character, promptOrder) {
        this.serviceSettings.prompt_order.push({
            character_id: character.id,
            order: JSON.parse(JSON.stringify(promptOrder)),
        });
    }

    /**
     * Searches for a prompt list entry for a given character and identifier.
     * @param {Object} character - Character object
     * @param {string} identifier - Identifier of the prompt list entry
     * @returns {Object|null} The prompt list entry object, or null if not found
     */
    getPromptOrderEntry(character, identifier) {
        return this.getPromptOrderForCharacter(character).find(entry => entry.identifier === identifier) ?? null;
    }

    /**
     * Finds and returns a prompt by its identifier.
     * @param {string} identifier - Identifier of the prompt
     * @returns {Prompt|null} The prompt object, or null if not found
     */
    getPromptById(identifier) {
        return this.serviceSettings.prompts.find(item => item && item.identifier === identifier) ?? null;
    }

    /**
     * Finds and returns the index of a prompt by its identifier.
     * @param {string} identifier - Identifier of the prompt
     * @returns {number|null} Index of the prompt, or null if not found
     */
    getPromptIndexById(identifier) {
        return this.serviceSettings.prompts.findIndex(item => item.identifier === identifier) ?? null;
    }

    /**
     * Enriches a generic object, creating a new prompt object in the process
     *
     * @param {Partial<Prompt>} prompt - Prompt object
     * @param original
     * @returns {Prompt} An object with "role" and "content" properties
     */
    preparePrompt(prompt, original = null) {
        const groupMembers = this.getActiveGroupCharacters();
        const preparedPrompt = new Prompt(prompt);

        if (typeof original === 'string') {
            if (0 < groupMembers.length) preparedPrompt.content = substituteParams(prompt.content ?? '', { original, groupOverride: groupMembers.join(', ') });
            else preparedPrompt.content = substituteParams(prompt.content, { original });
        } else {
            if (0 < groupMembers.length) preparedPrompt.content = substituteParams(prompt.content ?? '', { groupOverride: groupMembers.join(', ') });
            else preparedPrompt.content = substituteParams(prompt.content);
        }

        return preparedPrompt;
    }

    /**
     * Factory function for creating a QuickEdit object associated with a prompt element.
     *
     * The QuickEdit object provides methods to synchronize an input element's value with a prompt's content
     * and handle input events to update the prompt content.
     *
     */
    createQuickEdit(identifier, title) {
        const prompt = this.getPromptById(identifier);
        const textareaIdentifier = `${identifier}_prompt_quick_edit_textarea`;
        const html = `<div class="range-block m-t-1">
                        <div class="justifyLeft">${escapeHtml(title)}</div>
                        <div class="wide100p">
                            <textarea id="${escapeHtml(textareaIdentifier)}" class="text_pole textarea_compact" rows="6" placeholder="">${escapeHtml(prompt.content)}</textarea>
                        </div>
                    </div>`;

        const quickEditContainer = document.getElementById('quick-edit-container');
        quickEditContainer.insertAdjacentHTML('afterbegin', html);

        const debouncedSaveServiceSettings = debouncePromise(() => this.saveServiceSettings(), 300);

        const textarea = /** @type {HTMLTextAreaElement} */(document.getElementById(textareaIdentifier));
        textarea.addEventListener('blur', () => {
            prompt.content = textarea.value;
            this.updatePromptByIdentifier(identifier, prompt);
            debouncedSaveServiceSettings().then(() => this.render());
        });
    }

    /**
     * Updates the quick edit textarea for a specific prompt.
     * @param {string} identifier - The identifier of the prompt.
     * @param {Prompt} prompt - The updated prompt object.
     * @returns {string} The ID of the updated textarea element.
     */
    updateQuickEdit(identifier, prompt) {
        const elementId = `${identifier}_prompt_quick_edit_textarea`;
        const textarea = /** @type {HTMLTextAreaElement} */(document.getElementById(elementId));
        textarea.value = promptOptionsTemplate(prompt.content, prompt[PROMPT_OPTIONS_FIELD]);

        return elementId;
    }

    /**
     * Checks if a given name is accepted by OpenAi API
     * @link https://platform.openai.com/docs/api-reference/chat/create
     *
     * @param name
     * @returns {boolean}
     */
    isValidName(name) {
        const regex = /^[a-zA-Z0-9_]{1,64}$/;

        return regex.test(name);
    }

    sanitizeName(name) {
        return name.replace(/[^a-zA-Z0-9_]/g, '_').substring(0, 64);
    }

    setEditFormBlockVisibility(block, isVisible) {
        if (!(block instanceof HTMLElement)) {
            return;
        }

        block.style.display = isVisible ? '' : 'none';
        block.style.visibility = isVisible ? '' : 'hidden';
    }

    setPopupTitle(title) {
        const titleElement = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_title');
        if (titleElement) titleElement.textContent = title;
    }

    /**
     * Fills the 'Place after' picker a new prompt uses to choose its spot in the list.
     * @param {string|null} placeAfter - The prompt to preselect; the last prompt when it is not in the list.
     */
    fillPlacementSelect(placeAfter) {
        const placementField = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_placement');
        if (!(placementField instanceof HTMLSelectElement)) return;

        const order = this.getPromptOrderForCharacter(this.activeCharacter);
        const options = [`<option value="">${escapeHtml(t`Top of the list`)}</option>`];
        order.forEach(entry => {
            const prompt = this.getPromptById(entry.identifier);
            if (prompt) options.push(`<option value="${escapeHtml(entry.identifier)}"${promptNameMark(prompt)}>${escapeHtml(prompt.name || entry.identifier)}</option>`);
        });
        placementField.innerHTML = options.join('');

        const known = order.some(entry => entry.identifier === placeAfter && this.getPromptById(entry.identifier));
        const lastPrompt = [...order].reverse().find(entry => this.getPromptById(entry.identifier));
        placementField.value = known ? placeAfter : (lastPrompt?.identifier ?? '');
    }

    /**
     * Loads a given prompt into the edit form fields.
     * @param {Partial<Prompt>} prompt - Prompt object with properties 'name', 'role', 'content', and 'system_prompt'
     * @param {object} [options]
     * @param {string|null} [options.placeAfter] - For a new prompt, the prompt it should follow in the list.
     */
    loadPromptIntoEditForm(prompt, { placeAfter = null } = {}) {
        this.editFormVersion += 1;
        const nameField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_name'));
        const roleField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_role'));
        const promptField = /** @type {HTMLTextAreaElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_prompt'));
        const injectionPositionField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_position'));
        const injectionDepthField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_depth'));
        const injectionOrderField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_order'));
        const injectionTriggerField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_trigger'));
        const injectionDepthBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_depth_block'));
        const injectionOrderBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_order_block'));
        const forbidOverridesField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_forbid_overrides'));
        const forbidOverridesBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_forbid_overrides_block'));
        const entrySourceBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_source_block'));
        const entrySource = /** @type {HTMLSpanElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_source'));
        const isPulledPrompt = Object.keys(this.promptSources).includes(prompt.identifier);

        nameField.value = prompt.name ?? '';
        roleField.value = prompt.role || 'system';
        promptField.value = promptOptionsTemplate(prompt.content, prompt[PROMPT_OPTIONS_FIELD]);
        promptField.disabled = prompt.marker ?? false;
        this.#loadOptionsDraft(prompt);
        injectionPositionField.value = (prompt.injection_position ?? INJECTION_POSITION.RELATIVE).toString();
        injectionDepthField.value = (prompt.injection_depth ?? DEFAULT_DEPTH).toString();
        injectionOrderField.value = (prompt.injection_order ?? DEFAULT_ORDER).toString();
        Array.from(injectionTriggerField.options).forEach(option => {
            option.selected = Array.isArray(prompt.injection_trigger) && prompt.injection_trigger.includes(option.value);
        });
        injectionTriggerField.dispatchEvent(new Event('change', { bubbles: true }));
        this.setEditFormBlockVisibility(injectionDepthBlock, prompt.injection_position === INJECTION_POSITION.ABSOLUTE);
        this.setEditFormBlockVisibility(injectionOrderBlock, prompt.injection_position === INJECTION_POSITION.ABSOLUTE);
        injectionPositionField.removeAttribute('disabled');
        forbidOverridesField.checked = prompt.forbid_overrides ?? false;
        this.setEditFormBlockVisibility(forbidOverridesBlock, this.overridablePrompts.includes(prompt.identifier));
        entrySourceBlock.style.display = isPulledPrompt ? '' : 'none';

        if (isPulledPrompt) {
            const sourceName = this.promptSources[prompt.identifier];
            entrySource.textContent = sourceName;
        }

        const resetPromptButton = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_reset');
        if (true === prompt.system_prompt) {
            resetPromptButton.style.display = '';
            resetPromptButton.dataset.pmPrompt = prompt.identifier;
        } else {
            resetPromptButton.style.display = 'none';
        }

        injectionPositionField.removeEventListener('change', (e) => this.handleInjectionPositionChange(e));
        injectionPositionField.addEventListener('change', (e) => this.handleInjectionPositionChange(e));

        const savePromptButton = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_save');
        savePromptButton.dataset.pmPrompt = prompt.identifier;

        // Neconyan: one editor serves new and saved prompts, so its title, save
        // label, placement picker and delete button follow which one is open.
        const isNewPrompt = null === this.getPromptById(prompt.identifier);
        const saveLabel = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_save_label');
        const placementBlock = document.getElementById(this.configuration.prefix + 'prompt_manager_placement_block');
        const deletePromptButton = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_delete');
        this.setPopupTitle(isNewPrompt ? t`New prompt` : t`Edit prompt`);
        if (saveLabel) saveLabel.textContent = isNewPrompt ? t`Add prompt` : t`Save`;
        if (isNewPrompt) this.fillPlacementSelect(placeAfter);
        this.setEditFormBlockVisibility(placementBlock, isNewPrompt);
        if (deletePromptButton) {
            const canDelete = !isNewPrompt && true === this.isPromptDeletionAllowed(prompt);
            deletePromptButton.style.display = canDelete ? '' : 'none';
            deletePromptButton.dataset.pmPrompt = canDelete ? prompt.identifier : '';
        }
    }

    handleInjectionPositionChange(event) {
        const injectionDepthBlock = document.getElementById(this.configuration.prefix + 'prompt_manager_depth_block');
        const injectionOrderBlock = document.getElementById(this.configuration.prefix + 'prompt_manager_order_block');
        const injectionPosition = Number(event.target.value);
        this.setEditFormBlockVisibility(injectionDepthBlock, injectionPosition === INJECTION_POSITION.ABSOLUTE);
        this.setEditFormBlockVisibility(injectionOrderBlock, injectionPosition === INJECTION_POSITION.ABSOLUTE);
    }

    /**
     * Loads a given prompt into the inspect form
     * @param {MessageCollection} messages - Prompt object with properties 'name', 'role', 'content', and 'system_prompt'
     */
    loadMessagesIntoInspectForm(messages) {
        if (!messages) return;

        const createInlineDrawer = (message) => {
            const truncatedTitle = message.content.length > 32 ? message.content.slice(0, 32) + '...' : message.content;
            const title = message.displayName || message.identifier || truncatedTitle;
            const role = message.role;
            const content = message.content || 'No Content';
            const tokens = message.getTokens();

            let drawerHTML = `
        <div class="inline-drawer ${this.configuration.prefix}prompt_manager_prompt">
            <div class="inline-drawer-toggle inline-drawer-header">
                <span>Name: ${escapeHtml(title)}, Role: ${escapeHtml(role)}, Tokens: ${escapeHtml(tokens)}</span>
                <div class="fa-solid fa-circle-chevron-down inline-drawer-icon down"></div>
            </div>
            <div class="inline-drawer-content" style="white-space: pre-wrap;">${escapeHtml(content)}</div>
        </div>
        `;

            let template = document.createElement('template');
            template.innerHTML = drawerHTML.trim();
            return template.content.firstChild;
        };

        const messageList = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_inspect_list');

        const messagesCollection = messages instanceof Message ? [messages] : messages.getCollection();

        if (0 === messagesCollection.length) messageList.innerHTML = '<span>This marker does not contain any prompts.</span>';

        messagesCollection.forEach(message => {
            messageList.append(createInlineDrawer(message));
        });
    }

    syncPreviewTabState(activeArea) {
        document.querySelectorAll('.' + this.configuration.prefix + 'prompt_manager_tab_button').forEach(button => {
            const isActive = button.dataset.tab === activeArea;
            button.classList.toggle('active', isActive);
            button.setAttribute('aria-pressed', String(isActive));
        });
    }

    setupPreviewListeners() {
        this.previewUpdateDebounced = debounce(() => this.updatePromptPreview(), 300);

        [
            'prompt_manager_popup_entry_form_name',
            'prompt_manager_popup_entry_form_role',
            'prompt_manager_popup_entry_form_prompt',
        ].forEach(idSuffix => {
            const field = document.getElementById(this.configuration.prefix + idSuffix);
            field?.addEventListener('input', this.previewUpdateDebounced);
            field?.addEventListener('change', this.previewUpdateDebounced);
        });
    }

    async updatePromptPreview() {
        if (this.activePopupArea !== 'preview') return;

        const roleField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_role'));
        const promptField = /** @type {HTMLTextAreaElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_prompt'));
        const roleValue = document.getElementById(this.configuration.prefix + 'prompt_manager_preview_role_value');
        const tokenCount = document.getElementById(this.configuration.prefix + 'prompt_manager_preview_token_count');
        const previewText = document.getElementById(this.configuration.prefix + 'prompt_manager_preview_text');

        if (!roleField || !promptField || !roleValue || !tokenCount || !previewText) return;

        const previewRequest = ++this.previewTokenCountRequest;
        const selectedPrompt = this.getPromptById(this.selectedPromptId);
        // Neconyan: marker prompt definitions are usually empty placeholders.
        // Preview their latest rendered message from the dry-run prompt assembly instead.
        const renderedMarkerPrompt = selectedPrompt?.marker
            ? getRenderedMarkerPrompt(selectedPrompt.identifier, this.messages)
            : null;
        const preparedPrompt = renderedMarkerPrompt?.content
            ? {
                role: renderedMarkerPrompt.role,
                content: renderedMarkerPrompt.content,
                identifier: selectedPrompt.identifier,
            }
            : this.preparePromptPreview({
                ...selectedPrompt,
                role: roleField.value || 'system',
                content: compilePromptOptions(promptField.value, this.editOptionsDraft).content,
            });
        const previewContent = preparedPrompt.content || '';

        roleValue.textContent = preparedPrompt.role || 'system';
        previewText.textContent = previewContent || t`(Empty prompt)`;
        tokenCount.textContent = t`Calculating...`;

        try {
            const message = await Message.fromPromptAsync(preparedPrompt);
            if (previewRequest === this.previewTokenCountRequest) {
                tokenCount.textContent = String(message.getTokens());
            }
        } catch (error) {
            if (previewRequest === this.previewTokenCountRequest) {
                tokenCount.textContent = '?';
            }
            this.log('Prompt preview token counting failed: ' + error.message);
        }
    }

    preparePromptPreview(draft) {
        return createVariablePreview()(() => {
            // Use the same setter-first order as a reply, substituting the unsaved
            // draft in place so a setter is never evaluated twice.
            const prompts = this.getPromptCollection('normal', draft);
            const included = this.getPromptOrderForCharacter(this.activeCharacter)
                .some(entry => entry.identifier === draft.identifier && entry.enabled && this.shouldTrigger(draft, 'normal'));
            // Disabled prompts (including main) and new drafts can still be previewed.
            return included ? prompts.get(draft.identifier) : this.preparePrompt(draft);
        });
    }

    /**
     * Whether the open editor holds an unsaved new-prompt draft rather than a saved entry.
     * @param {string | null} [promptId]
     * @returns {boolean}
     */
    isPendingNewPromptDraft(promptId = this.selectedPromptId) {
        return Boolean(
            promptId
            && this.pendingNewPromptId === promptId
            && (this.activePopupArea === 'edit' || this.activePopupArea === 'preview'),
        );
    }

    /**
     * Clears all input fields in the edit form.
     */
    clearEditForm() {
        this.editFormVersion += 1;
        this.pendingNewPromptId = null;
        const editArea = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_edit');
        editArea.style.display = 'none';

        const nameField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_name'));
        const roleField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_role'));
        const promptField = /** @type {HTMLTextAreaElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_prompt'));
        const injectionPositionField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_position'));
        const injectionDepthField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_depth'));
        const injectionDepthBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_depth_block'));
        const injectionOrderBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_order_block'));
        const injectionOrderField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_order'));
        const injectionTriggerField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_trigger'));
        const forbidOverridesField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_forbid_overrides'));
        const forbidOverridesBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_forbid_overrides_block'));
        const entrySourceBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_source_block'));
        const entrySource = /** @type {HTMLSpanElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_source'));

        nameField.value = '';
        roleField.selectedIndex = 0;
        promptField.value = '';
        promptField.disabled = false;
        this.editOptionsDraft = null;
        this.optionsEditor = null;
        this.#promptFormElement('options_block')?.replaceChildren();
        this.#showOptionsError('');
        injectionPositionField.selectedIndex = 0;
        injectionPositionField.removeAttribute('disabled');
        injectionDepthField.value = DEFAULT_DEPTH.toString();
        injectionOrderField.value = DEFAULT_ORDER.toString();
        injectionTriggerField.value = '';
        this.setEditFormBlockVisibility(injectionDepthBlock, true);
        this.setEditFormBlockVisibility(injectionOrderBlock, true);
        this.setEditFormBlockVisibility(forbidOverridesBlock, true);
        forbidOverridesField.checked = false;
        entrySourceBlock.style.display = 'none';
        entrySource.textContent = '';

        roleField.disabled = false;
    }

    clearInspectForm() {
        const inspectArea = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_inspect');
        inspectArea.style.display = 'none';
        const messageList = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_inspect_list');
        messageList.innerHTML = '';
    }

    /**
     * Returns a full list of prompts whose content markers have been substituted.
     * @param {string} generationType - The type of generation, e.g., 'continue' or 'quiet'.
     * @param {Prompt|null} draft - An unsaved prompt to substitute during preview.
     * @returns {PromptCollection} A PromptCollection object
     */
    getPromptCollection(generationType, draft = null) {
        generationType = String(generationType || 'normal').toLowerCase().trim();
        const promptCollection = new PromptCollection();
        const promptOrder = this.getPromptOrderForCharacter(this.activeCharacter);
        const includedPrompts = [];

        promptOrder.forEach(entry => {
            const prompt = draft?.identifier === entry.identifier ? draft : this.getPromptById(entry.identifier);
            const allowedTrigger = entry.enabled && this.shouldTrigger(prompt, generationType);

            if (!prompt) {
                return;
            }

            if (allowedTrigger) {
                includedPrompts.push(prompt);
            } else if (entry.identifier === 'main') {
                // Some extensions require main prompt to be present for relative inserts.
                // So we make a GMO-free vegan replacement.
                const replacementPrompt = structuredClone(prompt);
                replacementPrompt.content = '';
                includedPrompts.push(replacementPrompt);
            }
        });

        // Prompts that set variables are filled in first, so a prompt higher in the list
        // reads this reply's {{getvar}} values instead of the ones saved by the last reply.
        const preparedPrompts = includedPrompts.map(prompt => promptSetsVariables(prompt.content) ? this.preparePrompt(prompt) : null);
        includedPrompts.forEach((prompt, index) => {
            promptCollection.add(preparedPrompts[index] ?? this.preparePrompt(prompt));
        });

        return promptCollection;
    }

    /**
     * Checks if a prompt should be triggered based on its injection triggers.
     * @param {Prompt} prompt - The prompt to check.
     * @param {string} generationType - The type of generation to check against.
     * @returns {boolean} True if the prompt should be triggered, false otherwise.
     */
    shouldTrigger(prompt, generationType) {
        if (!Array.isArray(prompt?.injection_trigger)) return true;
        if (!prompt.injection_trigger.length) return true;
        return prompt.injection_trigger.includes(generationType);
    }

    /**
     * Setter for messages property
     *
     * @param {import('./openai.js').MessageCollection} messages
     */
    setMessages(messages) {
        this.messages = messages;
    }

    /**
     * Set and process a finished chat completion object
     *
     * @param {import('./openai.js').ChatCompletion} chatCompletion
     */
    setChatCompletion(chatCompletion) {
        const messages = chatCompletion.getMessages();

        this.setMessages(messages);
        this.runtimeAgentMessages = chatCompletion.getRuntimeAgentMessages();
        if (this.selectedPromptId === RUNTIME_AGENTS_IDENTIFIER && this.activePopupArea === 'inspect') {
            const messageList = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_inspect_list');
            if (messageList) {
                messageList.innerHTML = '';
                this.loadMessagesIntoInspectForm(this.runtimeAgentMessages);
            }
        }
        this.populateTokenCounts(messages);
        this.overriddenPrompts = chatCompletion.getOverriddenPrompts();
    }

    /**
     * Populates the token handler
     *
     * @param {import('./openai.js').MessageCollection} messages
     */
    populateTokenCounts(messages) {
        this.tokenHandler.resetCounts();
        this.promptTokenCounts = getPromptDisplayTokenCounts(messages);
        const counts = this.tokenHandler.getCounts();
        messages.getCollection().forEach(message => {
            counts[message.identifier] = message.getTokens();
        });

        this.tokenUsage = this.tokenHandler.getTotal();

        this.log('Updated token usage with ' + this.tokenUsage);
    }

    hasRuntimePromptTokenCounts() {
        return Object.values(this.promptTokenCounts ?? {}).some(tokens => Number(tokens) > 0);
    }

    getActivePromptTokenCounts() {
        if (!this.hasRuntimePromptTokenCounts()) {
            return this.sourcePromptTokenCounts;
        }

        return mergePromptTokenCounts(this.sourcePromptTokenCounts, this.promptTokenCounts);
    }

    getDisplayTokenUsage() {
        return this.hasRuntimePromptTokenCounts() ? this.tokenUsage : this.sourcePromptTokenUsage;
    }

    getInChatAgentTokenUsage() {
        return resolveInChatAgentTokenUsage(this.runtimeAgentMessages, this.getActivePromptTokenCounts());
    }

    async populateSourcePromptTokenCounts() {
        if (!this.activeCharacter || !this.tokenHandler) {
            this.sourcePromptTokenCounts = {};
            this.sourcePromptTokenUsage = 0;
            return;
        }

        // Runtime counts miss prompts that never join the message tree under their own
        // identifier: in-chat injections are squashed into the chat history, and prompts
        // whose content substitutes to an empty string (e.g. variable setters) count as
        // zero. Estimate those from their source content; for the latter, count the raw
        // content so the entry's size is visible at all — except pure comments, which
        // send nothing anywhere and keep showing '-'.
        const runtimeCounts = this.hasRuntimePromptTokenCounts() ? this.promptTokenCounts : {};
        const rawContentFallbacks = new Set();
        const prompts = this.getPromptsForCharacter(this.activeCharacter, true)
            .filter(prompt => this.shouldTrigger(prompt))
            .filter(prompt => !(Number(runtimeCounts[prompt.identifier]) > 0))
            .map(prompt => {
                // Counting for display must not run variable setters: they would change chat
                // variables and save the open chat in the background.
                const prepared = withReadOnlyVariables(() => this.preparePrompt(prompt));
                if (!prepared.content && typeof prompt.content === 'string' && prompt.content && !isCommentOnlyPromptContent(prompt.content)) {
                    prepared.content = prompt.content;
                    rawContentFallbacks.add(prompt.identifier);
                }
                return prepared;
            });

        await this.tokenHandler.primeAsync?.(
            prompts
                .filter(prompt => prompt?.identifier && !prompt?.marker && typeof prompt.content === 'string' && prompt.content.trim())
                .map(prompt => ({ role: prompt.role || 'system', content: prompt.content.trim() })),
        );

        this.sourcePromptTokenCounts = await getPromptSourceTokenCounts(prompts, message => this.tokenHandler.countUntrackedAsync(message));
        // Raw-content fallbacks are display-only: their text reaches the request through
        // whichever prompt reads the variable, and is counted there.
        this.sourcePromptTokenUsage = Object.entries(this.sourcePromptTokenCounts).reduce((total, [identifier, tokens]) => {
            if (rawContentFallbacks.has(identifier)) {
                return total;
            }

            const tokenCount = Number(tokens);
            return total + (Number.isFinite(tokenCount) ? tokenCount : 0);
        }, 0);
    }

    /**
     * Empties, then re-assembles the container containing the prompt list.
     * @param {number} renderRequestId Current render request token.
     * @returns {Promise<boolean>} True when the current render completed.
     */
    async renderPromptManager(renderRequestId = this.renderRequestId) {
        if (!this.#isRenderCurrent(renderRequestId)) {
            return false;
        }

        const existingAppendSelect = document.getElementById(`${this.configuration.prefix}prompt_manager_footer_append_prompt`);
        const previousRemovedPromptId = existingAppendSelect instanceof HTMLSelectElement ? existingAppendSelect.value : '';
        const promptManagerDiv = this.containerElement;

        const errorDiv = this.error ? `
                <div class="${this.configuration.prefix}prompt_manager_error">
                    <span class="fa-solid tooltip fa-triangle-exclamation text_danger"></span> ${DOMPurify.sanitize(this.error)}
                </div>
        ` : '';

        const totalActiveTokens = this.#tokensCounted ? this.getDisplayTokenUsage() : '-';
        const totalChatHistoryTokens = !this.#tokensCounted ? '-' : this.getActivePromptTokenCounts()?.chatHistory ?? this.tokenHandler?.getCounts().chatHistory ?? 0;
        const totalAgentTokens = this.#tokensCounted ? this.getInChatAgentTokenUsage() : 0;

        const headerHtml = await renderTemplateAsync('promptManagerHeader', { error: this.error, errorDiv, prefix: this.configuration.prefix, totalActiveTokens, totalChatHistoryTokens, totalAgentTokens, dragLocked: power_user.prompt_manager_drag_locked });
        if (!this.#isRenderCurrent(renderRequestId)) {
            return false;
        }

        let footerHtml = '';
        if (null !== this.activeCharacter) {
            // Neconyan: the footer only offers prompts that were taken out of this list,
            // so 'Add back' and 'Delete' never act on a prompt that is already showing.
            const listedIds = new Set(this.getPromptOrderForCharacter(this.activeCharacter).map(entry => entry.identifier));
            const prompts = [...this.serviceSettings.prompts]
                .filter(prompt => prompt && !prompt?.system_prompt && !listedIds.has(prompt.identifier))
                .sort((promptA, promptB) => String(promptA.name ?? '').localeCompare(String(promptB.name ?? '')));
            const promptsHtml = prompts.reduce((acc, prompt) => {
                const selected = prompt.identifier === previousRemovedPromptId ? ' selected' : '';
                return acc + `<option value="${escapeHtml(prompt.identifier)}"${selected}${promptNameMark(prompt)}>${escapeHtml(prompt.name || t`Untitled prompt`)}</option>`;
            }, '');

            footerHtml = await renderTemplateAsync('promptManagerFooter', { promptsHtml, prefix: this.configuration.prefix });
            if (!this.#isRenderCurrent(renderRequestId)) {
                return false;
            }
        }

        if (this.selectedPromptId && this.selectedPromptId !== RUNTIME_AGENTS_IDENTIFIER && !this.getPromptById(this.selectedPromptId) && !this.isPendingNewPromptDraft()) {
            this.hidePopup();
            this.clearEditForm();
            this.clearInspectForm();
            this.selectedPromptId = null;
            this.activePopupArea = '';
        }

        const popup = this.getPopupElement();
        const editorWasBesideList = this.isDesktopSplitLayout() && popup?.parentElement === this.getEditorHost();
        const focused = document.activeElement;
        const focusWasInPopup = popup instanceof HTMLElement && focused instanceof HTMLElement && popup.contains(focused);
        this.restorePopupToOrigin();
        const focusedRow = focused?.closest?.('[data-pm-identifier]');
        if (this.listElement?.contains(focused) && focused.matches('.prompt-manager-pin-action, .prompt-manager-toggle-action') && focused.promptScope && this.isPromptScopeCurrent(focused.promptScope)) {
            this.pendingListFocus = {
                ...focused.promptScope,
                identifier: focusedRow.dataset.pmIdentifier,
                action: focused.classList.contains('prompt-manager-pin-action') ? '.prompt-manager-pin-action' : '.prompt-manager-toggle-action',
            };
        } else if (focused !== document.body) {
            this.pendingListFocus = null;
        }
        promptManagerDiv.innerHTML = '';
        promptManagerDiv.insertAdjacentHTML('beforeend', headerHtml);

        this.listElement = promptManagerDiv.querySelector(`#${this.configuration.prefix}prompt_manager_list`);
        promptManagerDiv.querySelector(`#${this.configuration.prefix}prompt_manager_new`)?.addEventListener('click', this.handleNewPrompt);

        if (null !== this.activeCharacter) {
            const footerSlot = promptManagerDiv.querySelector(`.${this.configuration.prefix}prompt_manager_footer_slot`);
            footerSlot?.insertAdjacentHTML('beforeend', footerHtml);

            const footerDiv = promptManagerDiv.querySelector(`.${this.configuration.prefix}prompt_manager_footer`);
            if (!(footerDiv instanceof HTMLElement)) {
                this.bindDragLockButton();
                return true;
            }

            footerDiv.querySelector(`#${this.configuration.prefix}prompt_manager_footer_add_back`)?.addEventListener('click', this.handleAppendPrompt);
            footerDiv.querySelector(`#${this.configuration.prefix}prompt_manager_footer_delete`)?.addEventListener('click', this.handleDeletePrompt);
            footerDiv.querySelector('#prompt-manager-import')?.addEventListener('click', this.handleImport);
            footerDiv.querySelector('#prompt-manager-export')?.addEventListener('click', this.handleFullExport);
            footerDiv.querySelector('#prompt-manager-reset-character')?.addEventListener('click', this.handleCharacterReset);
        }

        this.bindDragLockButton();
        this.syncPopupPlacement();
        if (focusWasInPopup && popup.contains(focused) && document.activeElement !== focused) {
            focused.focus({ preventScroll: true });
        }
        this.syncEditorPaneState();
        this.syncListSelection();
        // Neconyan: an editor opened before the list was drawn only reaches its pane now, so reveal it as showPopup would.
        if (!editorWasBesideList && this.isDesktopSplitLayout() && this.isPopupVisible() && this.activePopupArea) {
            this.pendingRevealEditor = true;
        }
        return true;
    }

    bindDragLockButton() {
        const dragLockButton = this.containerElement?.querySelector(`#${this.configuration.prefix}prompt_manager_drag_lock`);
        if (!(dragLockButton instanceof HTMLElement)) {
            return;
        }

        dragLockButton.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            power_user.prompt_manager_drag_locked = !power_user.prompt_manager_drag_locked;
            this.updateDragLockState();
            saveSettingsDebounced();
        });
    }

    /**
     * Empties, then re-assembles the prompt list
     * @param {number} renderRequestId Current render request token.
     * @returns {Promise<boolean>} True when the current render completed.
     */
    async renderPromptManagerListItems(renderRequestId = this.renderRequestId) {
        if (!this.serviceSettings.prompts || !this.#isRenderCurrent(renderRequestId)) return false;

        const promptManagerList = this.listElement;
        if (!(promptManagerList instanceof HTMLElement)) return false;

        const { prefix } = this.configuration;
        const displayTokenCounts = this.getActivePromptTokenCounts();

        let listItemHtml = '';
        this.getPromptsForCharacter(this.activeCharacter).forEach(prompt => {
            if (!prompt) return;

            const listEntry = this.getPromptOrderEntry(this.activeCharacter, prompt.identifier);
            const enabledClass = listEntry.enabled ? '' : `${prefix}prompt_manager_prompt_disabled`;
            const draggableClass = `${prefix}prompt_manager_prompt_draggable`;
            const markerClass = prompt.marker ? `${prefix}prompt_manager_marker` : '';
            const tokens = !this.#tokensCounted ? 0 : displayTokenCounts?.[prompt.identifier] ?? this.tokenHandler?.getCounts()[prompt.identifier] ?? 0;

            // Warn the user if the chat history goes below certain token thresholds.
            let warningClass = '';
            let warningTitle = '';

            const tokenBudget = this.serviceSettings.openai_max_context - this.serviceSettings.openai_max_tokens;
            if (this.#tokensCounted && this.tokenUsage > tokenBudget * 0.8 &&
                'chatHistory' === prompt.identifier) {
                const warningThreshold = this.configuration.warningTokenThreshold;
                const dangerThreshold = this.configuration.dangerTokenThreshold;

                if (tokens <= dangerThreshold) {
                    warningClass = 'fa-solid tooltip fa-triangle-exclamation text_danger';
                    warningTitle = 'Very little of your chat history is being sent, consider deactivating some other prompts.';
                } else if (tokens <= warningThreshold) {
                    warningClass = 'fa-solid tooltip fa-triangle-exclamation text_warning';
                    warningTitle = 'Only a few messages worth chat history are being sent.';
                }
            }

            const calculatedTokens = tokens ? tokens : '-';

            let detachSpanHtml = '';
            if (this.isPromptDeletionAllowed(prompt)) {
                detachSpanHtml = `
                    <span title="Remove" class="prompt-manager-detach-action caution fa-solid fa-chain-broken fa-xs"></span>
                `;
            } else {
                detachSpanHtml = '<span class="prompt-manager-control-placeholder" aria-hidden="true"></span>';
            }

            let editSpanHtml = '';
            let sendToAgentsSpanHtml = '';
            if (!prompt.marker) {
                sendToAgentsSpanHtml = '<span title="Send to In-Chat Agents" class="prompt-manager-send-to-agents-action fa-solid fa-paper-plane fa-xs"></span>';
            } else {
                sendToAgentsSpanHtml = '<span class="prompt-manager-control-placeholder" aria-hidden="true"></span>';
            }
            if (this.isPromptEditAllowed(prompt)) {
                editSpanHtml = `
                    <span title="edit" class="prompt-manager-edit-action fa-solid fa-pencil fa-xs"></span>
                `;
            } else {
                editSpanHtml = '<span class="prompt-manager-control-placeholder" aria-hidden="true"></span>';
            }

            let toggleSpanHtml = '';
            let pinButtonHtml = '';
            if (this.isPromptToggleAllowed(prompt)) {
                toggleSpanHtml = `
                    <button type="button" role="switch" aria-checked="${Boolean(listEntry.enabled)}" aria-label="${escapeHtml(prompt.name ?? prompt.identifier)}" title="${escapeHtml(prompt.name ?? prompt.identifier)}" data-i18n-ignore class="prompt-manager-toggle-action ${listEntry.enabled ? 'fa-solid fa-toggle-on' : 'fa-solid fa-toggle-off'}"></button>
                `;
                pinButtonHtml = '<button type="button" class="menu_button menu_button_icon prompt-manager-pin-action" aria-pressed="false" data-i18n-ignore><i class="fa-solid fa-bookmark" aria-hidden="true"></i><small class="prompt-manager-pin-label"></small></button>';
            } else {
                toggleSpanHtml = '<span class="prompt-manager-control-placeholder" aria-hidden="true"></span>';
            }

            const encodedName = escapeHtml(prompt.name);
            const isMarkerPrompt = prompt.marker && prompt.injection_position !== INJECTION_POSITION.ABSOLUTE;
            const isSystemPrompt = !prompt.marker && prompt.system_prompt && prompt.injection_position !== INJECTION_POSITION.ABSOLUTE && !prompt.forbid_overrides;
            const isImportantPrompt = !prompt.marker && prompt.system_prompt && prompt.injection_position !== INJECTION_POSITION.ABSOLUTE && prompt.forbid_overrides;
            const isUserPrompt = !prompt.marker && !prompt.system_prompt && prompt.injection_position !== INJECTION_POSITION.ABSOLUTE;
            const isInjectionPrompt = prompt.injection_position === INJECTION_POSITION.ABSOLUTE;
            const isOverriddenPrompt = Array.isArray(this.overriddenPrompts) && this.overriddenPrompts.includes(prompt.identifier);
            const importantClass = isImportantPrompt ? `${prefix}prompt_manager_important` : '';
            const selectedClass = this.selectedPromptId === prompt.identifier && this.activePopupArea ? `${prefix}prompt_manager_prompt_selected` : '';
            const iconLookup = prompt.role === 'system' && (prompt.marker || prompt.system_prompt) ? '' : prompt.role;

            //add role icons to the right of prompt name
            const promptRoles = {
                assistant: { roleIcon: 'fa-robot', roleTitle: 'Prompt will be sent as Assistant' },
                user: { roleIcon: 'fa-user', roleTitle: 'Prompt will be sent as User' },
            };
            const roleIcon = promptRoles[iconLookup]?.roleIcon || '';
            const roleTitle = promptRoles[iconLookup]?.roleTitle || '';
            const promptPreview = prompt.marker ? null : getPromptPreview(prompt.content);
            const previewHtml = promptPreview?.text
                ? `<small class="prompt-manager-prompt-preview${promptPreview.isComment ? ' prompt-manager-prompt-preview-comment' : ''}" title="${escapeHtml(promptPreview.text)}">${escapeHtml(promptPreview.text)}</small>`
                : '';

            listItemHtml += `
                <li class="${prefix}prompt_manager_prompt ${draggableClass} ${enabledClass} ${markerClass} ${importantClass} ${selectedClass}" data-pm-identifier="${escapeHtml(prompt.identifier)}">
                    <span class="drag-handle">☰</span>
                    <span class="${prefix}prompt_manager_prompt_name" data-pm-name="${encodedName}">
                        ${isMarkerPrompt ? '<span class="fa-fw fa-solid fa-thumb-tack" title="Marker"></span>' : ''}
                        ${isSystemPrompt ? '<span class="fa-fw fa-solid fa-square-poll-horizontal" title="Global Prompt"></span>' : ''}
                        ${isImportantPrompt ? '<span class="fa-fw fa-solid fa-star" title="Important Prompt"></span>' : ''}
                        ${isUserPrompt ? '<span class="fa-fw fa-solid fa-asterisk" title="Preset Prompt"></span>' : ''}
                        ${isInjectionPrompt ? '<span class="fa-fw fa-solid fa-syringe" title="In-Chat Injection"></span>' : ''}
                        ${this.isPromptInspectionAllowed(prompt) ? `<a title="${encodedName}" class="prompt-manager-inspect-action" role="button" tabindex="0"${promptNameMark(prompt)}>${encodedName}</a>` : `<span title="${encodedName}"${promptNameMark(prompt)}>${encodedName}</span>`}
                        ${roleIcon ? `<span data-role="${escapeHtml(prompt.role)}" class="fa-xs fa-solid ${roleIcon}" title="${roleTitle}"></span>` : ''}
                        ${isInjectionPrompt ? `<small class="prompt-manager-injection-depth">@ ${escapeHtml(prompt.injection_depth.toString())}</small>` : ''}
                        ${isOverriddenPrompt ? '<small class="fa-solid fa-address-card prompt-manager-overridden" title="Pulled from a character card"></small>' : ''}
                    </span>
                    <span>
                            <span class="prompt_manager_prompt_controls">
                                ${sendToAgentsSpanHtml}
                                ${detachSpanHtml}
                                ${editSpanHtml}
                                ${pinButtonHtml}
                                ${toggleSpanHtml}
                            </span>
                    </span>

                    <span class="prompt_manager_prompt_tokens" data-pm-tokens="${calculatedTokens}"><span class="${warningClass}" title="${warningTitle}"> </span>${calculatedTokens}</span>
                    ${previewHtml}
                    ${this.getPromptOptionsHtml(prompt)}
                </li>
            `;
        });

        const runtimeAgentTokens = this.#tokensCounted ? this.getInChatAgentTokenUsage() : 0;
        const runtimeSelectedClass = this.selectedPromptId === RUNTIME_AGENTS_IDENTIFIER && this.activePopupArea
            ? `${prefix}prompt_manager_prompt_selected`
            : '';
        listItemHtml += `
            <li class="${prefix}prompt_manager_prompt ${prefix}prompt_manager_marker prompt-manager-runtime-row ${runtimeSelectedClass}" data-pm-identifier="${RUNTIME_AGENTS_IDENTIFIER}" data-pm-runtime="true">
                <span class="${prefix}prompt_manager_prompt_name" data-pm-name="Agents">
                    <span class="fa-fw fa-solid fa-robot" aria-hidden="true"></span>
                    <a title="Agents" class="prompt-manager-inspect-action" role="button" tabindex="0">Agents</a>
                </span>
                <span class="prompt_manager_prompt_tokens" data-pm-tokens="${runtimeAgentTokens || '-'}">${runtimeAgentTokens || '-'}</span>
            </li>
        `;

        if (!this.#isRenderCurrent(renderRequestId) || promptManagerList !== this.listElement) {
            return false;
        }

        const optionFocus = this.getPromptOptionFocus(promptManagerList);
        const optionFocusRow = optionFocus && document.activeElement.closest('[data-pm-identifier]')?.dataset.pmIdentifier;
        promptManagerList.innerHTML = '';
        promptManagerList.insertAdjacentHTML('beforeend', listItemHtml);

        // Now that the new elements are in the DOM, you can add the event listeners.
        Array.from(promptManagerList.getElementsByClassName('prompt-manager-detach-action')).forEach(el => {
            el.addEventListener('click', this.handleDetach);
        });

        Array.from(promptManagerList.getElementsByClassName('prompt-manager-inspect-action')).forEach(el => {
            el.addEventListener('click', this.handleInspect);
            el.addEventListener('keydown', this.handleInspectKeydown);
        });

        Array.from(promptManagerList.getElementsByClassName('prompt-manager-edit-action')).forEach(el => {
            el.addEventListener('click', this.handleEdit);
        });

        Array.from(promptManagerList.querySelectorAll('.prompt-manager-toggle-action, .prompt-manager-pin-action')).forEach(el => {
            const identifier = el.closest('[data-pm-identifier]').dataset.pmIdentifier;
            const scope = { name: this.serviceSettings.preset_settings_openai, character: this.activeCharacter,
                prompt: this.getPromptById(identifier), entry: this.getPromptOrderEntry(this.activeCharacter, identifier) };
            el.promptScope = scope;
            el.addEventListener('click', event => {
                event.preventDefault();
                event.stopPropagation();
                if (!this.isPromptScopeCurrent(scope)) return;
                if (el.classList.contains('prompt-manager-pin-action')) {
                    void this.setPromptPinned(identifier, !normalizePinnedPromptIds(this.serviceSettings.extensions?.[PINNED_PROMPTS_FIELD]).includes(identifier));
                } else this.handleToggle(event);
            });
        });

        this.bindPromptOptionControls(promptManagerList);

        Array.from(promptManagerList.getElementsByClassName('prompt-manager-send-to-agents-action')).forEach(el => {
            el.addEventListener('click', this.handleSendToAgents);
        });

        Array.from(promptManagerList.getElementsByClassName(`${prefix}prompt_manager_prompt`)).forEach(el => {
            el.addEventListener('click', this.handlePromptRowClick, true);
        });

        this.#rowsReplaced = Boolean(this.isPresetChanging);
        this.#syncRowLock();
        this.syncListSelection();
        this.syncPinnedPromptControls();
        const focus = this.pendingListFocus;
        this.pendingListFocus = null;
        if (focus && document.activeElement === document.body && this.isPromptScopeCurrent(focus)) {
            const row = [...promptManagerList.querySelectorAll('[data-pm-identifier]')].find(row => row.dataset.pmIdentifier === focus.identifier);
            row?.querySelector(focus.action)?.focus({ preventScroll: true });
        }
        if (optionFocus && document.activeElement === document.body) {
            const row = [...promptManagerList.querySelectorAll('[data-pm-identifier]')].find(row => row.dataset.pmIdentifier === optionFocusRow);
            if (row) this.focusPromptOption(row, optionFocus);
        }
        return true;
    }

    /**
     * Writes the passed data to a json file
     *
     * @param data
     * @param type
     * @param name
     */
    export(data, type, name = 'export') {
        const promptExport = {
            version: this.configuration.version,
            type: type,
            data: data,
        };

        const serializedObject = JSON.stringify(promptExport, null, 4);
        const blob = new Blob([serializedObject], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const downloadLink = document.createElement('a');
        downloadLink.href = url;

        const dateString = this.getFormattedDate();
        downloadLink.download = `${name}-${dateString}.json`;

        downloadLink.click();

        URL.revokeObjectURL(url);
    }

    /**
     * Imports a json file with prompts and an optional prompt list for the active character
     *
     * @param importData
     */
    import(importData) {
        const mergeKeepNewer = (prompts, newPrompts) => {
            let merged = [...prompts, ...newPrompts];

            let map = new Map();
            for (let obj of merged) {
                map.set(obj.identifier, obj);
            }

            merged = Array.from(map.values());

            return merged;
        };

        const controlObj = {
            version: 1,
            type: '',
            data: {
                prompts: [],
                prompt_order: null,
            },
        };

        if (false === this.validateObject(controlObj, importData)) {
            toastr.warning(t`Could not import prompts. Export failed validation.`);
            return;
        }

        const prompts = mergeKeepNewer(this.serviceSettings.prompts, importData.data.prompts);

        this.setPrompts(prompts);
        this.serviceSettings.prompts.forEach(reconcilePromptOptions);
        this.log('Prompt import succeeded');

        if ('global' === this.configuration.promptOrder.strategy) {
            const promptOrder = this.getPromptOrderForCharacter({ id: this.configuration.promptOrder.dummyId });
            Object.assign(promptOrder, importData.data.prompt_order);
            this.log('Prompt order import succeeded');
        } else if ('character' === this.configuration.promptOrder.strategy) {
            if ('character' === importData.type) {
                const promptOrder = this.getPromptOrderForCharacter(this.activeCharacter);
                Object.assign(promptOrder, importData.data.prompt_order);
                this.log(`Prompt order import for character ${this.activeCharacter.name} succeeded`);
            }
        } else {
            throw new Error('Prompt order strategy not supported.');
        }

        toastr.success(t`Prompt import complete.`);
        this.#lockReplacedRows();
        this.#drawReplacedRows();
        this.saveServiceSettings().then(() => this.render());
    }

    /**
     * Helper function to check whether the structure of object matches controlObj
     *
     * @param controlObj
     * @param object
     * @returns {boolean}
     */
    validateObject(controlObj, object) {
        for (let key in controlObj) {
            if (!Object.hasOwn(object, key)) {
                if (controlObj[key] === null) continue;
                else return false;
            }

            if (typeof controlObj[key] === 'object' && controlObj[key] !== null) {
                if (typeof object[key] !== 'object') return false;
                if (!this.validateObject(controlObj[key], object[key])) return false;
            } else {
                if (typeof object[key] !== typeof controlObj[key]) return false;
            }
        }

        return true;
    }

    /**
     * Get current date as mm/dd/YYYY
     *
     * @returns {`${string}_${string}_${string}`}
     */
    getFormattedDate() {
        const date = new Date();
        let month = String(date.getMonth() + 1);
        let day = String(date.getDate());
        const year = String(date.getFullYear());

        if (month.length < 2) month = '0' + month;
        if (day.length < 2) day = '0' + day;

        return `${month}_${day}_${year}`;
    }

    /**
     * Makes the prompt list draggable and handles swapping of two entries in the list.
     * @typedef {Object} Entry
     * @property {string} identifier
     * @returns {void}
     */
    makeDraggable() {
        $(`#${this.configuration.prefix}prompt_manager_list`).sortable({
            delay: this.configuration.sortableDelay,
            handle: isMobile() ? '.drag-handle' : null,
            items: `.${this.configuration.prefix}prompt_manager_prompt_draggable`,
            update: (event, ui) => {
                const promptOrder = this.getPromptOrderForCharacter(this.activeCharacter);
                const promptListElement = $(`#${this.configuration.prefix}prompt_manager_list`).sortable('toArray', { attribute: 'data-pm-identifier' });
                const idToObjectMap = new Map(promptOrder.map(prompt => [prompt.identifier, prompt]));
                const updatedPromptOrder = promptListElement.map(identifier => idToObjectMap.get(identifier));

                this.removePromptOrderForCharacter(this.activeCharacter);
                this.addPromptOrderForCharacter(this.activeCharacter, updatedPromptOrder);
                // Reordering clones the order entries. Keep the existing controls
                // scoped to their new entries without rebinding or rendering them.
                for (const button of this.listElement?.querySelectorAll('.prompt-manager-toggle-action, .prompt-manager-pin-action, .prompt-manager-option-chip, .prompt-manager-option-more') ?? []) {
                    const scope = button.promptScope;
                    if (scope?.name === this.serviceSettings.preset_settings_openai && scope.character === this.activeCharacter && this.getPromptById(scope.prompt.identifier) === scope.prompt) {
                        scope.entry = this.getPromptOrderEntry(this.activeCharacter, scope.prompt.identifier);
                    }
                }
                this.notifyUpdated('reorder');

                this.log(`Prompt order updated for ${this.activeCharacter.name}.`);

                this.saveServiceSettings();
            },
        });
        this.updateDragLockState();
    }

    updateDragLockState() {
        const locked = Boolean(power_user.prompt_manager_drag_locked);
        const promptList = this.listElement ?? this.containerElement?.querySelector(`#${this.configuration.prefix}prompt_manager_list`);
        const $promptList = $(`#${this.configuration.prefix}prompt_manager_list`);

        if ($promptList.length && $promptList.data('ui-sortable')) {
            $promptList.sortable(locked ? 'disable' : 'enable');
        }

        if (promptList instanceof HTMLElement) {
            promptList.classList.toggle('prompt-manager-drag-locked', locked);
            promptList.classList.toggle('prompt-manager-drag-unlocked', !locked);
        }

        const dragLockButton = this.containerElement?.querySelector(`#${this.configuration.prefix}prompt_manager_drag_lock`);
        if (dragLockButton instanceof HTMLElement) {
            dragLockButton.classList.toggle('toggled', locked);
            dragLockButton.setAttribute('aria-pressed', String(locked));

            const icon = dragLockButton.querySelector('i');
            if (icon instanceof HTMLElement) {
                icon.classList.toggle('fa-lock', locked);
                icon.classList.toggle('fa-unlock', !locked);
            }
        }

        this.log(`Prompt reordering ${locked ? 'locked' : 'unlocked'}.`);
    }

    /**
     * Opens the editor with the same motion as the surrounding drawers.
     * @returns {void}
     */
    showPopup(area = 'edit') {
        this.activePopupArea = area;
        this.syncPopupPlacement();

        const areaElement = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_' + area);
        const popup = this.getPopupElement();

        if (!(areaElement instanceof HTMLElement) || !(popup instanceof HTMLElement)) {
            return;
        }

        ['edit', 'inspect', 'preview'].forEach(areaName => {
            const element = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_' + areaName);
            if (element instanceof HTMLElement) {
                element.style.display = 'none';
            }
        });

        const tabsElement = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_tabs');
        if (tabsElement instanceof HTMLElement) {
            tabsElement.style.display = ['edit', 'preview'].includes(area) ? 'flex' : 'none';
        }

        areaElement.style.display = 'flex';

        setUiVisibility(popup, true, () => {
            popup.style.display = 'block';
            popup.classList.add('openDrawer');
        }, { animate: !this.isDesktopSplitLayout(), edge: 'right' });

        this.syncEditorPaneState();
        this.syncListSelection();
        this.syncPreviewTabState(area);

        if (area === 'preview') {
            this.updatePromptPreview();
        }

        window.requestAnimationFrame(() => {
            if (!popup.classList.contains('openDrawer') || isUiClosing(popup) || this.activePopupArea !== area) return;
            // Neconyan: on desktop the editor sits beside the list and can start or end below the fold, which hides Save.
            if (this.isDesktopSplitLayout()) {
                this.containerElement?.querySelector(`.${this.configuration.prefix}prompt_manager_editor_pane`)?.scrollIntoView({ block: 'nearest' });
            }
            const focusTarget = area === 'edit'
                ? document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_prompt')
                : document.getElementById(this.configuration.prefix + 'prompt_manager_popup_' + area + '_close_button')
                    || document.getElementById(this.configuration.prefix + 'prompt_manager_popup_close_button');

            // Someone who is already in the field keeps their cursor and selection.
            if (focusTarget instanceof HTMLElement && document.activeElement !== focusTarget) {
                focusTarget.focus({ preventScroll: true });

                if (focusTarget instanceof HTMLTextAreaElement) {
                    const length = focusTarget.value.length;
                    focusTarget.setSelectionRange(length, length);
                }
            }
        });

        // Scroll to top of edit form on mobile
        if (!this.isDesktopSplitLayout() && window.matchMedia('(max-width: 768px)').matches) {
            popup.scrollTop = 0;
            const shellScroller = popup.closest('.sb-shell-scroller');
            if (shellScroller) shellScroller.scrollTop = 0;
            window.dispatchEvent(new CustomEvent('sb-mobile-viewport-reset'));
        }
    }

    /**
     * Closes the editor without animating its layout height.
     * @returns {void}
     */
    hidePopup() {
        const popup = this.getPopupElement();

        if (!(popup instanceof HTMLElement)) {
            return;
        }

        setUiVisibility(popup, false, () => {
            popup.style.display = 'none';
            popup.classList.remove('openDrawer');
            this.syncEditorPaneState();
            this.syncListSelection();
            if (!this.isDesktopSplitLayout()) window.dispatchEvent(new CustomEvent('sb-mobile-viewport-reset'));
        }, { animate: !this.isDesktopSplitLayout(), edge: 'right' });
    }

    /**
     * Quick uuid4 implementation
     * @returns {string} A string representation of an uuid4
     */
    getUuidv4() {
        return uuidv4();
    }

    /**
     * Write to console with prefix
     *
     * @param output
     */
    log(output) {
        if (power_user.console_log_prompts) console.log('[PromptManager] ' + output);
    }

    /**
     * Start a profiling task
     *
     * @param identifier
     */
    profileStart(identifier) {
        if (power_user.console_log_prompts) console.time(identifier);
    }

    /**
     * End a profiling task
     *
     * @param identifier
     */
    profileEnd(identifier) {
        if (power_user.console_log_prompts) {
            this.log('Profiling of "' + identifier + '" finished. Result below.');
            console.timeEnd(identifier);
        }
    }
}

/**
 * The names the Reset button writes back for the prompts that have a stored default. They are the app's own captions, so
 * they keep translating. tests/user-name-surfaces.test.js checks that every reset case is listed here.
 */
export const PROMPT_RESET_NAMES = Object.freeze({
    main: 'Main Prompt',
    nsfw: 'Nsfw Prompt',
    jailbreak: 'Jailbreak Prompt',
    enhanceDefinitions: 'Enhance Definitions',
});

/**
 * Whether a prompt's name is one the app wrote (its default name, or the name Reset writes), not one a person chose.
 * A name a person chose is data: the run-time localiser must leave it as written. Bundled presets' own prompts under
 * custom identifiers count as chosen names, as the bundled preset names do.
 * @param {{identifier?: string, name?: string}|null|undefined} prompt
 * @returns {boolean}
 */
export function isBuiltInPromptName(prompt) {
    const identifier = prompt?.identifier;
    if (typeof identifier !== 'string' || !Object.hasOwn(DEFAULT_PROMPT_NAMES, identifier)) return false;
    return prompt.name === DEFAULT_PROMPT_NAMES[identifier] || prompt.name === PROMPT_RESET_NAMES[identifier];
}

/** The attribute that keeps a chosen prompt name from being translated, for HTML built as a string. */
const promptNameMark = prompt => isBuiltInPromptName(prompt) ? '' : ' data-i18n-ignore';

const chatCompletionDefaultPrompts = {
    'prompts': [
        {
            'name': 'Main Prompt',
            'system_prompt': true,
            'role': 'system',
            'content': 'Write {{char}}\'s next reply in a fictional chat between {{charIfNotGroup}} and {{user}}.',
            'identifier': 'main',
        },
        {
            'name': 'Auxiliary Prompt',
            'system_prompt': true,
            'role': 'system',
            'content': '',
            'identifier': 'nsfw',
        },
        {
            'identifier': 'dialogueExamples',
            'name': 'Chat Examples',
            'system_prompt': true,
            'marker': true,
        },
        {
            'name': 'Post-History Instructions',
            'system_prompt': true,
            'role': 'system',
            'content': '',
            'identifier': 'jailbreak',
        },
        {
            'identifier': 'chatHistory',
            'name': 'Chat History',
            'system_prompt': true,
            'marker': true,
        },
        {
            'identifier': 'worldInfoAfter',
            'name': 'World Info (after)',
            'system_prompt': true,
            'marker': true,
        },
        {
            'identifier': 'worldInfoBefore',
            'name': 'World Info (before)',
            'system_prompt': true,
            'marker': true,
        },
        {
            'identifier': 'enhanceDefinitions',
            'role': 'system',
            'name': 'Enhance Definitions',
            'content': 'If you have more knowledge of {{char}}, add to the character\'s lore and personality to enhance them but keep the Character Sheet\'s definitions absolute.',
            'system_prompt': true,
            'marker': false,
        },
        {
            'identifier': 'charDescription',
            'name': 'Char Description',
            'system_prompt': true,
            'marker': true,
        },
        {
            'identifier': 'charPersonality',
            'name': 'Char Personality',
            'system_prompt': true,
            'marker': true,
        },
        {
            'identifier': 'scenario',
            'name': 'Scenario',
            'system_prompt': true,
            'marker': true,
        },
        {
            'identifier': 'personaDescription',
            'name': 'Persona Description',
            'system_prompt': true,
            'marker': true,
        },
    ],
};

/**
 * The default prompts' names by identifier, used by isBuiltInPromptName to recognise names the app wrote.
 */
const DEFAULT_PROMPT_NAMES = Object.freeze(Object.fromEntries(chatCompletionDefaultPrompts.prompts.map(prompt => [prompt.identifier, prompt.name])));

const promptManagerDefaultPromptOrders = {
    'prompt_order': [],
};

const promptManagerDefaultPromptOrder = [
    {
        'identifier': 'main',
        'enabled': true,
    },
    {
        'identifier': 'worldInfoBefore',
        'enabled': true,
    },
    {
        'identifier': 'personaDescription',
        'enabled': true,
    },
    {
        'identifier': 'charDescription',
        'enabled': true,
    },
    {
        'identifier': 'charPersonality',
        'enabled': true,
    },
    {
        'identifier': 'scenario',
        'enabled': true,
    },
    {
        'identifier': 'enhanceDefinitions',
        'enabled': false,
    },
    {
        'identifier': 'nsfw',
        'enabled': true,
    },
    {
        'identifier': 'worldInfoAfter',
        'enabled': true,
    },
    {
        'identifier': 'dialogueExamples',
        'enabled': true,
    },
    {
        'identifier': 'chatHistory',
        'enabled': true,
    },
    {
        'identifier': 'jailbreak',
        'enabled': true,
    },
];

export {
    PromptManager,
    registerPromptManagerMigration,
    chatCompletionDefaultPrompts,
    promptManagerDefaultPromptOrder,
    promptManagerDefaultPromptOrders,
    Prompt,
};
