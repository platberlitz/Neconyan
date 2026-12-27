import { Popup, POPUP_TYPE, POPUP_RESULT } from '../../popup.js';
import { escapeHtml } from '../../utils.js';
import { getCurrentLocale, translate } from '../../i18n.js';
import { formatInterfaceCount } from '../../localization-format.js';
import { shownError } from '../../shown-error.js';
import { foldSearchText } from '../../util/fuzzy-search.js';
import {
    captureAgentSaveGuard,
    DEFAULT_LENGTH_TARGET,
    DEFAULT_TARGET_LANGUAGE,
    getAgentById,
    getAgents,
    getCompanionConfig,
    isCompanionAgent,
    isCompanionPromptExcluded,
    isToolAgent,
    LENGTH_TRIMMER_TEMPLATE_ID,
    MAX_PROMPT_TRANSFORM_CONTEXT_MESSAGES,
    normalizePromptTransformContextMessages,
    normalizeStringIdList,
    saveAgentBatch,
    setCompanionPromptExcluded,
    TRANSLATOR_TEMPLATE_ID,
} from './agent-store.js';
import { getCompanionReferenceIds } from './companion/companion-shared.js';
import { getCompanionHistoryPromptLabel, prepareCompanionHistoryCount } from './companion/companion-quick-controls.js';
import { bindPromptHelp, buildPromptHelpHtml, getPromptHelpText, labelPromptHelpButtons, promptHelpId, setPromptHelpText } from './companion/prompt-help.js';
import { populateConnectionProfileSelect } from './profile-utils.js';

const KEEP = '__ica_keep__';
const OPEN_EDITOR = POPUP_RESULT.CUSTOM1;

// Change only links between the selected companions, including legacy template references.
export function changeSelectedCompanionLinks(agents, field, enabled) {
    const companions = agents.filter(isCompanionAgent);
    const flag = field === 'batchAgentIds' ? 'batch' : 'sendContextToCompanions';
    for (const agent of companions) {
        const peers = companions.filter(peer => peer.id !== agent.id);
        const references = new Set(peers.flatMap(getCompanionReferenceIds));
        const config = getCompanionConfig(agent);
        const links = config[field].filter(id => !references.has(id));
        config[field] = [...new Set([...links, ...(enabled ? peers.map(peer => peer.id) : [])])];
        config[flag] = enabled || (config[flag] && config[field].length > 0);
        agent.companion = config;
    }
}

function addReferenceChecklist(root, agent, field, title, help, onSelect = () => {}, saved = getCompanionConfig(agent)[field]) {
    const selected = new Set(saved);
    const candidates = getAgents().filter(candidate => candidate.id !== agent.id && isCompanionAgent(candidate))
        .sort((a, b) => a.name.localeCompare(b.name));
    const available = new Set(candidates.flatMap(getCompanionReferenceIds));
    const options = candidates.map(candidate => ({
        id: candidate.id, label: candidate.name,
        values: saved.filter(id => getCompanionReferenceIds(candidate).includes(id)),
        checked: getCompanionReferenceIds(candidate).some(id => selected.has(id)),
    })).sort((a, b) => {
        if (a.checked !== b.checked) return a.checked ? -1 : 1;
        return a.label.localeCompare(b.label);
    });
    for (const id of saved.filter(id => !available.has(id))) {
        options.push({ id, label: `Unavailable: ${id}`, values: [id], checked: true });
    }
    const section = $(`<fieldset class="ica--link-list"><legend>${title}</legend><p class="ica--profile-help">${help}</p>
        <label>Find a companion<input type="search" class="text_pole" placeholder="Search names"></label>
        <div class="flex-container flexGap5"><button type="button" class="menu_button" data-select="true">Select shown</button><button type="button" class="menu_button" data-select="false">Clear shown</button></div>
        <div class="ica--link-options"></div><small role="status"></small></fieldset>`);
    const list = section.find('.ica--link-options');
    for (const option of options) {
        const row = $('<label class="checkbox_label ica--link-option"></label>').toggleClass('is-selected', Boolean(option.checked));
        const input = $('<input type="checkbox">').attr('data-link-field', field).val(option.id).prop('checked', option.checked);
        input.data('referenceValues', option.values.length ? option.values : [option.id]);
        row.append(input, $('<span>').text(option.label));
        list.append(row);
    }
    const update = () => {
        list.children().each((_, row) => {
            const input = row.querySelector('input[type="checkbox"]');
            row.classList.toggle('is-selected', Boolean(input?.checked));
        });
        section.find('[role="status"]').text(`${list.find('input:checked').length} selected`);
    };
    const rows = list.children().toArray().map(row => ({ row, text: foldSearchText(row.textContent) }));
    section.find('input[type="search"]').on('input', function () {
        const query = foldSearchText(this.value);
        // A class, not the hidden attribute: Chrome restyles the whole dialog for every hidden change because :has() rules watch it.
        for (const { row, text } of rows) {
            const filtered = !text.includes(query);
            if (row.classList.contains('displayNone') !== filtered) row.classList.toggle('displayNone', filtered);
        }
    });
    section.find('[data-select]').on('click', function () {
        const shown = list.children().filter((_, row) => !row.classList.contains('displayNone')).find('input');
        const checked = this.dataset.select === 'true';
        shown.prop('checked', checked);
        if (checked && shown.length) onSelect();
        update();
    });
    list.on('change', 'input', function () {
        if (this.checked) onSelect();
        update();
    });
    update();
    if (!options.length) section.find('[role="status"]').text('No other companions yet.');
    root.append(section);
    return section;
}

export async function openAgentQuickSettings(ids, { view = 'settings', lockAgent, onSaved, summary = '', onOpenEditor = null } = {}) {
    const companionOutputs = view === 'companion-outputs';
    const agents = [...new Set(ids)].map(getAgentById).filter(agent => agent && (!companionOutputs
        || (!isCompanionAgent(agent) && !isToolAgent(agent) && ['post', 'both'].includes(agent.phase))));
    if (companionOutputs && !agents.length) {
        toastr.warning('Only after-reply agents that change the prompt or reply can change companion notes.');
        return false;
    }
    if (!agents.length) return;
    let isCurrent = captureAgentSaveGuard(agents.map(agent => agent.id));
    const accountIsCurrent = captureAgentSaveGuard();
    const bulk = agents.length > 1;
    const companions = agents.filter(isCompanionAgent);
    const first = agents[0];
    const config = getCompanionConfig(companions[0]);
    const title = companionOutputs ? 'On Companions' : view === 'connections' ? 'Batch & connect' : 'Quick settings';
    const canOpenEditor = !companionOutputs && !bulk && typeof onOpenEditor === 'function';
    const root = $(`<div class="ica--quick-settings"><h3>${title}</h3><p data-selection></p><p class="ica--quick-summary" hidden></p><p role="alert" hidden></p></div>`);
    root.find('[data-selection]').text(bulk ? [
        formatInterfaceCount('ica_selected_agents', agents.length, { translate, getCurrentLocale }),
        formatInterfaceCount('ica_selected_companions', companions.length, { translate, getCurrentLocale }),
    ].join(' · ') : first.name);
    if (!companionOutputs && !bulk && summary) root.find('.ica--quick-summary').text(summary).attr('data-i18n-ignore', '').prop('hidden', false);
    const fields = [];
    const readFieldValue = field => field.read?.() ?? (field.checkbox ? Boolean(field.input.checked) : field.input.value);
    const addSelect = (section, key, label, options, value, companion = false) => {
        const row = $('<label></label>').text(label);
        const select = $('<select class="text_pole"></select>').attr('aria-label', label);
        if (bulk) select.append($('<option>').val(KEEP).text('Leave unchanged'));
        for (const [id, text] of options) select.append($('<option>').val(String(id)).text(text));
        select.val(bulk ? KEEP : String(value));
        row.append(select);
        section.append(row);
        fields.push({ input: select[0], key, companion, initial: select.val() });
        return select;
    };
    const addNumber = (section, key, label, value, min, max, companion = false) => {
        const input = $('<input type="number" class="text_pole" step="1">').attr({ min, ...(max ? { max } : {}), placeholder: bulk ? 'Leave unchanged' : '' }).val(bulk ? '' : value);
        section.append($('<label>').append($('<span>').text(label), input));
        fields.push({ input: input[0], key, companion, initial: input.val(), number: true });
    };
    const addCheckbox = (section, key, label, value, companion = false) => {
        const input = $('<input type="checkbox">').prop('checked', Boolean(value));
        const row = $('<label class="checkbox_label ica--quick-checkbox"></label>').append(input, $('<span>').text(label));
        section.append(row);
        fields.push({ input: input[0], key, companion, checkbox: true, initial: Boolean(value) });
        return input;
    };
    const addSection = label => {
        const section = $('<fieldset class="ica--quick-fields"></fieldset>').append($('<legend>').text(label));
        root.append(section);
        return section;
    };
    const yesNo = [[true, 'Yes'], [false, 'No']];
    const addToggle = (section, key, label, value, companion = false) => (bulk
        ? addSelect(section, key, label, yesNo, value, companion)
        : addCheckbox(section, key, label, value, companion));
    /** Puts a field and the button that explains it on one line. */
    const withPromptHelp = (row, label, key, text, { stacked = false, agent = first } = {}) => {
        const line = $(`<div class="ica--prompt-line${stacked ? ' ica--prompt-line--stack' : ''}"></div>`);
        row.after(line);
        line.append(row, buildPromptHelpHtml({
            label: translate(label),
            text: text ?? getPromptHelpText(key, agent),
            id: promptHelpId('quick-settings', agent?.id, key),
        }));
        return line;
    };
    let exclusion;
    const initiallyExcluded = !bulk && companions.length > 0 && isCompanionPromptExcluded(first.id);
    if (view === 'settings' && companions.length) {
        const history = addSection('Sent to the main chat model');
        history.append($('<p class="ica--profile-help">').text('This is the model that writes your replies. To share notes with other companions, use Connections.'));
        let paused;
        let pausedLine;
        if (!bulk) {
            exclusion = $('<input type="checkbox" name="companionExcludePrompt">').prop('checked', initiallyExcluded);
            const exclusionLabel = 'Send nothing to the main chat model';
            const exclusionHelp = withPromptHelp(
                $('<label class="checkbox_label ica--quick-checkbox">').append(exclusion, $('<span>').text(exclusionLabel)).appendTo(history),
                exclusionLabel, 'exclude');
            exclusion.attr('aria-describedby', exclusionHelp.find('.ica--prompt-help-tip').attr('id'));
            paused = $('<p class="ica--profile-help">Nothing is sent to the main chat model</p>').appendTo(history);
            pausedLine = withPromptHelp(paused, 'Nothing is sent to the main chat model', 'paused');
        }
        const firstHistoryField = fields.length;
        const historyLabel = bulk ? 'Send note history' : getCompanionHistoryPromptLabel(first.category);
        addToggle(history, 'includeInChatHistory', historyLabel, config.includeInChatHistory, true);
        withPromptHelp($(fields.at(-1).input).parent(), historyLabel, 'history');
        if (!bulk) {
            addToggle(history, 'enabled', 'Send the newest notes', config.feedback.enabled, 'feedback');
            withPromptHelp($(fields.at(-1).input).parent(), 'Send the newest notes', 'feedback');
            addNumber(history, 'depth', 'How many newest notes', config.feedback.depth, 1, 10, 'feedback');
            withPromptHelp($(fields.at(-1).input).parent(), 'How many newest notes', 'feedbackDepth', null, { stacked: true });
        }
        const all = addToggle(history, 'includeAllChatHistory', 'Send the whole history', config.includeAllChatHistory, true);
        withPromptHelp(all.parent(), 'Send the whole history', 'all');
        addNumber(history, 'chatHistoryDepth', 'How many history notes', config.chatHistoryDepth, 1, null, true);
        const countField = fields.at(-1);
        let historyCount;
        if (!bulk) {
            const count = $(countField.input).attr('placeholder', 'All');
            const latest = $('<span aria-hidden="true" hidden> · <span>Latest</span></span>').appendTo(count.prev());
            historyCount = prepareCompanionHistoryCount(count[0], all[0], latest[0]);
            countField.read = historyCount.read;
        }
        withPromptHelp($(countField.input).parent(), 'How many history notes', 'historyCount', null, { stacked: true });
        const placement = addSelect(history, 'chatHistoryPlacement', 'Where history notes go', [['latest', 'Newest reply'], ['source', 'Each note\'s own reply'], ['block', 'One labelled block']], config.chatHistoryPlacement, true);
        const placementOptions = { block: config.chatHistoryPlacement === 'block' };
        const placementHelp = withPromptHelp(placement.parent(), 'Where history notes go', 'placement', getPromptHelpText('placement', first, placementOptions), { stacked: true });
        const placementTip = placementHelp.find('.ica--prompt-help-tip')[0];
        placement.on('change', () => {
            placementOptions.block = placement.val() === 'block';
            setPromptHelpText(placementTip, getPromptHelpText('placement', first, placementOptions));
        });
        addNumber(history, 'chatHistoryInsertDepth', 'Block depth', config.chatHistoryInsertDepth ?? '', 0, 99, true);
        fields.at(-1).nullable = true;
        withPromptHelp($(fields.at(-1).input).parent(), 'Block depth', 'insertDepth', null, { stacked: true });
        addToggle(history, 'keepInChatHistoryWhenHostHidden', 'Send notes from hidden replies', config.keepInChatHistoryWhenHostHidden, true);
        withPromptHelp($(fields.at(-1).input).parent(), 'Send notes from hidden replies', 'hiddenHost');
        if (!bulk) {
            const promptFields = fields.slice(firstHistoryField);
            const updatePromptControls = () => {
                const excluded = exclusion.prop('checked');
                // The whole line goes, so the button that explains it leaves with the text.
                pausedLine.prop('hidden', !excluded);
                for (const { input } of promptFields) input.disabled = excluded;
                countField.input.disabled ||= all.prop('checked');
                historyCount.sync();
            };
            history.on('change', updatePromptControls);
            updatePromptControls();
        }
        labelPromptHelpButtons(root[0]);
        bindPromptHelp(root[0]);
    }
    let outputTargets;
    if (companionOutputs) {
        root.find('[data-selection]').text(bulk ? formatInterfaceCount('ica_selected_after_reply', agents.length, { translate, getCurrentLocale }) : first.name);
        root.append('<p class="ica--profile-help">Run these agents automatically on companion notes before they are saved. Agents must be switched on and configured to rewrite or add text, or apply Agent Regex.</p>');
        const targets = addSection('Companions to change');
        outputTargets = $('<select class="text_pole" aria-label="Companions to change"></select>');
        outputTargets.append($('<option>').val(KEEP).text('Keep each agent’s choices'));
        outputTargets.append($('<option>').val('chosen').text('Chosen companions'));
        outputTargets.append($('<option>').val('all').text('All companions'));
        targets.append(outputTargets);
        const saved = normalizeStringIdList(agents.flatMap(agent => normalizeStringIdList(agent.conditions?.companionOutputTargetAgentIds)));
        const checklist = addReferenceChecklist(root, first, 'companionOutputTargetAgentIds', 'Chosen companions',
            'The same choices replace the companion targets for every selected after-reply agent.', () => {}, saved);
        const help = $('<p class="ica--profile-help">').text('Keep each agent’s saved targets; an empty saved list means all companions.');
        targets.append(help);
        const updateTargets = () => {
            checklist.toggleClass('displayNone', outputTargets.val() !== 'chosen');
            help.text(outputTargets.val() === 'all' ? 'Includes companions added later.'
                : outputTargets.val() === 'chosen' ? 'Pick at least one companion below.'
                    : 'Keep each agent’s saved targets; an empty saved list means all companions.');
        };
        outputTargets.on('change', updateTargets);
        updateTargets();
    } else if (view === 'settings') {
        const connection = addSection('Connection & timing');
        const profile = addSelect(connection, 'connectionProfile', 'Connection profile', [], first.connectionProfile);
        populateConnectionProfileSelect(profile[0], { selectedValue: first.connectionProfile, emptyLabel: 'Use default connection' });
        if (bulk) profile.prepend($('<option>').val(KEEP).text('Leave unchanged')).val(KEEP);
        fields.at(-1).initial = profile.val();
        const model = $('<input class="text_pole" type="text" placeholder="Use the connection\'s model">').val(bulk ? '' : first.modelOverride);
        connection.append($('<label>').text('Model override').append(model));
        const modelField = { input: model[0], key: 'modelOverride', initial: model.val() };
        if (bulk) {
            const apply = $('<input type="checkbox">');
            connection.append($('<label class="checkbox_label">').append(apply, $('<span>').text('Set model for selected agents (blank uses the connection’s model)')));
            model.prop('disabled', true);
            apply.on('change', () => model.prop('disabled', !apply.prop('checked')));
            modelField.apply = apply[0];
        }
        fields.push(modelField);
        addSelect(connection, 'phase', 'Run timing', [['pre', 'Before reply'], ['post', 'After reply'], ['both', 'Before and after']], first.phase);
        if (!bulk) addNumber(connection, 'order', 'Order', first.injection.order, 0, 999);
        if (!bulk && !companions.length && first.postProcess?.promptTransformEnabled) {
            const rewrite = addSection('Reply rewrite');
            if (String(first.sourceTemplateId ?? '').trim() === LENGTH_TRIMMER_TEMPLATE_ID) {
                const lengthTarget = typeof first.settings?.lengthTarget === 'string' ? first.settings.lengthTarget : DEFAULT_LENGTH_TARGET;
                const input = $('<input type="text" class="text_pole" maxlength="200">').attr('placeholder', DEFAULT_LENGTH_TARGET).val(lengthTarget);
                rewrite.append($('<label>').text('Target length').append(input));
                fields.push({ input: input[0], key: 'lengthTarget', setting: true, fallback: DEFAULT_LENGTH_TARGET, initial: input.val() });
                rewrite.append('<p class="ica--profile-help">Plain words work: ‘About 300 words’, ‘Two short paragraphs’, ‘Under 150 words’.</p>');
            }
            if (String(first.sourceTemplateId ?? '').trim() === TRANSLATOR_TEMPLATE_ID) {
                const targetLanguage = typeof first.settings?.targetLanguage === 'string' ? first.settings.targetLanguage : DEFAULT_TARGET_LANGUAGE;
                const input = $('<input type="text" class="text_pole" maxlength="200">').attr('placeholder', DEFAULT_TARGET_LANGUAGE).val(targetLanguage);
                rewrite.append($('<label>').text('Translate into').append(input));
                fields.push({ input: input[0], key: 'targetLanguage', setting: true, fallback: DEFAULT_TARGET_LANGUAGE, initial: input.val() });
                rewrite.append('<p class="ica--profile-help">Name the language, and a variety or register if it matters: ‘Japanese’, ‘Brazilian Portuguese’, ‘Casual French’. It runs after every other rewrite.</p>');
            }
            addNumber(rewrite, 'promptTransformContextMessages', 'Recent messages to read', normalizePromptTransformContextMessages(first.postProcess.promptTransformContextMessages), 0, MAX_PROMPT_TRANSFORM_CONTEXT_MESSAGES);
            fields.at(-1).postProcess = true;
            addToggle(rewrite, 'promptTransformSkipUserMessages', 'Skip user messages', Boolean(first.postProcess.promptTransformSkipUserMessages));
            fields.at(-1).postProcess = true;
            rewrite.append('<p class="ica--profile-help">Earlier chat messages this rewrite can read, so it can catch repeats and slips. They are never changed. 0 sends the reply alone.</p>');
            rewrite.append('<p class="ica--profile-help">Skip user messages counts replies only.</p>');
        }
        if (companions.length) {
            const behaviour = addSection('How it runs');
            addSelect(behaviour, 'trigger', 'Run companion', [['auto', 'Automatically after replies'], ['manual', 'Only when I run it']], config.trigger, true);
            addSelect(behaviour, 'displayMode', 'Show notes', [['panel', 'Companion panel'], ['card', 'Under replies'], ['hidden', 'Hidden']], config.displayMode, true);
            addNumber(behaviour, 'contextMessages', 'Chat messages to read', config.contextMessages, 1, null, true);
            addToggle(behaviour, 'skipUserMessages', 'Skip user messages', Boolean(config.skipUserMessages), true);
            addNumber(behaviour, 'historyDepth', 'Previous notes to read', config.historyDepth, 1, 10, true);
            addNumber(behaviour, 'maxTokens', 'Maximum output tokens', config.maxTokens, 16, 64000, true);
        }
    } else if (bulk) {
        const links = addSection('Connect selected companions');
        addSelect(links, 'batchAgentIds', 'Batch in one request', [[true, 'Batch selected companions'], [false, 'Remove batches between selected companions']], false, true);
        addSelect(links, 'contextRecipientAgentIds', 'Share latest notes', [[true, 'Share between selected companions'], [false, 'Stop sharing between selected companions']], false, true);
        links.append('<p class="ica--profile-help">Connections are added in both directions. Other connections stay as they are. Sharing uses the latest completed notes; it does not wait for a new note.</p>');
    } else if (companions.length) {
        const switches = addSection('Companion connections');
        const batch = addToggle(switches, 'batch', 'Share one request with linked companions', config.batch, true);
        const send = addToggle(switches, 'sendContextToCompanions', 'Send latest notes to other companions', config.sendContextToCompanions, true);
        addToggle(switches, 'waitForDependencies', 'Wait for linked companions', config.waitForDependencies, true);
        addReferenceChecklist(root, first, 'batchAgentIds', 'Shares one request with', 'Choosing companions turns batching on. You can pause it above without clearing this list.', () => batch.prop('checked', true));
        addReferenceChecklist(root, first, 'contextRecipientAgentIds', 'Sends notes to', 'Choosing companions turns note sharing on. Each receives this agent\'s latest completed note.', () => send.prop('checked', true));
        addReferenceChecklist(root, first, 'dependencies', 'Runs after', 'Read these companions\' notes and re-run when they update. Turn on waiting to let scheduled companions finish first.');
    }
    if (view === 'connections') root.append('<p class="ica--profile-help">Only companions with matching connections, models and context can share a request. Others run separately. Companions must be enabled and scheduled to run.</p>');
    let saving = false;
    let savedChanges = false;
    let savedAgentEdits = false;
    const result = await new Popup(root, POPUP_TYPE.TEXT, '', {
        okButton: 'Save changes', cancelButton: 'Cancel', allowVerticalScrolling: true,
        customButtons: canOpenEditor ? [{
            text: 'Open full editor',
            tooltip: 'Keeps any changes made here, then opens every setting for this agent',
            icon: 'fa-pen-to-square',
            classes: ['ica--quick-open-editor'],
            result: OPEN_EDITOR,
        }] : null,
        onOpen: popup => {
            popup.dlg.setAttribute('aria-label', title);
            for (const button of [popup.okButton, popup.cancelButton]) {
                button.setAttribute('role', 'button');
                button.tabIndex = 0;
            }
            root.find('select, input').first().trigger('focus');
        },
        onClosing: async popup => {
            if (saving) return false;
            if (popup.result !== POPUP_RESULT.AFFIRMATIVE && popup.result !== OPEN_EDITOR) return true;
            const invalid = root.find('input').toArray().find(input => !input.checkValidity());
            if (invalid) { invalid.reportValidity(); return false; }
            if (!isCurrent()) {
                root.find('[role="alert"]').text('These agents changed. Cancel and reopen settings.').prop('hidden', false);
                return false;
            }
            const chosenTargets = companionOutputs ? normalizeStringIdList(root.find('input[data-link-field="companionOutputTargetAgentIds"]:checked')
                .toArray().map(input => input.value)) : [];
            if (companionOutputs && outputTargets.val() === 'chosen' && !chosenTargets.length) {
                root.find('[role="alert"]').text('Choose at least one companion, or select All companions.').prop('hidden', false);
                return false;
            }
            const controls = root.find('input, select, button').toArray();
            const disabled = controls.map(control => control.disabled);
            saving = true;
            controls.forEach(control => { control.disabled = true; });
            try {
                const drafts = agents.map(agent => structuredClone(agent));
                if (companionOutputs) {
                    for (const draft of drafts) {
                        draft.conditions ??= {};
                        draft.conditions.runOnCompanionOutputs = true;
                        if (outputTargets.val() !== KEEP) {
                            draft.conditions.companionOutputTargetAgentIds = outputTargets.val() === 'all' ? [] : [...chosenTargets];
                        }
                    }
                }
                for (const field of fields) {
                    let value = readFieldValue(field);
                    if (field.apply ? !field.apply.checked : value === field.initial || value === KEEP || (field.number && value === '' && (!field.nullable || bulk))) continue;
                    if (field.number) value = value === '' ? null : Number(value);
                    if (field.companion && ['batchAgentIds', 'contextRecipientAgentIds'].includes(field.key)) {
                        changeSelectedCompanionLinks(drafts, field.key, value === 'true');
                        continue;
                    }
                    for (const draft of drafts) {
                        if (field.companion) {
                            if (!isCompanionAgent(draft)) continue;
                            draft.companion = getCompanionConfig(draft);
                            const target = field.companion === 'feedback' ? draft.companion.feedback : draft.companion;
                            target[field.key] = field.checkbox ? value : (['true', 'false'].includes(value) ? value === 'true' : value);
                            if (field.key === 'chatHistoryInsertDepth' && value !== null) {
                                draft.companion.chatHistoryPlacement = 'block';
                                draft.companion.includeInChatHistory = true;
                            }
                        } else if (field.key === 'order') draft.injection = { ...draft.injection, order: value };
                        else if (field.postProcess) draft.postProcess = { ...draft.postProcess, [field.key]: field.number ? normalizePromptTransformContextMessages(value) : (field.checkbox ? value : value === 'true') };
                        else if (field.setting) draft.settings = { ...draft.settings, [field.key]: String(value).trim() || field.fallback };
                        else draft[field.key] = value;
                    }
                }
                if (!bulk && view === 'connections' && companions.length) {
                    const draft = drafts[0];
                    const current = getCompanionConfig(draft);
                    for (const field of ['batchAgentIds', 'contextRecipientAgentIds', 'dependencies']) {
                        const selected = new Set(root.find(`input[data-link-field="${field}"]:checked`).toArray()
                            .flatMap(input => $(input).data('referenceValues')));
                        const next = [...new Set([...current[field].filter(id => selected.has(id)), ...selected])];
                        if (JSON.stringify(next) !== JSON.stringify(current[field])) {
                            draft.companion = { ...current, ...draft.companion, [field]: next };
                        }
                    }
                }
                const changes = drafts.filter((draft, index) => JSON.stringify(draft) !== JSON.stringify(agents[index]));
                if (changes.length) {
                    changes.forEach(draft => lockAgent?.(draft));
                    await saveAgentBatch(changes, title);
                    savedChanges = savedAgentEdits = true;
                    isCurrent = captureAgentSaveGuard(agents.map(agent => agent.id));
                    for (let i = 0; i < agents.length; i++) agents[i] = getAgentById(agents[i].id);
                    for (const field of fields) {
                        field.initial = readFieldValue(field);
                    }
                    await onSaved?.(changes.map(agent => agent.id));
                }
                if (exclusion && exclusion.prop('checked') !== initiallyExcluded) {
                    if (await setCompanionPromptExcluded(first.id, exclusion.prop('checked'), { isCurrent: accountIsCurrent })) {
                        savedChanges = true;
                        await onSaved?.([]);
                    }
                }
                return true;
            } catch (error) {
                const message = shownError(error);
                root.find('[role="alert"]').text(savedAgentEdits ? `Agent changes were saved. ${message}` : message).prop('hidden', false);
                return false;
            } finally {
                saving = false;
                controls.forEach((control, index) => { control.disabled = disabled[index]; });
            }
        },
    }).show();
    if ((result === POPUP_RESULT.AFFIRMATIVE || result === OPEN_EDITOR) && savedChanges) {
        toastr.success(escapeHtml(companionOutputs ? 'Companion targets saved.' : bulk ? 'Quick settings saved.' : `Settings saved for ${first.name}.`));
    }
    if (result === OPEN_EDITOR) await onOpenEditor(first.id);
    return result === POPUP_RESULT.AFFIRMATIVE;
}
