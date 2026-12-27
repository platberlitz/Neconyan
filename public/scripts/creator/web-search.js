import { WEB_SEARCH_KEYS, WEB_SEARCH_PROVIDERS } from '../scratchpad/web-search-providers.js';
import { element, button } from './fields.js';
import { rendered, shownReason, translate } from './captions.js';
import { formatLocaleSlots } from '../localization-format.js';
import { uiText } from '../ui-text.js';

/*
 * Web search for Catelier. The provider, its addresses and its keys are the account-wide Scratchpad
 * configuration, saved once in Context or in the compact form below. Only the search queries reach the search
 * service: the card, the Dossier, lorebooks and notes stay on this server, and keys never leave it.
 */

export const CREATOR_WEB_HELP = uiText('Web search reads the public web before an AI request, so replies can use current facts. Only the search queries reach the search service. It never sees the card, Dossier, lorebooks or notes, and the keys stay in the key manager. The provider is shared with Scratchpad, so you set it up once.');

/** The pressed state and the label follow the same three states as Scratchpad's Web button. */
export function setCreatorWebToggle(node, { enabled = false, configured = false } = {}) {
    if (!node) return;
    node.setAttribute('aria-pressed', String(Boolean(enabled)));
    // The page localiser sees added nodes, not changed attributes, so a repaint needs the caption translated here.
    node.title = enabled ? translate('Web search is on for this draft')
        : configured ? translate('Search the web for AI requests in this draft') : translate('Set up web search');
    node.setAttribute('aria-label', node.title);
}

export function creatorSafeWebUrl(value) {
    try {
        const url = new URL(String(value ?? ''));
        return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password ? url.href : '';
    } catch {
        return '';
    }
}

/** Collapsible list of the queries and numbered links a reply used. Opens by itself when something went wrong. */
export function renderCreatorWebSources(metadata) {
    const details = element('details', 'creator-web-sources');
    details.dataset.creatorWebSources = '';
    const sources = Array.isArray(metadata?.sources) ? metadata.sources.filter(item => item && creatorSafeWebUrl(item.url)) : [];
    const error = typeof metadata?.error === 'string' && metadata.error ? metadata.error : '';
    const queries = [...new Set([...(Array.isArray(metadata?.queries) ? metadata.queries : []), metadata?.query ?? ''].filter(item => typeof item === 'string' && item))];
    details.open = Boolean(error) || !sources.length;
    details.append(element('summary', '', error || !sources.length ? 'Web search' : `Sources (${sources.length})`));
    if (queries.length) details.append(rendered(element('p', 'creator-muted creator-web-query', `${queries.length === 1 ? translate('Search query') : translate('Search queries')}: ${queries.join('; ')}`)));
    if (error) details.append(rendered(element('p', 'creator-web-error', formatLocaleSlots(translate('Web search failed: ${0}'), shownReason(error)))));
    if (sources.length) {
        const list = element('ol', 'creator-web-source-list');
        sources.forEach((item, index) => {
            const link = document.createElement('a');
            link.href = creatorSafeWebUrl(item.url);
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.referrerPolicy = 'no-referrer';
            link.setAttribute('data-i18n-ignore', '');
            link.textContent = `[${index + 1}] ${String(item.title ?? '').trim() || item.url}`;
            const entry = element('li');
            entry.append(link, element('small', 'creator-web-url', item.url));
            list.append(entry);
        });
        details.append(list);
    } else if (!error) {
        details.append(element('p', 'creator-muted', 'No web results were found for this request.'));
    }
    return details;
}

/** Places the search evidence and its acknowledgement before the request's final user message, as Scratchpad does. */
export function creatorWebMessages(messages, { prompt, acknowledgement } = {}) {
    if (!prompt || !acknowledgement || !Array.isArray(messages) || !messages.length) return messages;
    return [...messages.slice(0, -1), { role: 'user', content: prompt }, { role: 'assistant', content: acknowledgement }, messages[messages.length - 1]];
}

/** The provider state: the saved configuration and whether it is ready to use. */
export async function readCreatorWebSearch(workspace) {
    return workspace.session.request('web-search', {});
}

export async function updateCreatorWebSearch(workspace, webSearch, expectedRevision) {
    return workspace.session.request('web-search/update', { webSearch, expectedRevision });
}

/**
 * Runs web search for a browser reply. Each round asks the server for the planner messages, has the model
 * answer them with `send`, and hands the answer back to the server, which runs the queries and returns the
 * merged results. The last outcome carries the prompt text and the metadata for the Sources panel.
 */
export async function runCreatorWebSearch(workspace, { text, brief = [], send }) {
    let searched = [];
    let results = [];
    let outcome = null;
    for (let round = 0; round < 4 && searched.length < 10 && results.length < 30; round++) {
        const plan = await workspace.session.request('web-search/round', { text, brief, round, searched, results });
        if (!plan || plan.stop || !plan.messages?.length) {
            // The server stopped before planning (nothing to search for): keep its reason for the Sources panel.
            if (plan?.stop) outcome = { ...plan, results: [], sources: [] };
            break;
        }
        const reply = await send(plan.messages);
        outcome = await workspace.session.request('web-search/round', { text, brief, round, searched, results, reply });
        if (!outcome || outcome.stop) break;
        searched = outcome.searched ?? searched;
        results = outcome.results ?? results;
    }
    return outcome ?? { ok: false, error: 'Web search did not run.', searched: [], results: [], sources: [] };
}

function keyButton(key, label) {
    const node = button(translate(label), () => {}, false, 'creator-chip-btn manage-api-keys');
    node.dataset.key = key;
    node.setAttribute('data-i18n-ignore', '');
    const icon = element('i', 'fa-solid fa-key');
    icon.setAttribute('aria-hidden', 'true');
    node.prepend(icon);
    return node;
}

/**
 * The compact provider form, the same settings as Scratchpad's Context panel. `state` is the answer of
 * readCreatorWebSearch; `onSaved` runs after a successful save or refresh so the toggle can update.
 */
export function renderCreatorWebSettings(workspace, { state, onSaved = () => {} } = {}) {
    const panel = element('div', 'creator-fieldset creator-web-settings');
    panel.dataset.creatorWebSettings = '';
    const status = element('p', 'creator-muted creator-web-status');
    status.setAttribute('role', 'status');
    const saved = state?.webSearch ?? {};
    // The latest answer from the server, replaced by each save and refresh so the status line follows it.
    let current = state;
    const say = (message, error = false) => {
        status.textContent = message;
        status.classList.toggle('creator-error', error);
    };
    const readyMessage = () => {
        const readiness = current?.readiness ?? {};
        return readiness.configured ? 'Ready. Search queries come from your request.' : readiness.message || 'Save a provider to use web search.';
    };

    const provider = document.createElement('select');
    provider.id = 'creator-web-search-provider';
    provider.className = 'text_pole';
    for (const [id, label] of WEB_SEARCH_PROVIDERS) provider.append(new Option(label, id));
    provider.value = saved.provider || 'off';
    const urlInput = document.createElement('input');
    urlInput.id = 'creator-web-search-searxng';
    urlInput.type = 'url';
    urlInput.className = 'text_pole';
    urlInput.placeholder = 'https://search.example.com/searxng';
    urlInput.value = saved.searxngUrl ?? '';
    const customInput = document.createElement('input');
    customInput.id = 'creator-web-search-custom';
    customInput.type = 'url';
    customInput.className = 'text_pole';
    customInput.placeholder = 'https://search.example.com/api?q={query}&limit={count}';
    customInput.value = saved.customUrl ?? '';
    const headerInput = document.createElement('input');
    headerInput.id = 'creator-web-search-custom-header';
    headerInput.type = 'text';
    headerInput.className = 'text_pole';
    headerInput.placeholder = 'Authorization';
    headerInput.setAttribute('autocomplete', 'off');
    headerInput.setAttribute('spellcheck', 'false');
    headerInput.value = saved.customHeader ?? '';
    const results = document.createElement('select');
    results.id = 'creator-web-search-results';
    results.className = 'text_pole';
    for (let count = 1; count <= 30; count++) results.append(new Option(String(count), String(count)));
    results.value = String(saved.results || 5);

    const field = (label, input, hint = '') => {
        const wrap = element('div', 'creator-field creator-field-compact');
        const caption = element('label', '', label);
        caption.htmlFor = input.id;
        wrap.append(caption, input);
        if (hint) wrap.append(element('p', 'creator-muted creator-field-hint', hint));
        return wrap;
    };
    const perProvider = element('div', 'creator-web-per-provider');
    const showProvider = () => {
        perProvider.replaceChildren();
        const key = WEB_SEARCH_KEYS[provider.value];
        if (key) perProvider.append(keyButton(key.key, key.label));
        if (provider.value === 'searxng') perProvider.append(field('SearXNG address', urlInput, 'Keep the base path. JSON output must be enabled in SearXNG.'));
        if (provider.value === 'custom') {
            perProvider.append(
                field('Custom search address', customInput, uiText('Put {query} where the search words go and {count} where the number of results goes.')),
                field('Key header', headerInput, 'Authorization sends the key as Bearer. Any other header sends the key as it is.'),
            );
        }
    };
    provider.addEventListener('change', () => {
        showProvider();
        say('Not saved yet.');
    });
    showProvider();
    say(readyMessage());

    const readDraft = () => ({ provider: provider.value, searxngUrl: urlInput.value.trim(), customUrl: customInput.value.trim(), customHeader: headerInput.value.trim(), results: Number(results.value) || 5 });
    const save = button('Save web search', () => workspace.run(async () => {
        save.disabled = true;
        try {
            const next = await updateCreatorWebSearch(workspace, readDraft(), current?.webSearch?.revision);
            current = next;
            workspace.webSearchState = next;
            say(readyMessage());
            onSaved(next);
        } catch (error) {
            say(error?.message ? String(error.message) : 'Web search settings could not be saved.', true);
        } finally {
            save.disabled = false;
        }
    }), true, 'creator-chip-btn');
    const refresh = button('Check again', () => workspace.run(async () => {
        try {
            const next = await readCreatorWebSearch(workspace);
            current = next;
            workspace.webSearchState = next;
            say(readyMessage());
            onSaved(next);
        } catch {
            say('Web search settings could not be loaded. Check them in Scratchpad Context.', true);
        }
    }), false, 'creator-chip-btn');
    const actions = element('div', 'creator-actions creator-actions--pair');
    actions.append(save, refresh);
    panel.append(
        element('p', 'creator-muted', 'The provider is shared with Scratchpad. Set it up once here or in Scratchpad Context; API keys stay in the key manager on this server.'),
        field('Provider', provider),
        perProvider,
        field('Results to gather', results),
        actions,
        status,
    );
    return panel;
}

/**
 * The globe button for a draft plus the setup form it opens. The form is built on demand, so nothing is
 * fetched until the button is used. `onChange` runs after the draft setting changes.
 */
export function renderCreatorWeb(workspace, { onChange = () => {} } = {}) {
    const toggle = button('', () => workspace.run(async () => {
        if (workspace.session.draft.webSearch === true) return disable();
        await refresh();
        if (state?.readiness?.configured === true) return enable();
        showSettings();
        paint();
    }), false, 'creator-chip-btn creator-web-toggle');
    toggle.dataset.creatorWebToggle = '';
    toggle.setAttribute('aria-pressed', 'false');
    const icon = element('i', 'fa-solid fa-globe');
    icon.setAttribute('aria-hidden', 'true');
    toggle.append(icon, element('span', '', 'Web search'));
    const panel = element('div', 'creator-web-panel');
    let state = workspace.webSearchState ?? null;
    let loading = null;
    const paint = () => {
        const enabled = workspace.session.draft.webSearch === true;
        setCreatorWebToggle(toggle, { enabled, configured: state?.readiness?.configured === true });
    };
    const refresh = () => {
        loading ??= readCreatorWebSearch(workspace)
            .then(next => { state = next; workspace.webSearchState = next; })
            .catch(() => { state = null; })
            .finally(() => { loading = null; if (toggle.isConnected) paint(); });
        return loading;
    };
    const enable = () => {
        // The redraw replaces this block, so the setup form closes with it.
        if (!workspace.edit(next => { next.webSearch = true; }, true, { record: false })) return;
        onChange();
        workspace.status('Web search is on for this draft. AI requests search the web first.');
    };
    const disable = () => {
        if (!workspace.edit(next => { next.webSearch = false; }, true, { record: false })) return;
        onChange();
        workspace.status('Web search is off for this draft.');
    };
    const showSettings = () => {
        // The form opens with its own explanation and a status line saying what is still missing.
        panel.replaceChildren();
        // Saving a ready provider finishes the setup the toggle was pressed for, so the search switches on.
        panel.append(renderCreatorWebSettings(workspace, { state, onSaved: next => {
            state = next;
            if (next?.readiness?.configured === true) return enable();
            paint();
            onChange();
        } }));
    };
    paint();
    if (!state) refresh();
    return { toggle, panel, refresh };
}
