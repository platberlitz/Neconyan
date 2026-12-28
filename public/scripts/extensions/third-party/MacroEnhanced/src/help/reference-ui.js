/**
 * The Reference: everything this extension provides, searchable, without
 * leaving Neconyan. Content comes from src/catalog.js (captured at registration,
 * including the user's own macros and any collision rename) and the written
 * guides in src/help/topics.js.
 */
import { asWritten, button, copyToClipboard, el, fillParts, flashButtonText } from '../dom.js';
import { hostT, shownError, translate } from '../localize.js';
import { getCommandDocs, getMacroCatalog, macroSignature } from '../catalog.js';
import { CATEGORY_CUSTOM } from '../custom/compile.js';
import { renderMacroText } from '../ui/macro-text.js';
import { uiState } from '../ui/ui-state.js';
import { TOPICS } from './topics.js';
import { foldSearchText } from '../../../../../util/fuzzy-search.js';
import { formatLocaleSlots } from '../../../../../localization-format.js';
import { uiText } from '../../../../../ui-text.js';

/** What compile.js writes for a macro of the person's own that has no description. */
const NO_DESCRIPTION = 'User-defined macro (Macro Enhanced).';

/** A text of the reference in the reader's language, for the places where the page cannot translate it by itself. */
const guideText = text => (text ? shownError(text) : '');

/** The words between the `<code>` samples of a command's help. */
const helpTexts = help => String(help ?? '').split(/<code>[\s\S]*?<\/code>/).map(part => part.replace(/<[^>]+>/g, '').trim());

/** What the search looks through: the English, then what the person sees of the texts that are ours. */
const searchText = (english, ours) => foldSearchText([...english, ...ours.map(guideText)].join(' '));

function returnCaption(type) {
    if (!type) return '';
    const translate = globalThis.SillyTavern?.getContext?.()?.translate ?? (text => text);
    return formatLocaleSlots(translate('Returns ${0}', 'scoped.macro_enhanced.returns_type', { fallbackKey: 'Returns ${0}' }), guideText(type));
}

const GUIDES_KEY = 'guides';
const COMMANDS_KEY = 'commands';

const CATEGORY_TEXT = {
    chatvar: () => translate('chat variables', 'scoped.macro_enhanced.category_chatvar'),
    date: () => translate('date', 'scoped.macro_enhanced.category_date'),
    list: () => translate('list', 'scoped.macro_enhanced.category_list'),
    logic: () => translate('logic', 'scoped.macro_enhanced.category_logic'),
    lorebook: () => translate('lorebook', 'scoped.macro_enhanced.category_lorebook'),
    math: () => translate('math', 'scoped.macro_enhanced.category_math'),
    pronoun: () => translate('pronoun', 'scoped.macro_enhanced.category_pronoun'),
    state: () => translate('state', 'scoped.macro_enhanced.category_state'),
    text: () => translate('text', 'scoped.macro_enhanced.category_text'),
    compat: () => translate('compatibility', 'scoped.macro_enhanced.category_compat'),
    custom: () => translate('custom', 'scoped.macro_enhanced.category_custom'),
};

const ARG_TYPE_TEXT = {
    integer: () => translate('whole number', 'scoped.macro_enhanced.type_integer'),
    number: () => translate('number', 'scoped.macro_enhanced.type_number'),
};

function chipLabel(key) {
    if (key === GUIDES_KEY) {
        return 'Guides';
    }
    if (key === COMMANDS_KEY) {
        return 'Commands';
    }
    const category = key.replace(/^enhanced-/, '');
    return CATEGORY_TEXT[category]?.() ?? category;
}

/** Shortened words, in the languages of the app, whose full stop does not end a sentence. */
const SHORTENED = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|bzw|ca|usw|p\. ?ex|ej|es|bijv|t\.d|o\.fl|напр|örn|vb|vd|\p{L}\. ?\p{L})\.$/iu;

/** The stretches of a text between an opening bracket and its closing one. A bracket that never closes has none. */
function bracketed(text) {
    const open = [];
    const ranges = [];
    for (const { 0: sign, index } of text.matchAll(/[()（）]/g)) {
        if ('(（'.includes(sign)) {
            open.push(index);
        } else if (open.length) {
            ranges.push([open.pop(), index]);
        }
    }
    return ranges;
}

function firstSentence(text) {
    const value = String(text ?? '').trim();
    const brackets = bracketed(value);
    for (const match of value.matchAll(/[.!?؟](?=\s|$)|[。！？]/g)) {
        const sentence = value.slice(0, match.index + 1);
        const rest = value.slice(match.index + 1);
        // Not the end: inside brackets, before a small letter, or after the first half of a pair such as "z. B.".
        if (SHORTENED.test(sentence)
            || brackets.some(([start, end]) => start < match.index && match.index < end)
            || match[0] === '.' && /^\s+\p{Ll}/u.test(rest)
            || /^ ?\p{L}\./u.test(rest) && /(?:^|[\s(])\p{L}\.$/u.test(sentence)) {
            continue;
        }
        return sentence;
    }
    return value;
}

/** Renders a host help string while keeping its `<code>` runs readable. */
function helpStringNodes(target, help) {
    const parts = String(help ?? '').split(/<code>|<\/code>/);
    parts.forEach((part, index) => {
        if (!part) {
            return;
        }
        if (index % 2 === 1) {
            target.appendChild(el('code', 'me-ref-code', part));
        } else {
            target.appendChild(document.createTextNode(part.replace(/<[^>]+>/g, '')));
        }
    });
}

function optionalText() {
    return translate('optional', 'scoped.macro_enhanced.optional');
}

function hasDefault(arg) {
    return arg.defaultValue !== undefined && arg.defaultValue !== '';
}

/** The notes before an argument's description, one part each. */
function argNotes(arg) {
    const notes = [];
    if (arg.optional) {
        notes.push(hasDefault(arg)
            ? formatLocaleSlots(translate('optional, defaults to ${0}'), arg.defaultValue)
            : optionalText());
    }
    if (arg.type) {
        notes.push(ARG_TYPE_TEXT[arg.type]?.() ?? String(arg.type));
    }
    return notes;
}

/** The same for a slash-command argument (named or unnamed). */
function commandArgNotes(arg) {
    return [
        arg.required ? translate('required', 'scoped.macro_enhanced.required') : optionalText(),
        ...(hasDefault(arg) ? [formatLocaleSlots(translate('defaults to ${0}'), arg.defaultValue)] : []),
        ...(arg.enums.length ? [asWritten(arg.enums.join(' | '))] : []),
    ];
}

/** Whether the person wrote the description of this macro themselves; then it stays as typed. */
function hasOwnDescription(entry) {
    return entry.category === CATEGORY_CUSTOM && entry.description !== NO_DESCRIPTION;
}

function macroHaystack(entry) {
    const args = entry.unnamedArgs ?? [];
    return searchText([
        entry.name,
        entry.requested,
        entry.description,
        entry.returns,
        ...(entry.aliases ?? []),
        ...args.map(arg => `${arg.name} ${arg.description ?? ''}`),
        ...(entry.exampleUsage ?? []),
    ], [
        hasOwnDescription(entry) ? '' : entry.description,
        entry.returns,
        ...(entry.category === CATEGORY_CUSTOM ? [] : args.map(arg => arg.description)),
    ]);
}

/**
 * @param {HTMLElement} container
 * @param {object} [deps]
 * @param {(text: string) => void} [deps.onInsert]
 */
export function renderReferenceTab(container, { onInsert } = {}) {
    container.innerHTML = '';

    const controls = el('div', 'me-ref-controls');
    const searchLabel = el('label', 'me-field me-ref-search-field');
    searchLabel.appendChild(el('span', 'me-field-label', 'Search'));
    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'text_pole me-ref-search';
    search.placeholder = 'Search macros, commands and guides';
    search.setAttribute('aria-label', 'Search the macro reference');
    search.value = uiState.referenceQuery;
    searchLabel.appendChild(search);
    controls.appendChild(searchLabel);
    container.appendChild(controls);

    const chips = el('div', 'me-ref-chips');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', 'Filter the macro reference');
    container.appendChild(chips);

    const results = el('div', 'me-ref-results');
    container.appendChild(results);

    let groups = [];
    let activeFilter = uiState.referenceFilter || 'all';
    let itemCounter = 0;
    let flashTimer = null;
    /** @type {Map<string, {row: HTMLElement, expand: () => void}>} */
    const anchors = new Map();

    function buildGroups() {
        const built = [];
        if (TOPICS.length) {
            built.push({
                key: GUIDES_KEY,
                title: 'Guides',
                items: TOPICS.map(topic => ({
                    id: `topic:${topic.id}`,
                    label: topic.title,
                    prose: true,
                    summary: firstSentence(guideText(topic.body[0])),
                    haystack: searchText([topic.title, ...topic.body], [topic.title, ...topic.body]),
                    render: body => renderTopic(body, topic),
                })),
            });
        }

        const byCategory = new Map();
        for (const entry of getMacroCatalog()) {
            if (!byCategory.has(entry.category)) {
                byCategory.set(entry.category, []);
            }
            byCategory.get(entry.category).push(entry);
        }
        for (const [category, macros] of byCategory) {
            built.push({
                key: category,
                title: chipLabel(category),
                items: macros.map(entry => ({
                    id: `macro:${entry.name.toLowerCase()}`,
                    label: macroSignature(entry),
                    prose: false,
                    summary: firstSentence(hasOwnDescription(entry) ? entry.description : guideText(entry.description)),
                    haystack: macroHaystack(entry),
                    render: body => renderMacro(body, entry),
                })),
            });
        }

        const commands = getCommandDocs();
        if (commands.length) {
            built.push({
                key: COMMANDS_KEY,
                title: 'Slash commands',
                items: commands.map(command => ({
                    id: `command:${command.name.toLowerCase()}`,
                    label: `/${command.name}`,
                    prose: true,
                    summary: firstSentence(guideText(helpTexts(command.helpString)[0])),
                    haystack: searchText([command.name, command.helpString, command.returns], [...helpTexts(command.helpString), command.returns]),
                    render: body => renderCommand(body, command),
                })),
            });
        }
        return built;
    }

    function renderTopic(body, topic) {
        for (const paragraph of topic.body) {
            body.appendChild(el('p', 'me-ref-paragraph', paragraph));
        }
        if (topic.see?.length) {
            const seeRow = el('div', 'me-ref-see');
            seeRow.appendChild(el('span', 'me-ref-see-label', 'See:'));
            for (const name of topic.see) {
                seeRow.appendChild(button('me-ref-link', `{{${name}}}`, () => focusMacro(name)));
            }
            body.appendChild(seeRow);
        }
    }

    /** `own` marks the arguments of the person's own macros: their descriptions stay as typed. */
    function renderArgs(body, args, fromCommand, own = false) {
        if (!args?.length) {
            return;
        }
        const list = el('dl', 'me-ref-args');
        for (const arg of args) {
            const row = el('div', 'me-ref-arg-row');
            const name = el('dt', 'me-ref-arg-name');
            const argName = String(arg.name ?? '').trim();
            const isNamed = fromCommand && arg.named !== false && Boolean(argName);
            name.appendChild(renderMacroText(isNamed ? `${argName}=` : (argName || translate('text')), { tag: 'span', className: 'me-mt me-mt-plain' }));
            row.appendChild(name);
            const notes = fromCommand ? commandArgNotes(arg) : argNotes(arg);
            const description = String(arg.description ?? '').trim();
            const detail = fillParts(el('dd', 'me-ref-arg-desc'), notes, ' · ');
            if (notes.length) {
                detail.appendChild(document.createTextNode(description ? '. ' : '.'));
            }
            if (description) {
                detail.appendChild(own ? asWritten(description) : document.createTextNode(description));
            }
            row.appendChild(detail);
            list.appendChild(row);
        }
        body.appendChild(list);
    }

    function renderBadges(body, entries) {
        const badges = el('div', 'me-ref-badges');
        for (const [className, text] of entries) {
            if (text) {
                const badge = el('span', className, text);
                if (className === 'me-ref-returns') badge.setAttribute('data-i18n-ignore', '');
                badges.appendChild(badge);
            }
        }
        if (badges.childElementCount) {
            body.appendChild(badges);
        }
    }

    function exampleRow(example) {
        const row = el('div', 'me-ref-example');
        row.appendChild(renderMacroText(example, { tag: 'code', className: 'me-mt me-ref-example-text' }));
        const actions = el('div', 'me-ref-example-actions');
        if (onInsert) {
            actions.appendChild(button('menu_button', 'Try it', () => onInsert(example)));
        }
        const copy = button('menu_button', 'Copy', async () => {
            const ok = await copyToClipboard(example);
            flashButtonText(copy, ok ? 'Copied' : 'Copy failed');
        });
        actions.appendChild(copy);
        row.appendChild(actions);
        return row;
    }

    function renderMacro(body, entry) {
        const description = el('p', 'me-ref-description');
        description.appendChild(hasOwnDescription(entry) ? asWritten(entry.description) : document.createTextNode(entry.description));
        body.appendChild(description);
        renderArgs(body, entry.unnamedArgs, false, entry.category === CATEGORY_CUSTOM);
        renderBadges(body, [
            ['me-ref-returns', returnCaption(entry.returns)],
            ['me-ref-badge', entry.list ? uiText('takes any number of values') : ''],
            ['me-ref-badge', entry.delayArgResolution ? uiText('only the used branch is evaluated') : ''],
            ['me-ref-badge', entry.aliases?.length ? formatLocaleSlots(translate('also {{${0}}}'), entry.aliases.join('}}, {{')) : ''],
        ]);
        for (const example of entry.exampleUsage ?? []) {
            body.appendChild(exampleRow(example));
        }
        if (entry.renamed) {
            body.appendChild(el('div', 'me-warning',
                formatLocaleSlots(translate('{{${0}}} was already taken, so this macro is registered as {{${1}}}.'), entry.requested, entry.name)));
        }
    }

    function renderCommand(body, command) {
        const help = el('div', 'me-ref-description');
        helpStringNodes(help, command.helpString);
        body.appendChild(help);
        renderArgs(body, command.args, true);
        renderBadges(body, [['me-ref-returns', returnCaption(command.returns)]]);
    }

    function renderItem(item, openGroup, startExpanded) {
        const wrapper = el('section', 'me-ref-item');
        const body = el('div', 'me-ref-item-body');
        const bodyId = `me-ref-item-${++itemCounter}`;
        body.id = bodyId;
        let built = false;
        let expanded = false;

        const head = button('me-ref-item-head', '', () => setExpanded(!expanded));
        head.setAttribute('aria-controls', bodyId);
        const marker = el('span', 'me-ref-marker', '▸');
        marker.setAttribute('aria-hidden', 'true');
        head.appendChild(marker);
        if (item.prose) {
            head.appendChild(el('span', 'me-ref-item-title', item.label));
        } else {
            head.appendChild(renderMacroText(item.label, { tag: 'span', className: 'me-mt me-ref-item-label' }));
        }
        const summary = item.summary ? asWritten(item.summary, 'me-ref-item-summary') : null;
        if (summary) {
            head.appendChild(summary);
        }
        head.setAttribute('aria-expanded', 'false');
        wrapper.appendChild(head);

        function setExpanded(next) {
            expanded = next;
            if (next) {
                openGroup();
                if (!built) {
                    item.render(body, item);
                    built = true;
                }
            }
            marker.textContent = next ? '▾' : '▸';
            head.setAttribute('aria-expanded', String(next));
            body.hidden = !next;
            if (summary) {
                summary.hidden = next;
            }
        }

        body.hidden = true;
        wrapper.appendChild(body);
        if (startExpanded) {
            setExpanded(true);
        }

        anchors.set(item.id, { row: wrapper, expand: () => setExpanded(true) });
        return wrapper;
    }

    function renderGroup(group, items, { startOpen }) {
        const section = el('section', 'me-ref-group');
        const bodyId = `me-ref-group-body-${++itemCounter}`;
        const head = button('me-ref-group-head', '', () => toggle());
        head.setAttribute('aria-controls', bodyId);
        const marker = el('span', 'me-ref-marker', startOpen ? '▾' : '▸');
        marker.setAttribute('aria-hidden', 'true');
        head.appendChild(marker);
        head.appendChild(el('span', 'me-ref-group-title', group.title));
        head.appendChild(el('span', 'me-ref-group-count', String(items.length)));
        head.setAttribute('aria-expanded', String(startOpen));
        const body = el('div', 'me-ref-group-body');
        body.id = bodyId;
        body.hidden = !startOpen;
        let open = startOpen;
        function setOpen(next) {
            open = next;
            marker.textContent = open ? '▾' : '▸';
            head.setAttribute('aria-expanded', String(open));
            body.hidden = !open;
        }
        function toggle() {
            setOpen(!open);
        }
        section.append(head, body);
        for (const item of items) {
            body.appendChild(renderItem(item, () => setOpen(true), false));
        }
        return { section, open: () => setOpen(true) };
    }

    function renderChips() {
        chips.replaceChildren();
        const keys = ['all', ...groups.map(group => group.key)];
        if (activeFilter !== 'all' && !keys.includes(activeFilter)) {
            activeFilter = 'all';
        }
        uiState.referenceFilter = activeFilter;
        for (const key of keys) {
            const chip = button('me-chip', key === 'all' ? 'All' : chipLabel(key), () => {
                activeFilter = key;
                uiState.referenceFilter = key;
                draw();
            });
            chip.setAttribute('aria-pressed', String(key === activeFilter));
            chips.appendChild(chip);
        }
    }

    function draw() {
        results.replaceChildren();
        anchors.clear();
        const query = foldSearchText(search.value).trim();
        const searching = query.length > 0;
        let shown = 0;

        for (const group of groups) {
            if (activeFilter !== 'all' && activeFilter !== group.key) {
                continue;
            }
            const items = searching ? group.items.filter(item => item.haystack.includes(query)) : group.items;
            if (!items.length) {
                continue;
            }
            shown += items.length;
            const open = searching || activeFilter !== 'all';
            const rendered = renderGroup(group, items, { startOpen: open });
            // A single search hit is almost certainly the one you meant.
            if (searching && items.length === 1) {
                anchors.get(items[0].id)?.expand();
            }
            results.appendChild(rendered.section);
        }

        if (!shown) {
            results.appendChild(el('div', 'me-empty-state',
                searching ? hostT`Nothing matches "${search.value.trim()}".` : 'Nothing to show yet.'));
        }
    }

    function refresh() {
        groups = buildGroups();
        renderChips();
        draw();
    }

    function reveal(id) {
        if (!anchors.has(id)) {
            search.value = '';
            uiState.referenceQuery = '';
            activeFilter = 'all';
            uiState.referenceFilter = 'all';
            refresh();
        }
        const anchor = anchors.get(id);
        if (!anchor) {
            return;
        }
        anchor.expand();
        anchor.row.scrollIntoView({ block: 'nearest' });
        anchor.row.classList.add('me-ref-flash');
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => anchor.row.classList.remove('me-ref-flash'), 1200);
    }

    function focusMacro(name) {
        const key = String(name).toLowerCase();
        const id = anchors.has(`macro:${key}`) || !anchors.has(`macro:me-${key}`)
            ? `macro:${key}`
            : `macro:me-${key}`;
        reveal(id);
    }

    function focusTopic(id) {
        reveal(`topic:${id}`);
    }

    search.addEventListener('input', () => {
        uiState.referenceQuery = search.value;
        draw();
    });
    search.addEventListener('keydown', event => {
        if (event.key === 'Escape' && search.value) {
            event.stopPropagation();
            search.value = '';
            uiState.referenceQuery = '';
            draw();
        }
    });

    refresh();
    return {
        focusTopic,
        focusMacro,
        refresh,
        destroy() {
            clearTimeout(flashTimer);
        },
    };
}
