import { t } from './i18n.js';
import { POPUP_RESULT, POPUP_TYPE, Popup } from './popup.js';
import { mergePreset } from './preset-update.js';

const TAG_KINDS = new Set(['tag-rule', 'tag-setting']);
const SETTING_KINDS = new Set(['setting', 'extension']);
const PROMPT_KINDS = new Set(['text', 'prompt-field', 'options', 'option', 'option-set']);
const OPEN_STATES = new Set(['conflict', 'needs-look', 'differs']);
const SHORT_VALUE = 60;

let nextId = 0;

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

function settingLabel(key) {
    const labels = {
        temperature: t`Temperature`,
        top_p: t`Top P`,
        top_k: t`Top K`,
        top_a: t`Top A`,
        min_p: t`Min P`,
        repetition_penalty: t`Repetition penalty`,
        frequency_penalty: t`Frequency penalty`,
        presence_penalty: t`Presence penalty`,
        openai_max_context: t`Context size`,
        openai_max_tokens: t`Maximum reply length`,
        max_context_unlocked: t`Unlocked context size`,
        stream_openai: t`Streaming`,
        reasoning_effort: t`Reasoning effort`,
        verbosity: t`Verbosity`,
        show_thoughts: t`Show reasoning`,
        function_calling: t`Tool calling`,
        enable_web_search: t`Web search`,
        use_sysprompt: t`Use system prompt`,
        squash_system_messages: t`Squash system messages`,
        chat_completion_source: t`Provider`,
        assistant_prefill: t`Assistant prefill`,
        continue_nudge_prompt: t`Continue prompt`,
        impersonation_prompt: t`Impersonation prompt`,
        seed: t`Seed`,
    };
    const words = key.replaceAll('_', ' ').trim();
    return labels[key] ?? words.charAt(0).toUpperCase() + words.slice(1);
}

function fieldLabel(field) {
    const labels = {
        name: t`Name`,
        role: t`Role`,
        injection_position: t`Position`,
        injection_depth: t`Depth`,
        injection_order: t`Order`,
        injection_trigger: t`Triggers`,
    };
    return labels[field] ?? settingLabel(field);
}

/** A value short enough to read inside a sentence, or null. */
function shortValue(value) {
    if (value === true) return t`switched on`;
    if (value === false) return t`switched off`;
    if (value === undefined || value === null || value === '') return t`empty`;
    if (typeof value === 'number') return String(value);
    return typeof value === 'string' && value.length <= SHORT_VALUE && !value.includes('\n') ? value : null;
}

const plural = (count, one, many) => count === 1 ? one : many;
const sentence = parts => parts.length ? `${parts.join(', ')}.` : '';
const unique = values => [...new Set(values)];
const linesOf = value => String(value ?? '').split('\n');

/** The lines of `text` that `reference` does not have. */
function changedLines(text, reference) {
    const spare = new Map();
    for (const line of linesOf(reference)) spare.set(line, (spare.get(line) ?? 0) + 1);
    return linesOf(text).filter(line => {
        const left = spare.get(line) ?? 0;
        if (left) spare.set(line, left - 1);
        return !left && line.trim();
    });
}

function numberWord(count) {
    return [null, null, t`two`, t`three`, t`four`, t`five`, t`six`, t`seven`, t`eight`, t`nine`, t`ten`][count] ?? String(count);
}

/** One entry per question: the lists for different characters ask about order and switches only once. */
function groupQuestions(items) {
    const groups = new Map();
    for (const item of items) {
        if (!item.choices?.length || !OPEN_STATES.has(item.state)) continue;
        const key = item.kind === 'order' || item.kind === 'switches' ? item.kind : item.key;
        const group = groups.get(key);
        if (group) group.keys.push(item.key);
        else groups.set(key, { item, keys: [item.key] });
    }
    return [...groups.values()];
}

function itemTitle(item, nameOf) {
    if (SETTING_KINDS.has(item.kind)) return settingLabel(item.label);
    if (item.kind === 'tag-rule') return t`Prompt tag: ${nameOf(item.key.slice('tags:rule:'.length))}`;
    if (item.kind === 'tag-setting') return t`Prompt tags: ${settingLabel(item.key.slice('tags:'.length))}`;
    if (item.kind === 'order') return t`Prompt order`;
    if (item.kind === 'switches') return t`Switches`;
    if (item.kind === 'prompt-field') return `${item.label}: ${fieldLabel(item.field)}`;
    return item.label;
}

/** What a question says, which texts it can show, and what its buttons are called. */
function describeQuestion(item, to, from, nameOf) {
    const buttons = [['mine', t`Keep mine`], ['incoming', t`Use ${to}'s`]];
    if (item.choices.includes('combine')) buttons.push(['combine', t`Combine both`]);
    const { base, mine, incoming } = item.detail ?? {};
    const texts = [];
    const showTexts = () => {
        const [yours, theirs] = [changedLines(mine, base), changedLines(incoming, base)];
        const replaced = new Set([...changedLines(base, mine), ...changedLines(base, incoming)]);
        const original = unique(linesOf(base).filter(line => replaced.has(line)));
        texts.push([t`Yours`, yours], [to, theirs]);
        if (original.length) texts.push([t`Original ${from}`, original]);
        return { yours, theirs };
    };

    if (item.kind === 'moved-to-option-edited') {
        const option = item.label;
        const group = nameOf(item.movedTo.prompt);
        buttons[0][1] = t`Keep my row`;
        buttons[1][1] = t`Use ${to}'s option`;
        return {
            text: t`${to} moves ${group} into options. Your edited ${option} row stays as its own prompt, and the new ${option} option is switched off so it is not sent twice.`,
            texts, buttons,
        };
    }
    if (['removed-by-incoming-edited', 'option-set-removed', 'option-removed'].includes(item.kind)) {
        buttons[1][1] = t`Remove it`;
        const text = item.kind === 'removed-by-incoming-edited' ? t`${to} removes this prompt. You edited it.` : t`${to} removes this option. You edited it.`;
        return { text, texts, buttons };
    }
    if (item.kind === 'order') return { text: t`You and ${to} both moved prompts.`, texts, buttons };
    if (item.kind === 'prompt') return { text: t`You and ${to} each have a different version of this prompt.`, texts, buttons };
    if (item.kind === 'text') {
        const { yours, theirs } = showTexts();
        const becomesOptions = item.hasOptions && !/\{\{options\b/.test(base) && /\{\{options\b/.test(incoming);
        let text = plural(Math.max(yours.length, theirs.length), t`You and ${to} changed the same line.`, t`You and ${to} changed the same lines.`);
        if (becomesOptions) text = t`${to} turns this into switchable options. You rewrote the text.`;
        else if (item.choices.includes('combine')) text = t`You and ${to} both edited this text, in different places.`;
        return { text, texts, buttons };
    }
    const values = [mine, incoming, base].map(shortValue);
    if (values.every(value => value !== null)) {
        return { text: t`Yours: ${values[0]}. ${to}: ${values[1]}. Original ${from}: ${values[2]}.`, texts, buttons };
    }
    if ([mine, incoming].every(value => typeof value === 'string')) showTexts();
    return { text: t`You and ${to} both changed this.`, texts, buttons };
}

/** Opens and closes `panel`; the arrow turns with aria-expanded. */
function disclosure(trigger, panel) {
    panel.id = `nn-preset-update-panel-${++nextId}`;
    panel.hidden = true;
    const arrow = element('i', 'fa-solid fa-chevron-down');
    arrow.setAttribute('aria-hidden', 'true');
    trigger.append(arrow);
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', panel.id);
    trigger.addEventListener('click', () => {
        panel.hidden = !panel.hidden;
        trigger.setAttribute('aria-expanded', String(!panel.hidden));
    });
}

function drawer(label) {
    const root = element('section', 'nn-preset-update-drawer');
    const head = element('button', 'nn-preset-update-drawer-head');
    head.type = 'button';
    head.append(element('span', '', label));
    const body = element('div', 'nn-preset-update-drawer-body');
    disclosure(head, body);
    root.append(head, body);
    return { root, body };
}

function fact(label, text) {
    const row = element('p', 'nn-preset-update-fact');
    row.append(element('b', '', label), element('span', '', text));
    return row;
}

function choiceGroup(label, buttons, selected, onPick) {
    const root = element('div', 'nn-preset-update-choices');
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', label);
    const nodes = new Map();
    const select = value => nodes.forEach((node, key) => node.setAttribute('aria-pressed', String(key === value)));
    for (const [value, caption] of buttons) {
        const node = button(caption, 'nn-preset-update-choice');
        node.addEventListener('click', () => {
            select(value);
            onPick(value);
        });
        nodes.set(value, node);
        root.append(node);
    }
    select(selected);
    return { root, select };
}

function questionCard(question, to, from, nameOf, onPick) {
    const { item } = question;
    const title = itemTitle(item, nameOf);
    const { text, texts, buttons } = describeQuestion(item, to, from, nameOf);
    const card = element('article', 'nn-preset-update-card');
    card.append(element('h4', '', title), element('p', '', text));
    card.append(choiceGroup(title, buttons, 'mine', value => onPick(question, value)).root);
    if (texts.length) {
        const show = button('', 'nn-preset-update-show');
        show.append(element('span', '', t`Show the texts`));
        const panel = element('div', 'nn-preset-update-texts');
        for (const [label, lines] of texts) {
            const box = element('pre', '', lines.length ? lines.join('\n') : t`Lines removed, nothing added.`);
            box.tabIndex = 0;
            box.setAttribute('aria-label', `${title}: ${label}`);
            box.setAttribute('role', 'group');
            panel.append(element('p', 'nn-preset-update-label', label), box);
        }
        disclosure(show, panel);
        card.append(show, panel);
    }
    return card;
}

function summaryList(rows) {
    const list = element('ul', 'nn-preset-update-summary');
    for (const [label, text, isOpen] of rows) {
        const row = element('li', isOpen ? 'is-open' : '');
        row.append(element('b', '', label), element('span', '', text));
        list.append(row);
    }
    return list;
}

function collectFindings(merge, sources, mine) {
    const names = new Map();
    for (const preset of [sources.base, sources.incoming, mine, merge.result]) {
        for (const prompt of preset?.prompts ?? []) if (prompt.name) names.set(prompt.identifier, prompt.name);
    }
    const nameOf = id => names.get(id) ?? id;
    const enabled = new Map(merge.result.prompt_order.flatMap(list => list.order.map(row => [row.identifier, row.enabled])));
    const { items } = merge;
    const having = (state, test) => items.filter(item => item.state === state && test(item));
    const promptNames = state => unique(items.filter(item => PROMPT_KINDS.has(item.kind) && [state, 'both'].includes(item.state)).map(item => item.key.split(':')[1])).map(nameOf);
    const switches = unique(having('mine', item => item.kind === 'switches').flatMap(item => item.ids))
        .map(id => enabled.get(id) ? t`${nameOf(id)} on` : t`${nameOf(id)} off`);
    const carried = items.filter(item => item.kind === 'switch-carried')
        .map(item => item.options.length ? t`${item.label} on ${item.options.join(', ')}` : t`${item.label} with nothing on`);
    return { items, nameOf, having, promptNames, switches: [...switches, ...carried] };
}

function describeSetting(item, value) {
    const label = settingLabel(item.label);
    const short = shortValue(value);
    return short === null ? label : `${label} ${short}`;
}

function threeWaySections(merge, sources, mine, to, addQuestions) {
    const { items, nameOf, having, promptNames, switches } = collectFindings(merge, sources, mine);
    const { fromNew } = merge.counts;
    const questions = groupQuestions(items);
    const toChoose = questions.filter(({ item }) => item.state === 'conflict');
    const toLook = questions.filter(({ item }) => item.state === 'needs-look');
    const incomingSettings = having('incoming', item => SETTING_KINDS.has(item.kind) || TAG_KINDS.has(item.kind));
    const mySettings = having('mine', item => SETTING_KINDS.has(item.kind));
    const myTags = having('mine', item => TAG_KINDS.has(item.kind));
    const updated = promptNames('incoming');
    const edited = promptNames('mine');
    const added = items.filter(item => item.kind === 'my-prompt');
    const removed = items.filter(item => item.kind === 'removed-by-me');
    const pinned = items.find(item => item.kind === 'pinned')?.ids ?? [];
    const myOrder = having('mine', item => item.kind === 'order').length > 0;

    const prompts = [];
    if (updated.length) prompts.push(plural(updated.length, t`1 prompt updated`, t`${updated.length} prompts updated`));
    if (fromNew.added) prompts.push(prompts.length ? t`${fromNew.added} added` : plural(fromNew.added, t`1 prompt added`, t`${fromNew.added} prompts added`));
    if (fromNew.removed) prompts.push(prompts.length ? t`${fromNew.removed} removed` : plural(fromNew.removed, t`1 prompt removed`, t`${fromNew.removed} prompts removed`));
    const news = [sentence(prompts)];
    for (const group of fromNew.moved) {
        const rows = `${numberWord(group.rows)} ${nameOf(group.prompt)}`;
        news.push(plural(group.rows, t`One row moves into the ${nameOf(group.prompt)} prompt.`, t`The ${rows} rows become one ${nameOf(group.prompt)} prompt.`));
    }
    if (incomingSettings.length) news.push(plural(incomingSettings.length, t`1 setting changed.`, t`${incomingSettings.length} settings changed.`));
    if (fromNew.reordered) news.push(t`New prompt order.`);

    const yours = [];
    if (edited.length) yours.push(plural(edited.length, t`1 edited prompt`, t`${edited.length} edited prompts`));
    if (added.length) yours.push(plural(added.length, t`1 prompt you added`, t`${added.length} prompts you added`));
    if (removed.length) yours.push(yours.length ? t`${removed.length} you removed` : plural(removed.length, t`1 prompt you removed`, t`${removed.length} prompts you removed`));
    if (switches.length) yours.push(plural(switches.length, t`1 switch`, t`${switches.length} switches`));
    if (myOrder) yours.push(t`your order`);
    if (mySettings.length) yours.push(plural(mySettings.length, t`1 setting`, t`${mySettings.length} settings`));
    if (myTags.length) yours.push(plural(myTags.length, t`1 prompt tag`, t`${myTags.length} prompt tags`));
    if (pinned.length) yours.push(plural(pinned.length, t`1 pinned prompt`, t`${pinned.length} pinned prompts`));

    const rows = [
        [t`New in ${to}`, news.filter(Boolean).join(' ')],
        [t`Yours, kept`, sentence(yours) || t`You changed nothing in this preset, so the copy is ${to} as it ships.`],
    ];
    const openParts = [];
    if (toChoose.length) openParts.push(t`${toChoose.length} to choose`);
    if (toLook.length) openParts.push(t`${toLook.length} to look at`);
    const openText = openParts.join(', ');
    if (openText) rows.push([t`Changed by both`, t`${openText}. Yours are kept unless you pick ${to}'s.`, true]);

    const brings = drawer(t`What ${to} brings`);
    if (updated.length) brings.body.append(fact(t`Updated`, updated.join(', ')));
    const newNames = [...items.filter(item => item.kind === 'new-prompt').map(item => item.label)];
    if (newNames.length) brings.body.append(fact(t`New`, newNames.join(', ')));
    const gone = items.filter(item => item.kind === 'removed-by-incoming' && !item.movedTo).map(item => item.label);
    if (gone.length) brings.body.append(fact(t`Removed`, gone.join(', ')));
    for (const group of fromNew.moved) {
        const names = items.filter(item => item.kind === 'removed-by-incoming' && item.movedTo?.prompt === group.prompt).map(item => item.label);
        if (!names.length) continue;
        const target = nameOf(group.prompt);
        const carried = items.find(item => item.kind === 'switch-carried' && item.key.split(':')[1] === group.prompt)?.options ?? [];
        const text = plural(names.length, t`${names.join(', ')} is now an option inside ${target}.`, t`${names.join(', ')} are now options inside ${target}.`);
        brings.body.append(fact(t`Moved`, carried.length ? `${text} ${t`Your choice, ${carried.join(', ')}, is carried over.`}` : text));
    }
    if (incomingSettings.length) {
        const changes = incomingSettings.map(item => {
            const title = itemTitle(item, nameOf);
            const [before, after] = [item.detail.base, item.detail.incoming].map(shortValue);
            return before === null || after === null ? title : t`${title}, ${before} to ${after}`;
        });
        brings.body.append(fact(plural(changes.length, t`Setting`, t`Settings`), changes.join('. ')));
    }
    if (fromNew.reordered) brings.body.append(fact(t`Order`, t`Prompts stand in a new order.`));

    const sections = [summaryList(rows), brings.root];
    if (yours.length) {
        const stays = drawer(t`What stays yours`);
        if (edited.length) stays.body.append(fact(t`Edited`, edited.join(', ')));
        if (added.length) stays.body.append(fact(t`Added`, added.map(item => item.label).join(', ')));
        if (removed.length) {
            const list = removed.map(item => item.label).join(', ');
            stays.body.append(fact(t`Removed`, plural(removed.length, t`${list} stays removed.`, t`${list} stay removed.`)));
            for (const item of removed.filter(entry => entry.changedInIncoming)) {
                const box = element('div', 'nn-preset-update-restore');
                const restore = button(t`Restore with ${to}'s text`, 'nn-preset-update-choice');
                restore.setAttribute('aria-pressed', 'false');
                restore.addEventListener('click', () => {
                    const isOn = restore.getAttribute('aria-pressed') !== 'true';
                    restore.setAttribute('aria-pressed', String(isOn));
                    addQuestions.pick({ keys: [item.key] }, isOn ? 'incoming' : 'mine');
                });
                box.append(element('p', '', t`${to} changed ${item.label}.`), restore);
                stays.body.append(box);
            }
        }
        if (switches.length) stays.body.append(fact(t`Switches`, switches.join(', ')));
        if (myOrder) stays.body.append(fact(t`Order`, t`Your order of prompts is kept.`));
        if (mySettings.length) stays.body.append(fact(t`Settings`, mySettings.map(item => describeSetting(item, item.detail.mine)).join(', ')));
        if (myTags.length) stays.body.append(fact(t`Prompt tags`, myTags.map(item => item.kind === 'tag-rule' ? nameOf(item.key.slice('tags:rule:'.length)) : settingLabel(item.key.slice('tags:'.length))).join(', ')));
        if (pinned.length) stays.body.append(fact(t`Pinned`, pinned.map(nameOf).join(', ')));
        sections.push(stays.root);
    }
    if (openText) {
        const both = drawer(t`Changed by both (${openText})`);
        const card = question => questionCard(question, to, addQuestions.from, nameOf, addQuestions.pick);
        both.body.append(...toChoose.map(card));
        if (toLook.length) both.body.append(element('p', 'nn-preset-update-label', t`To look at`), ...toLook.map(card));
        sections.push(both.root);
    }
    return sections;
}

function twoWaySections(merge, sources, mine, to, addQuestions) {
    const { items, nameOf } = collectFindings(merge, sources, mine);
    const questions = groupQuestions(items);
    const count = test => questions.filter(({ item }) => test(item)).length;
    const prompts = count(item => item.kind === 'prompt');
    const settings = count(item => SETTING_KINDS.has(item.kind));
    const tags = count(item => TAG_KINDS.has(item.kind));
    const onlyNew = items.filter(item => item.kind === 'new-prompt').length;
    const onlyMine = items.filter(item => item.kind === 'my-prompt').length;
    const [hasOrder, hasSwitches] = ['order', 'switches'].map(kind => count(item => item.kind === kind) > 0);

    const differs = [];
    if (prompts) differs.push(plural(prompts, t`1 prompt`, t`${prompts} prompts`));
    if (settings) differs.push(plural(settings, t`1 setting`, t`${settings} settings`));
    if (hasOrder && hasSwitches) differs.push(t`your order and switches`);
    else if (hasOrder) differs.push(t`your order`);
    else if (hasSwitches) differs.push(t`your switches`);
    if (tags) differs.push(plural(tags, t`1 prompt tag`, t`${tags} prompt tags`));
    const rows = [];
    if (questions.length) rows.push([t`Differs from ${to}`, `${sentence(differs)} ${t`Yours are kept.`}`, true]);
    if (onlyNew) rows.push([t`Only in ${to}`, plural(onlyNew, t`1 prompt, added switched off so nothing new is sent until you switch it on.`, t`${onlyNew} prompts, added switched off so nothing new is sent until you switch them on.`)]);
    if (onlyMine) rows.push([t`Only in yours`, plural(onlyMine, t`1 prompt, kept.`, t`${onlyMine} prompts, kept.`)]);
    const sections = [summaryList(rows)];
    if (!questions.length) return sections;

    const groups = [];
    const buttons = [['mine', t`Keep mine`], ['incoming', t`Use ${to}'s`]];
    const single = drawer(t`Choose one by one (${questions.length})`);
    const all = choiceGroup(t`For everything that differs`, [['mine', t`Keep mine for all`], ['incoming', t`Use ${to}'s for all`]], 'mine', value => {
        for (const question of questions) addQuestions.pick(question, value);
        for (const group of groups) group.select(value);
    });
    const picked = questions.map(() => 'mine');
    questions.forEach((question, index) => {
        const title = itemTitle(question.item, nameOf);
        const row = element('div', 'nn-preset-update-row');
        const group = choiceGroup(title, buttons, 'mine', value => {
            addQuestions.pick(question, value);
            picked[index] = value;
            // Neither 'for all' button is true once the picks differ.
            all.select(picked.every(entry => entry === value) ? value : null);
        });
        groups.push({ select: value => { picked[index] = value; group.select(value); } });
        row.append(element('span', '', title), group.root);
        single.body.append(row);
    });
    const bulk = element('div', 'nn-preset-update-bulk');
    bulk.append(element('p', 'nn-preset-update-label', t`For everything that differs`), all.root);
    sections.push(bulk, single.root);
    return sections;
}

function createNameField(value) {
    const root = element('div', 'nn-preset-update-field');
    const label = element('label', '', t`Name for the updated copy`);
    const name = element('input', 'text_pole');
    name.id = 'nn-preset-update-name';
    name.type = 'text';
    name.autocomplete = 'off';
    name.spellcheck = false;
    name.value = value;
    label.htmlFor = name.id;
    const error = element('p', 'nn-preset-update-error');
    error.id = 'nn-preset-update-error';
    error.setAttribute('role', 'alert');
    error.hidden = true;
    name.setAttribute('aria-describedby', error.id);
    root.append(label, name, error);
    return { root, name, error };
}

/**
 * Shows what the new version brings and what stays mine, and saves the result as a new preset.
 * @returns {Promise<string|null>} the name of the created preset
 */
export async function openPresetUpdateDialog({ sources, mine, origin, from, incomingName, suggestedName, isNameTaken, saveCopy }) {
    const to = origin.version;
    const choices = {};
    const merge = () => mergePreset({ base: sources.base, mine, incoming: sources.incoming, maps: sources.maps, choices, origin });
    const first = merge();
    const context = {
        from,
        pick: ({ keys }, value) => {
            for (const key of keys) choices[key] = value;
        },
    };

    const root = element('div', 'nn-preset-update');
    root.setAttribute('data-i18n-ignore', '');
    const title = element('h3', '', t`Update to ${incomingName}`);
    title.id = 'nn-preset-update-title';
    title.tabIndex = -1;
    title.setAttribute('autofocus', '');
    const lead = sources.base
        ? t`Makes a new preset from ${to} with your changes carried over. Your preset stays as it is.`
        : t`Neconyan has no original for this preset, so it cannot tell your edits from Pura's. Everything that differs stays yours unless you pick ${to}'s. Your preset stays as it is.`;
    const { root: field, name, error } = createNameField(suggestedName);
    const sections = (sources.base ? threeWaySections : twoWaySections)(first, sources, mine, to, context);
    root.append(title, element('p', 'nn-preset-update-lead', lead), ...sections, field);

    let createdName = null;
    let isSaving = false;
    const messages = {
        taken: t`A preset with this name already exists. Pick another name.`,
        invalid: t`This name cannot be used. Try letters and numbers.`,
        failed: t`Could not save preset`,
    };
    const showError = reason => {
        error.textContent = messages[reason] ?? '';
        error.hidden = !reason;
        name.toggleAttribute('aria-invalid', false);
        if (reason) name.setAttribute('aria-invalid', 'true');
    };
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        okButton: t`Create updated copy`,
        cancelButton: t`Cancel`,
        allowVerticalScrolling: true,
        onClosing: async closing => {
            if (isSaving) return false;
            if (closing.result !== POPUP_RESULT.AFFIRMATIVE) return true;
            const value = name.value.trim();
            if (!value || isNameTaken(value)) {
                sync();
                name.focus();
                return false;
            }
            isSaving = true;
            sync();
            let result;
            try {
                result = await saveCopy(value, merge().result);
            } catch (failure) {
                console.error('Could not save the updated preset', failure);
                result = { error: 'failed' };
            } finally {
                isSaving = false;
            }
            sync();
            if (!result?.name) {
                showError(result?.error ?? 'failed');
                name.focus();
                return false;
            }
            createdName = result.name;
            return true;
        },
    });
    const sync = () => {
        const value = name.value.trim();
        const taken = !isSaving && Boolean(value) && isNameTaken(value);
        const isDisabled = isSaving || !value || taken;
        popup.okButton.classList.toggle('disabled', isDisabled);
        popup.okButton.setAttribute('aria-disabled', String(isDisabled));
        showError(taken ? 'taken' : null);
    };
    popup.dlg.setAttribute('aria-labelledby', title.id);
    popup.okButton.classList.add('menu_button_primary');
    name.addEventListener('input', sync);
    name.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        void popup.completeAffirmative();
    });
    sync();
    await popup.show();
    return createdName;
}
