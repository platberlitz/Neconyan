import { main_api, this_chid } from '../script.js';
import { selected_group } from './group-chats.js';
import { promptManager, oai_settings } from './openai.js';
import { eventSource, event_types } from './events.js';
import { accountStorage } from './util/AccountStorage.js';
import { t } from './i18n.js';
import { getPinnedPromptRows, resolveChatWidgetLayout } from './pinned-prompt-toggles.js';

const COLLAPSED_KEY = 'neconyan-pinned-prompts-collapsed';
let controller;

/** Small, dependency-injectable controller. No prompt state is owned by the dock. */
export function createChatWidgets({ getState, events = eventSource, types = event_types, storage = accountStorage,
    doc = document, win = window }) {
    const desktop = win.matchMedia('(min-width: 769px)');
    const host = doc.getElementById('sheld');
    const link = doc.getElementById('neconyan-chat-widgets-stylesheet');
    const rows = new Map();
    // Long option sets opened here; the prompt list keeps its own.
    const openSets = new Set();
    let aside, section, heading, summary, preset, collapse, list;
    let disposed = false, scheduled = false, switching = false, stylesReady = false;
    let collapsed = false, storageRead = false;
    let hostWidth = host?.getBoundingClientRect().width ?? 0;
    const bindings = [];

    const setText = (node, value) => { if (node.textContent !== value) node.textContent = value; };
    const setAttribute = (node, name, value) => { if (node.getAttribute(name) !== value) node.setAttribute(name, value); };

    function remove() {
        aside?.remove();
        aside = null;
        rows.clear();
        host?.removeAttribute('data-neconyan-chat-widgets');
    }

    function schedule() {
        if (scheduled || disposed) return;
        scheduled = true;
        win.queueMicrotask(() => { scheduled = false; refresh(); });
    }

    function canAct(item, scope) {
        const current = getState();
        return Boolean(aside && scope && item.parentElement === list && !switching && desktop.matches && current.mode === 'roleplay' && current.hasChat && current.api === 'openai' && current.manager === scope.manager &&
            doc.body.classList.contains('neconyan') && !doc.body.classList.contains('neconyan-home-visible') && !doc.body.classList.contains('sbterm') &&
            current.name === scope.name && current.manager.isPromptScopeCurrent(scope));
    }

    function createRow(identifier) {
        const item = doc.createElement('div');
        item.className = 'nn-pinned-item';
        item.dataset.pmIdentifier = identifier;
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'nn-pinned-switch';
        button.setAttribute('role', 'switch');
        button.setAttribute('data-i18n-ignore', '');
        button.dataset.promptIdentifier = identifier;
        const name = doc.createElement('span');
        name.className = 'nn-pinned-name';
        name.setAttribute('data-i18n-ignore', '');
        const status = doc.createElement('span');
        status.className = 'nn-pinned-state';
        status.setAttribute('aria-hidden', 'true');
        button.append(name, status);
        button.addEventListener('click', () => {
            const scope = button.promptScope;
            if (canAct(item, scope)) scope.manager.setPromptEnabled(scope.prompt.identifier, !scope.entry.enabled);
        });
        const options = doc.createElement('div');
        options.className = 'nn-pinned-options';
        options.setAttribute('role', 'group');
        options.setAttribute('data-i18n-ignore', '');
        options.hidden = true;
        options.addEventListener('click', event => {
            if (canAct(item, button.promptScope)) return;
            event.preventDefault();
            event.stopPropagation();
        }, true);
        item.append(button, options);
        return { item, button, options, html: '' };
    }

    function refreshOptions(entry, scope, previous) {
        const { item, options } = entry;
        const { manager } = scope;
        const html = manager.getPromptOptionsHtml(scope.prompt, openSets);
        // The chips act on the prompt they were bound to, so an equal-looking replacement needs new ones.
        const rebound = previous && (previous.manager !== manager || previous.name !== scope.name || previous.prompt !== scope.prompt ||
            previous.entry !== scope.entry || String(previous.character?.id) !== String(scope.character?.id));
        if (html !== entry.html || (html && rebound)) {
            const focus = manager.getPromptOptionFocus(options);
            options.innerHTML = html;
            options.hidden = !html;
            item.classList.toggle('has-options', Boolean(html));
            entry.html = html;
            manager.bindPromptOptionControls(options, { openSets, refresh: schedule });
            if (focus) manager.focusPromptOption(options, focus);
        }
        if (html) setAttribute(options, 'aria-label', scope.prompt.name);
    }

    function mount() {
        aside = doc.createElement('aside');
        aside.id = 'neconyan-chat-widgets';
        aside.hidden = true;
        aside.setAttribute('aria-labelledby', 'neconyan-pinned-prompts-heading');
        section = doc.createElement('section');
        section.id = 'neconyan-pinned-prompts';
        const header = doc.createElement('div');
        header.className = 'nn-pinned-header';
        heading = doc.createElement('h2');
        heading.id = 'neconyan-pinned-prompts-heading';
        heading.dataset.i18n = 'Pinned prompts';
        heading.textContent = t`Pinned prompts`;
        summary = doc.createElement('small');
        summary.className = 'nn-pinned-summary';
        collapse = doc.createElement('button');
        collapse.type = 'button';
        collapse.className = 'menu_button nn-pinned-collapse';
        collapse.setAttribute('aria-controls', 'neconyan-pinned-prompts-content');
        collapse.addEventListener('click', () => {
            collapsed = !collapsed;
            storage.setItem(COLLAPSED_KEY, String(collapsed));
            refresh();
        });
        header.append(heading, summary, collapse);
        const content = doc.createElement('div');
        content.id = 'neconyan-pinned-prompts-content';
        preset = doc.createElement('div');
        preset.className = 'nn-pinned-preset';
        preset.setAttribute('data-i18n-ignore', '');
        list = doc.createElement('div');
        list.className = 'nn-pinned-list';
        content.append(preset, list);
        section.append(header, content);
        aside.append(section);
        host.prepend(aside);
    }

    function refresh() {
        if (disposed) return;
        const state = getState();
        const projected = getPinnedPromptRows(state.manager);
        const visible = host && stylesReady && desktop.matches && !switching && !state.manager?.isPresetChanging && storage.isReady &&
            doc.body.classList.contains('neconyan') && !doc.body.classList.contains('neconyan-home-visible') &&
            !doc.body.classList.contains('sbterm') && state.mode === 'roleplay' && state.hasChat && state.api === 'openai' && projected.length;
        if (!visible) { remove(); return; }
        if (!storageRead) {
            collapsed = storage.getItem(COLLAPSED_KEY) === 'true';
            storageRead = true;
        }
        if (!aside) mount();
        const layout = resolveChatWidgetLayout({ hostWidth, collapsed });
        if (host.getAttribute('data-neconyan-chat-widgets') !== layout) host.setAttribute('data-neconyan-chat-widgets', layout);
        setAttribute(section, 'data-collapsed', String(collapsed));
        const content = doc.getElementById('neconyan-pinned-prompts-content');
        if (content.hidden !== collapsed) content.hidden = collapsed;
        setText(heading, t`Pinned prompts`);
        setText(summary, t`${projected.filter(row => row.enabled).length}/${projected.length} on`);
        setText(preset, state.name);
        setAttribute(preset, 'title', state.name);
        setAttribute(collapse, 'aria-expanded', String(!collapsed));
        const action = collapsed ? t`Expand pinned prompts` : t`Collapse pinned prompts`;
        setAttribute(collapse, 'title', action);
        setAttribute(collapse, 'aria-label', action);
        setText(collapse, collapsed ? '⌄' : '⌃');
        const wanted = new Set(projected.map(row => row.identifier));
        for (const [identifier, { item }] of rows) {
            if (!wanted.has(identifier)) { item.remove(); rows.delete(identifier); }
        }
        projected.forEach((row, index) => {
            let entry = rows.get(row.identifier);
            if (!entry) rows.set(row.identifier, entry = createRow(row.identifier));
            const { item, button } = entry;
            const previous = button.promptScope;
            button.promptScope = { manager: state.manager, name: state.name, character: state.manager.activeCharacter, prompt: row.prompt, entry: row.entry };
            if (button.getAttribute('aria-checked') !== String(row.enabled)) button.setAttribute('aria-checked', String(row.enabled));
            setAttribute(button, 'aria-label', row.name);
            setAttribute(button, 'title', row.name);
            setText(button.firstElementChild, row.name);
            setText(button.lastElementChild, row.enabled ? t`On` : t`Off`);
            if (item.classList.contains('is-off') === Boolean(row.enabled)) item.classList.toggle('is-off', !row.enabled);
            refreshOptions(entry, button.promptScope, previous);
            if (list.children[index] !== item) list.insertBefore(item, list.children[index] ?? null);
        });
        if (aside.hidden) aside.hidden = false;
    }

    const beforePreset = () => { switching = true; openSets.clear(); remove(); };
    const afterPreset = () => { switching = false; schedule(); };
    for (const key of ['PROMPT_MANAGER_UPDATED', 'CHAT_CHANGED', 'CHAT_LOADED', 'CHATCOMPLETION_SOURCE_CHANGED', 'CHATCOMPLETION_MODEL_CHANGED', 'MAIN_API_CHANGED',
        'SETTINGS_LOADED_AFTER', 'SETTINGS_UPDATED', 'PRESET_RENAMED', 'PRESET_DELETED', 'APP_READY']) {
        events.on(types[key], schedule);
        bindings.push([types[key], schedule]);
    }
    events.on(types.OAI_PRESET_CHANGED_BEFORE, beforePreset);
    events.on(types.OAI_PRESET_CHANGED_AFTER, afterPreset);
    const presetChanged = data => { if (data?.apiId === 'openai') afterPreset(); };
    events.on(types.PRESET_CHANGED, presetChanged);
    bindings.push([types.OAI_PRESET_CHANGED_BEFORE, beforePreset], [types.OAI_PRESET_CHANGED_AFTER, afterPreset], [types.PRESET_CHANGED, presetChanged]);
    const mediaChanged = () => { if (!desktop.matches) remove(); else refresh(); };
    desktop.addEventListener('change', mediaChanged);
    const bodyObserver = new win.MutationObserver(schedule);
    bodyObserver.observe(doc.body, { attributes: true, attributeFilter: ['class', 'data-neconyan-chat-mode'] });
    const resize = new win.ResizeObserver(entries => {
        const entry = entries[0];
        hostWidth = entry?.borderBoxSize?.[0]?.inlineSize ?? host.getBoundingClientRect().width;
        schedule();
    });
    if (host) resize.observe(host, { box: 'border-box' });
    const windowEvents = ['neconyan:home-hidden', 'sb:conversation-workspace-state-changed', 'neconyan:hopper-state-changed', 'neconyan:story-state-changed'];
    windowEvents.forEach(event => win.addEventListener(event, schedule));
    const styleLoaded = () => {
        stylesReady = Boolean(link?.rel === 'stylesheet' && link.sheet);
        schedule();
    };
    const styleFailed = () => { stylesReady = false; remove(); };
    if (link) {
        link.addEventListener('load', styleLoaded);
        link.addEventListener('error', styleFailed);
        link.rel = 'stylesheet';
        link.media = link.dataset.sbMedia || 'all';
        link.dataset.sbStyleActivated = 'true';
        styleLoaded();
    }
    refresh();
    return { refresh, dispose() {
        disposed = true;
        remove();
        bodyObserver.disconnect();
        resize.disconnect();
        desktop.removeEventListener('change', mediaChanged);
        bindings.forEach(([event, listener]) => events.removeListener(event, listener));
        windowEvents.forEach(event => win.removeEventListener(event, schedule));
        link?.removeEventListener('load', styleLoaded);
        link?.removeEventListener('error', styleFailed);
    } };
}

export function initChatWidgets({ getMode }) {
    if (!controller) controller = createChatWidgets({ getState: () => ({ manager: promptManager, name: oai_settings.preset_settings_openai,
        mode: getMode(), api: main_api, hasChat: Boolean(selected_group || this_chid !== undefined && this_chid !== null) }) });
    controller.refresh();
    return controller;
}
