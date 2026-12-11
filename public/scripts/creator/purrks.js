import {
    MAX_PURRKS_PER_CARD,
    PURRKS_EXTENSION_KEY,
    PURRK_MODES,
    PURRK_PLACEMENTS,
    PURRK_ROLES,
    normalizeCharacterPurrks,
    normalizePurrkItem,
    ensureUniquePurrkId,
    extractHeuristicPurrksFromCard,
    convertOrbFragmentsToPurrks,
    buildAiPurrksGenerationMessages,
    parseAiGeneratedPurrksResponse,
} from '../purrks/model.js';
import { translate, rendered } from './captions.js';
import { formatInterfaceCount, formatLocaleSlots } from '../localization-format.js';
import { purrkDepthCaption, purrkDisplayLabel } from '../purrks/captions.js';
import { requestCreatorReply } from './assistant.js';
import { button, commitTextInput, element, expandButton } from './fields.js';
import { withCreatorTextEdit, creatorAssistantLorebooks, creatorLorebookNote } from './model.js';
import { CREATOR_AGENT_LORE_BUDGET } from './agent-processing.js';
import { uiText } from '../ui-text.js';

const MODE_LABELS = Object.freeze({
    always: 'Always active',
    manual: 'Manual switch',
    keyword: 'Keyword trigger',
    scene: 'Scene AI director',
});

const PLACEMENT_LABELS = Object.freeze({
    depth: '@ Depth in chat',
    system: 'System prompt',
    post_history: 'After chat history',
    description: 'Character description',
});

function getDraftPurrks(draft) {
    const ext = draft?.card?.data?.extensions ?? {};
    return normalizeCharacterPurrks(ext[PURRKS_EXTENSION_KEY] ?? {});
}

function writeDraftPurrks(next, purrks) {
    next.card.data.extensions ??= {};
    next.card.data.extensions[PURRKS_EXTENSION_KEY] = normalizeCharacterPurrks(purrks);
}

/**
 * Appends candidate Purrks to a draft config, skipping prompts already on the card and stopping at the card limit.
 * @returns {number} How many items were added.
 */
function appendPurrks(current, candidates, { source = '', dedupePrompts = false } = {}) {
    const usedIds = new Set(current.items.map(item => item.id));
    const existingPrompts = new Set(current.items.map(item => String(item.prompt || '').trim().toLowerCase()));
    let added = 0;
    for (const candidate of candidates) {
        if (current.items.length >= MAX_PURRKS_PER_CARD) break;
        const key = String(candidate.prompt || '').trim().toLowerCase();
        if (dedupePrompts && (!key || existingPrompts.has(key))) continue;
        const id = ensureUniquePurrkId(candidate.id || candidate.label, usedIds);
        current.items.push({ ...candidate, id, ...(source ? { source } : {}) });
        if (key) existingPrompts.add(key);
        added += 1;
    }
    return added;
}

let fieldIds = 0;

function field(labelText, control, { expand = false } = {}) {
    if (!expand) {
        const wrapper = element('label', 'neconyan-purrk-field');
        wrapper.append(element('span', '', labelText), control);
        return wrapper;
    }
    // The expand button sits beside the label, not inside it, so the control keeps its own name.
    const wrapper = element('div', 'neconyan-purrk-field');
    const heading = element('div', 'neconyan-purrk-field-heading');
    const label = element('label');
    control.id ||= `neconyan-purrk-field-${++fieldIds}`;
    label.htmlFor = control.id;
    label.append(element('span', '', labelText));
    heading.append(label, expandButton(control, labelText));
    wrapper.append(heading, control);
    return wrapper;
}

function selectControl(options, value) {
    const select = element('select', 'text_pole');
    for (const [optionValue, optionLabel] of options) {
        const option = element('option', '', optionLabel);
        option.value = optionValue;
        option.selected = optionValue === value;
        select.append(option);
    }
    return select;
}

export function renderCreatorPurrks(workspace, main) {
    const purrks = getDraftPurrks(workspace.session.draft);
    const expandedIds = workspace._expandedPurrkIds instanceof Set
        ? workspace._expandedPurrkIds
        : (workspace._expandedPurrkIds = new Set());
    const atLimit = purrks.items.length >= MAX_PURRKS_PER_CARD;

    const section = element('section', 'creator-purrks-section');
    section.setAttribute('aria-label', 'Purrks');
    section.dataset.testid = 'creator-purrks-section';

    const header = element('div', 'neconyan-purrks-header');
    const titleGroup = element('div', 'neconyan-purrks-title-group');
    const title = element('div', 'neconyan-purrks-title');
    const icon = element('i', 'fa-solid fa-paw');
    icon.setAttribute('aria-hidden', 'true');
    title.append(icon, document.createTextNode(' Purrks'));
    const countBadge = element('span', 'neconyan-purrks-count-badge', String(purrks.items.length));
    countBadge.setAttribute('aria-label', formatInterfaceCount('catelier_purrks', purrks.items.length, globalThis.SillyTavern?.getContext?.()));
    titleGroup.append(title, countBadge);

    const toolbar = element('div', 'neconyan-purrks-toolbar');
    const addBtn = button('+ Add Purrk', () => {
        let newId = '';
        workspace.edit(next => {
            const current = getDraftPurrks(next);
            if (current.items.length >= MAX_PURRKS_PER_CARD) return;
            const usedIds = new Set(current.items.map(item => item.id));
            newId = ensureUniquePurrkId(`purrk-${current.items.length + 1}`, usedIds);
            current.items.push(normalizePurrkItem({
                id: newId,
                label: 'New Purrk',
                enabled: true,
                mode: 'manual',
                placement: 'depth',
                depth: 4,
                role: 'system',
                prompt: '',
                source: 'user',
            }, new Set(), current.items.length));
            writeDraftPurrks(next, current);
        }, false);
        if (newId) expandedIds.add(newId);
        workspace.render();
    });
    addBtn.disabled = atLimit;

    const extractBtn = button('Extract from card', () => {
        const draft = workspace.session.draft;
        const orbItems = convertOrbFragmentsToPurrks(draft.card?.data?.extensions?.orb?.fragments);
        const heuristicItems = extractHeuristicPurrksFromCard(draft.card);
        const candidateItems = [...orbItems, ...heuristicItems];
        if (!candidateItems.length) {
            workspace.status('No structured sections, conditional triggers or Orb fragments were found to extract.', true);
            return;
        }
        let added = 0;
        const changed = workspace.edit(next => {
            const current = getDraftPurrks(next);
            added = appendPurrks(current, candidateItems, { dedupePrompts: true });
            writeDraftPurrks(next, current);
        }, true);
        if (!changed) return;
        workspace.status(added
            ? (added === 1
                ? `Extracted ${added} Purrk from the card. Extracted Purrks start switched off; turn on the ones you want.`
                : `Extracted ${added} Purrks from the card. Extracted Purrks start switched off; turn on the ones you want.`)
            : 'Nothing new to extract: those Purrks are already on this card, or it has reached the limit.');
    });
    extractBtn.disabled = atLimit;

    const aiGenerateBtn = button('Generate Purrks with AI', () => workspace.run(async () => {
        const draft = structuredClone(workspace.session.draft);
        const referenceBooks = await (await import('./reference-lore.js')).prepareCreatorReferenceLore(workspace, draft);
        const lorebooks = creatorAssistantLorebooks(draft, { referenceBooks, loreBudget: CREATOR_AGENT_LORE_BUDGET, focus: 'character traits, mannerisms, habits and scenes' });
        const messages = buildAiPurrksGenerationMessages(draft.card, { lorebooks, lorebookNote: creatorLorebookNote(lorebooks) });
        const rawReply = await requestCreatorReply(workspace, draft, messages, { referenceBooks, focus: 'Design Purrks for this character card.' });
        if (workspace.session.draft.id !== draft.id) throw new Error(uiText('The open draft changed. No Purrks were applied.'));
        const generated = parseAiGeneratedPurrksResponse(rawReply);
        if (!generated.length) throw new Error('The reply had no usable Purrks. Nothing was applied.');
        let added = 0;
        const changed = workspace.edit(next => {
            const current = getDraftPurrks(next);
            added = appendPurrks(current, generated, { source: 'ai' });
            writeDraftPurrks(next, current);
        }, true);
        if (!changed) return;
        workspace.status(added
            ? (added === 1
                ? `Added ${added} AI-generated Purrk to the draft. Undo removes them.`
                : `Added ${added} AI-generated Purrks to the draft. Undo removes them.`)
            : `This card already has ${MAX_PURRKS_PER_CARD} Purrks, so nothing was added.`);
    }).finally(() => workspace.render()), true);
    aiGenerateBtn.disabled = atLimit || Boolean(workspace.busy);

    toolbar.append(aiGenerateBtn, extractBtn, addBtn);
    header.append(titleGroup, toolbar);

    const subtitle = element(
        'p',
        'neconyan-purrks-subtitle',
        'Switchable character prompts: traits, moods, keyword triggers and Scene AI directives saved with this card.',
    );

    const list = element('div', 'neconyan-purrks-list');
    if (!purrks.items.length) {
        list.append(element(
            'div',
            'neconyan-purrks-empty',
            'No Purrks yet. Use \'Generate Purrks with AI\', \'Extract from card\' or \'+ Add Purrk\' to add switchable traits and scene directives.',
        ));
    } else {
        for (const [index, item] of purrks.items.entries()) {
            list.append(renderCreatorPurrkCard(workspace, item, index, expandedIds));
        }
    }

    section.append(header, subtitle, list);
    main.append(section);
}

function renderCreatorPurrkCard(workspace, item, index, expandedIds) {
    const itemId = item.id;
    const isExpanded = expandedIds.has(itemId);

    const updateItem = (mutator, redraw = false) => workspace.edit(next => {
        const current = getDraftPurrks(next);
        const position = current.items.findIndex(entry => entry.id === itemId);
        if (position < 0) return;
        const target = { ...current.items[position] };
        mutator(target);
        const normalized = normalizePurrkItem(target, new Set(), position);
        if (normalized) current.items[position] = { ...normalized, id: itemId };
        writeDraftPurrks(next, current);
    }, redraw);
    const savedItem = () => getDraftPurrks(workspace.session.draft).items.find(entry => entry.id === itemId);

    // Fields save as you type. The draft keeps Purrk text trimmed and keywords parsed, so a redraw mid-typing
    // (an AI run finishing, say) shows the text as typed while it still matches what was saved.
    const typedField = (input, prop, shown, commit) => {
        const key = `${workspace.session.draft?.id}:${itemId}:${prop}`;
        const typed = workspace._typedPurrkText;
        input.value = typed?.key === key && typed.shown === shown(item) ? typed.text : shown(item);
        input.id = `neconyan-purrk-field-${++fieldIds}`;
        commitTextInput(input, value => {
            const changed = commit(value);
            const saved = savedItem();
            if (changed !== false && saved) workspace._typedPurrkText = { key, text: value, shown: shown(saved) };
            return changed;
        });
        return key;
    };
    // Number fields save each complete value and leave a blank or partial one alone until the field is left,
    // which then settles it as before: blank counts as 0 and out-of-range values are clamped.
    const numberField = (input, prop, shown, onSaved = () => {}) => {
        const key = typedField(input, prop, shown, value => {
            if (value === '' || input.validity.badInput) return true;
            const changed = updateItem(target => { target[prop] = Number(value); });
            onSaved();
            return changed;
        });
        const settle = () => {
            if (input.value !== shown(savedItem() ?? item)) {
                withCreatorTextEdit(input.id, () => updateItem(target => { target[prop] = Number(input.value); }));
            }
            const saved = savedItem();
            if (!saved) return;
            if (workspace._typedPurrkText?.key === key) workspace._typedPurrkText = null;
            if (input.value !== shown(saved)) input.value = shown(saved);
            onSaved();
        };
        input.addEventListener('change', settle);
        // A field redrawn while blank fires no change when left, so leaving it settles it too
        // (switching to another app keeps it focused and leaves it alone).
        input.addEventListener('blur', () => { if (document.activeElement !== input) settle(); });
    };

    const toggleExpanded = () => {
        if (expandedIds.has(itemId)) expandedIds.delete(itemId);
        else expandedIds.add(itemId);
        workspace.render();
    };

    const card = element('div', 'neconyan-purrk-card');
    card.dataset.purrkId = itemId;
    card.dataset.enabled = String(Boolean(item.enabled));

    const row = element('div', 'neconyan-purrk-row');
    const mainCol = element('div', 'neconyan-purrk-main');

    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.className = 'neconyan-purrk-toggle';
    toggle.checked = Boolean(item.enabled);
    rendered(toggle);
    toggle.addEventListener('change', () => {
        updateItem(target => { target.enabled = toggle.checked; });
        card.dataset.enabled = String(toggle.checked);
    });

    const labelBtn = rendered(element('button', 'neconyan-purrk-label-btn'));
    const showLabel = name => {
        labelBtn.textContent = name;
        toggle.setAttribute('aria-label', formatLocaleSlots(translate('Enable ${0}'), name));
    };
    showLabel(purrkDisplayLabel(item, translate));
    labelBtn.type = 'button';
    labelBtn.setAttribute('aria-expanded', String(isExpanded));
    labelBtn.addEventListener('click', toggleExpanded);
    mainCol.append(toggle, labelBtn);

    const badges = element('div', 'neconyan-purrk-badges');
    const modeBadge = element('span', 'neconyan-purrk-badge', MODE_LABELS[item.mode] || item.mode);
    modeBadge.dataset.tone = 'accent';
    const placeBadge = element(
        'span',
        'neconyan-purrk-badge',
        item.placement === 'depth' ? purrkDepthCaption(item, translate) : (PLACEMENT_LABELS[item.placement] || item.placement),
    );
    if (item.placement === 'depth') rendered(placeBadge);
    badges.append(modeBadge, placeBadge);
    if (item.source === 'orb') badges.append(element('span', 'neconyan-purrk-badge', 'Orb'));
    const editBtn = button(isExpanded ? 'Done' : 'Edit', toggleExpanded);
    editBtn.setAttribute('aria-expanded', String(isExpanded));
    badges.append(editBtn);

    row.append(mainCol, badges);
    card.append(row);

    if (!isExpanded) {
        if (item.prompt) card.append(rendered(element('div', 'neconyan-purrk-preview', item.prompt)));
        return card;
    }

    const details = element('div', 'neconyan-purrk-details');
    const grid = element('div', 'neconyan-purrk-grid');

    const labelInput = element('input', 'text_pole');
    labelInput.type = 'text';
    typedField(labelInput, 'label', entry => entry.label, value => {
        const changed = updateItem(target => {
            delete target.labelOrigin;
            target.label = value;
            // A Purrk needs a label or a prompt, so a blank label on a blank Purrk keeps the label it opened with.
            if (!value.trim() && !String(target.prompt ?? '').trim()) {
                target.label = item.label;
                if (item.labelOrigin) target.labelOrigin = item.labelOrigin;
            }
        });
        // Update the caption in place: a redraw here would swap out the field being typed into.
        const saved = savedItem();
        if (saved) showLabel(purrkDisplayLabel(saved, translate));
        return changed;
    });

    const modeSelect = selectControl(PURRK_MODES.map(mode => [mode, MODE_LABELS[mode] || mode]), item.mode);
    modeSelect.addEventListener('change', () => updateItem(target => { target.mode = modeSelect.value; }, true));

    const placeSelect = selectControl(PURRK_PLACEMENTS.map(placement => [placement, PLACEMENT_LABELS[placement] || placement]), item.placement);
    placeSelect.addEventListener('change', () => updateItem(target => { target.placement = placeSelect.value; }, true));

    grid.append(field('Label', labelInput, { expand: true }), field('Activation mode', modeSelect), field('Placement', placeSelect));

    if (item.placement === 'depth') {
        const depthInput = element('input', 'text_pole');
        depthInput.type = 'number';
        depthInput.min = '0';
        depthInput.max = '9999';
        numberField(depthInput, 'depth', entry => String(entry.depth ?? 4), () => {
            const saved = savedItem();
            if (saved) placeBadge.textContent = purrkDepthCaption(saved, translate);
        });

        const roleSelect = selectControl(PURRK_ROLES.map(role => [role, role.charAt(0).toUpperCase() + role.slice(1)]), item.role);
        roleSelect.addEventListener('change', () => updateItem(target => { target.role = roleSelect.value; }, true));
        grid.append(field('@ Depth', depthInput), field('Role', roleSelect));
    }

    const cooldownInput = element('input', 'text_pole');
    cooldownInput.type = 'number';
    cooldownInput.min = '0';
    cooldownInput.max = '50';
    numberField(cooldownInput, 'cooldownTurns', entry => String(entry.cooldownTurns ?? 0));
    grid.append(field('Cooldown turns', cooldownInput));
    details.append(grid);

    if (item.mode === 'keyword') {
        const kwInput = element('input', 'text_pole');
        kwInput.type = 'text';
        kwInput.placeholder = 'flustered, blush, compliment';
        typedField(kwInput, 'keywords', entry => (entry.keywords || []).join(', '), value => updateItem(target => { target.keywords = value; }));
        details.append(field('Keywords (comma-separated)', kwInput, { expand: true }));
    }

    if (item.mode === 'scene') {
        const condInput = element('input', 'text_pole');
        condInput.type = 'text';
        condInput.placeholder = 'Activate when the conversation becomes tense or defensive';
        typedField(condInput, 'condition', entry => entry.condition || '', value => updateItem(target => { target.condition = value; }));
        details.append(field('Scene trigger condition (when Scene AI switches this on)', condInput, { expand: true }));
    }

    const promptArea = element('textarea', 'text_pole');
    promptArea.rows = 3;
    promptArea.placeholder = 'Instructions added to the prompt while this Purrk is on...';
    typedField(promptArea, 'prompt', entry => entry.prompt || '', value => updateItem(target => { target.prompt = value; }));
    details.append(field('Prompt directive', promptArea, { expand: true }));

    const negArea = element('textarea', 'text_pole');
    negArea.rows = 2;
    negArea.placeholder = 'Optional transition note for the turn right after this Purrk switches off...';
    typedField(negArea, 'negativePrompt', entry => entry.negativePrompt || '', value => updateItem(target => { target.negativePrompt = value; }));
    details.append(field('Aftermath prompt (optional, used for one turn after it switches off)', negArea, { expand: true }));

    const actionsRow = element('div', 'neconyan-purrk-actions-row');
    const deleteBtn = button('Delete Purrk', () => {
        const changed = workspace.edit(next => {
            const current = getDraftPurrks(next);
            current.items = current.items.filter(entry => entry.id !== itemId);
            writeDraftPurrks(next, current);
        }, false);
        if (!changed) return;
        expandedIds.delete(itemId);
        workspace.render();
        workspace.status(formatLocaleSlots(translate('Deleted \'${0}\'. Undo brings it back.'), labelBtn.textContent), false, true);
    });
    actionsRow.append(element('span', 'neconyan-purrks-subtitle', `ID: ${itemId}`), deleteBtn);
    details.append(actionsRow);
    card.dataset.index = String(index);
    card.append(details);
    return card;
}
