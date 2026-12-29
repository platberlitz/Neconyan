import {
    getNeconyanLorebookFolders,
    getWorldInfoEditorBookName,
    updateNeconyanLorebookFolders,
    world_names,
} from './world-info.js';
import { createNeconyanFolder, moveNeconyanLorebook } from './neconyan-lorebook-folders.js';
import { mountLorebookToolbarSeats, syncLorebookToolbarSeats } from './neconyan-lorebook-toolbar.js';
import { getCurrentLocale, t, translate } from './i18n.js';
import { formatInterfaceCount } from './localization-format.js';
import { callGenericPopup, POPUP_RESULT, POPUP_TYPE } from './popup.js';
import { initModelRotation, mountModelRotationPanel } from './neconyan-model-rotation.js';
import { filterAndRankLorebooks } from './util/lorebook-fuzzy-search.js';
import { shownError } from './shown-error.js';

const nativeState = {
    characterRoot: null,
    lorebookRoot: null,
    modelRoot: null,
    lorebookFolder: 'all',
    lorebookQuery: '',
    lorebookSelected: '',
    lorebookBrowsing: false,
};

function element(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

function button(label, className = '') {
    const node = element('button', className, label);
    node.type = 'button';
    return node;
}

function getLorebookNames() {
    const names = world_names;
    return Array.isArray(names) ? names.map(name => String(name ?? '')).filter(Boolean) : [];
}

function selectLorebook(name) {
    const select = document.getElementById('world_editor_select');
    const index = getLorebookNames().indexOf(name);
    if (!(select instanceof HTMLSelectElement) || index < 0) return;
    nativeState.lorebookSelected = name;
    nativeState.lorebookBrowsing = false;
    if (select.value === String(index) && getWorldInfoEditorBookName() === name) {
        renderLorebookLibrary(document.getElementById('neconyan-lorebook-library'));
        return;
    }
    select.value = String(index);
    select.dispatchEvent(new Event('change', { bubbles: true }));
}

function createCharacterLibraryHeader(listRoot, root) {
    let header = listRoot.querySelector(':scope > #neconyan-character-library');
    if (!(header instanceof HTMLElement)) {
        header = element('section', 'neconyan-native-library neconyan-character-library');
        header.id = 'neconyan-character-library';
        header.setAttribute('aria-label', 'Character library controls');
        listRoot.prepend(header);
    }

    const panel = root?.closest?.('#right-nav-panel') ?? document.getElementById('right-nav-panel');
    panel?.classList.add('neconyan-character-workspace');
    const legacyNavWrapper = panel?.querySelector('.sb-character-shell-nav-wrapper');
    const nav = header.querySelector(':scope .sb-character-native-nav')
        ?? legacyNavWrapper?.querySelector('.sb-character-shell-nav');
    if (nav instanceof HTMLElement) {
        nav.classList.add('sb-character-native-nav');
        nav.classList.add('neconyan-character-native-nav');
        const navWrapper = legacyNavWrapper ?? nav.closest('.sb-character-shell-nav-wrapper');
        if (navWrapper instanceof HTMLElement) {
            navWrapper.classList.add('neconyan-character-native-nav-wrapper');
            if (navWrapper.parentElement !== panel) panel?.prepend(navWrapper);
        } else if (nav.parentElement !== panel) {
            panel?.prepend(nav);
        }
        const editorTab = nav.querySelector('[data-sb-character-tab="editor"]');
        if (editorTab instanceof HTMLElement) editorTab.hidden = true;
        nav.querySelector('[data-sb-character-tab="world-info"]')?.setAttribute('hidden', '');
    }

    const fixedTop = listRoot.querySelector(':scope > #charListFixedTop');
    if (fixedTop instanceof HTMLElement && fixedTop.parentElement !== header) {
        header.append(fixedTop);
    }
    let filters = header.querySelector('.neconyan-character-filters');
    if (!filters) {
        filters = element('details', 'neconyan-character-filters');
        const summary = element('summary', 'neconyan-character-filters-summary');
        summary.append(element('i', 'fa-solid fa-sliders', ''), element('span', '', 'Filter and organise'));
        filters.append(summary);
        header.append(filters);
    }
    for (const control of [listRoot.querySelector('.rm_tag_controls'), listRoot.querySelector('#character_sort_order')]) {
        if (control && control.parentElement !== filters) filters.append(control);
    }
    if (!(header.querySelector(':scope > .neconyan-native-library-hint') instanceof HTMLElement)) {
        header.appendChild(element('span', 'neconyan-native-library-hint', 'Your character library'));
    }
    let footer = header.querySelector('.neconyan-character-library-footer');
    if (!footer) {
        footer = element('div', 'neconyan-character-library-footer');
        header.append(footer);
    }
    if (filters.parentElement !== footer) footer.prepend(filters);
    const secondary = header.querySelector('.sb-character-library-secondary-actions');
    if (secondary && secondary.parentElement !== filters) filters.append(secondary);
    const pagination = listRoot.querySelector('#rm_print_characters_pagination');
    if (pagination && pagination.parentElement !== footer) footer.append(pagination);
    return header;
}

function syncCharacterLibraryHeader() {
    const listRoot = document.getElementById('rm_characters_block');
    const header = listRoot?.querySelector(':scope > #neconyan-character-library');
    if (!(header instanceof HTMLElement)) return;
    const panel = document.getElementById('right-nav-panel');
    const menuType = panel?.dataset.menuType || 'characters';
    header.hidden = !['characters', 'groups'].includes(menuType);
    const total = document.getElementById('rm_print_characters_block')?.querySelectorAll('.character_select, .group_select').length;
    const hint = header.querySelector('.neconyan-native-library-hint');
    const nextText = `${total || 0} ${menuType === 'groups' ? 'groups' : 'characters'} shown`;
    if (hint instanceof HTMLElement && hint.textContent !== nextText) hint.textContent = nextText;
}

export function mountNeconyanCharacterWorkspace(root = document) {
    const listRoot = root.querySelector?.('#rm_characters_block') ?? document.getElementById('rm_characters_block');
    if (!(listRoot instanceof HTMLElement)) return;
    nativeState.characterRoot = listRoot;
    createCharacterLibraryHeader(listRoot, root);
    syncCharacterLibraryHeader();
    if (listRoot.dataset.neconyanNativeObserver !== 'true' && typeof MutationObserver !== 'undefined') {
        listRoot.dataset.neconyanNativeObserver = 'true';
        new MutationObserver(syncCharacterLibraryHeader).observe(listRoot, { childList: true, subtree: true });
    }
    const panel = root?.closest?.('#right-nav-panel') ?? document.getElementById('right-nav-panel');
    if (panel instanceof HTMLElement && panel.dataset.neconyanNativeViewObserver !== 'true' && typeof MutationObserver !== 'undefined') {
        panel.dataset.neconyanNativeViewObserver = 'true';
        new MutationObserver(syncCharacterLibraryHeader).observe(panel, { attributes: true, attributeFilter: ['data-menu-type'] });
    }
}

function ensureModelPresetWorkspace(config) {
    const presets = config.querySelector('#respective-presets-block');
    if (!(presets instanceof HTMLElement)) return;
    let workspace = config.querySelector(':scope > #neconyan-model-presets-workspace');
    if (!(workspace instanceof HTMLElement)) {
        workspace = element('section', 'neconyan-model-native-page');
        workspace.id = 'neconyan-model-presets-workspace';
        workspace.setAttribute('aria-label', 'Saved model presets');
        const heading = element('div', 'neconyan-model-native-heading');
        heading.append(element('span', 'neconyan-native-kicker', 'Presets'), element('h3', '', 'Saved writing setup'));
        workspace.appendChild(heading);
        config.prepend(workspace);
    }
    if (presets.parentElement !== workspace) workspace.appendChild(presets);
    organizePresetActions(presets);
}

const PRESET_MAIN_ACTIONS = '[id^="update_"], [id^="new_"], #create_oai_preset, [data-preset-manager-update], [data-preset-manager-new], input';

function presetActionRank(action) {
    if (action.matches('[id^="import_"], [data-preset-manager-import]')) return 0;
    if (action.matches('[id^="export_"], [data-preset-manager-export]')) return 1;
    if (action.matches('[data-preset-manager-rename]')) return 2;
    if (action.matches('[id^="delete_"], [data-preset-manager-delete]')) return 4;
    if (action.matches('[data-preset-manager-delete-all]')) return 5;
    if (action.matches('#check_oai_preset_update')) return 6;
    return 3;
}

/** Keeps the everyday preset buttons in view and moves the rest, handlers included, under More. */
function organizePresetActions(presets) {
    for (const row of presets.querySelectorAll('.sb-preset-bar-row')) {
        const actions = row.querySelector(':scope > .sb-preset-actions');
        if (!actions || row.querySelector('.sb-preset-more-toggle')) continue;
        const secondary = [...actions.children].filter(action => !action.matches(PRESET_MAIN_ACTIONS));
        if (!secondary.length) continue;

        const more = element('div', 'sb-preset-actions sb-preset-more-actions');
        more.id = `sb-preset-more-${row.closest('[id$="-presets"]')?.id ?? 'presets'}`;
        more.hidden = true;
        more.setAttribute('role', 'group');
        more.setAttribute('aria-label', t`More preset actions`);
        more.append(...secondary.sort((a, b) => presetActionRank(a) - presetActionRank(b)));

        const toggle = button('', 'menu_button sb-preset-more-toggle');
        const label = element('span', '', t`More`);
        const icon = element('i', 'fa-solid fa-chevron-down');
        icon.setAttribute('aria-hidden', 'true');
        toggle.append(label, icon);
        toggle.setAttribute('aria-expanded', 'false');
        toggle.setAttribute('aria-controls', more.id);
        toggle.addEventListener('click', () => {
            const open = more.hidden;
            more.hidden = !open;
            toggle.setAttribute('aria-expanded', String(open));
            icon.classList.toggle('fa-chevron-down', !open);
            icon.classList.toggle('fa-chevron-up', open);
        });
        actions.append(toggle);
        row.append(more);
    }
}

async function clearCustomConnectionFields() {
    // Neconyan: 'New endpoint' wipes the URL and model; ask first when there is something to lose.
    const url = document.getElementById('custom_api_url_text');
    const model = document.getElementById('custom_model_id');
    const hasContent = (url instanceof HTMLInputElement && url.value.trim()) || (model instanceof HTMLInputElement && model.value.trim());
    if (hasContent) {
        const confirmed = await callGenericPopup(t`Clear the current endpoint URL, model and key to start a new endpoint? Saved profiles are not affected.`, POPUP_TYPE.CONFIRM);
        if (confirmed !== POPUP_RESULT.AFFIRMATIVE) return;
    }
    for (const id of ['custom_endpoint_preset_name', 'custom_api_url_text', 'api_key_custom', 'custom_model_id']) {
        const input = document.getElementById(id);
        if (input instanceof HTMLInputElement) {
            input.value = '';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }
    }
    const select = document.getElementById('custom_endpoint_preset');
    if (select instanceof HTMLSelectElement) {
        select.value = 'None';
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }
}

function ensureCustomConnectionWorkflow(customForm) {
    const drawerContent = customForm.querySelector('.inline-drawer-content');
    const row = customForm.querySelector('#custom_endpoint_preset')?.closest('.openai_logit_bias_preset_form');
    const nameInput = customForm.querySelector('#custom_endpoint_preset_name');
    if (!(drawerContent instanceof HTMLElement) || !(row instanceof HTMLElement) || !(nameInput instanceof HTMLElement)) return;
    let section = drawerContent.querySelector(':scope > .neconyan-saved-connections');
    if (!(section instanceof HTMLElement)) {
        section = element('section', 'neconyan-saved-connections');
        section.setAttribute('aria-label', t`Custom endpoint profiles`);
        const heading = element('div', 'neconyan-model-native-heading');
        heading.append(element('span', 'neconyan-native-kicker', t`Connections`), element('h4', '', t`Custom endpoints`));
        const actions = element('div', 'neconyan-saved-connection-actions');
        const fresh = button(t`New endpoint`, 'menu_button menu_button_icon');
        fresh.innerHTML = '<i class="fa-solid fa-file-circle-plus" aria-hidden="true"></i>';
        fresh.append(element('span', '', t`New endpoint`));
        fresh.addEventListener('click', clearCustomConnectionFields);
        actions.appendChild(fresh);
        section.append(heading, actions);
        drawerContent.prepend(section);
    }
    if (row.parentElement !== section) section.appendChild(row);
    let nameLabel = section.querySelector('label[for="custom_endpoint_preset_name"]');
    if (!nameLabel) {
        nameLabel = element('label', '', t`Endpoint name`);
        nameLabel.htmlFor = nameInput.id;
        section.append(nameLabel);
        customForm.querySelector('[data-i18n="Profile Name"]')?.classList.add('neconyan-relocated-label');
    }
    const nameHost = nameInput.closest('.wide100p');
    if (nameHost instanceof HTMLElement && nameHost.parentElement !== section) section.append(nameHost);
}

function organizeSavedConnections(api, page) {
    const select = api.querySelector('#connection_profiles');
    let library = page.querySelector(':scope > .neconyan-model-saved');
    if (!library) {
        library = element('aside', 'neconyan-model-saved');
        library.setAttribute('aria-label', 'Saved connections');
        page.prepend(library);
    }
    library.hidden = !select;
    page.classList.toggle('has-saved-connections', Boolean(select));
    if (!select) return;
    const owner = select.closest('.connection-profile-picker')?.parentElement;
    if (!owner) return;
    if (owner.parentElement !== library) library.append(owner);
    const title = owner.querySelector('h3 [data-i18n="Connection Profile"]');
    if (title) { title.textContent = 'Saved connections'; title.removeAttribute('data-i18n'); }
    select.setAttribute('aria-label', t`Saved connection`);
    mountModelRotationPanel(library);
    const actions = owner.querySelector('.connection-profile-actions');
    if (!actions || owner.querySelector('.neconyan-connection-management')) return;
    const management = element('details', 'neconyan-connection-management');
    management.append(element('summary', '', 'Manage connections'));
    const secondary = element('div', 'neconyan-connection-secondary');
    for (const action of [...actions.children]) {
        if (!['create_connection_profile', 'update_connection_profile'].includes(action.id)) secondary.append(action);
    }
    management.append(secondary);
    owner.append(management);
}

function organizeProviderFields(form) {
    if (form.dataset.neconyanFields === 'true') return;
    form.dataset.neconyanFields = 'true';
    for (const input of form.querySelectorAll('input[id^="api_key"], select[id*="model"], input[id*="model"]')) {
        if (!input.labels?.length && !input.hasAttribute('aria-label')) {
            input.setAttribute('aria-label', input.id.startsWith('api_key') ? t`API key` : input.tagName === 'SELECT' ? t`Available models` : t`Model ID`);
        }
    }
    const children = [...form.children];
    const modelField = 'select[id*="model"], input[id*="model"]';
    let split = children.findIndex(node => node.matches(modelField) || node.querySelector(modelField));
    if (split <= 0) return;
    while (split > 0 && children[split - 1].matches('h3, h4, .range-block-title')) split--;
    if (!split) return;
    const fields = element('div', 'neconyan-provider-fields');
    const connection = element('section', 'neconyan-provider-connection');
    connection.setAttribute('aria-label', 'Connection details');
    const model = element('section', 'neconyan-provider-model');
    model.setAttribute('aria-label', 'Model selection');
    connection.append(...children.slice(0, split));
    model.append(...children.slice(split));
    const helpNodes = [...connection.children].filter(node => node.querySelector('ol, #openai_api_usage'));
    if (helpNodes.length) {
        const help = element('details', 'neconyan-provider-help');
        help.append(element('summary', '', 'Provider help'), ...helpNodes);
        connection.append(help);
    }
    fields.append(connection, model);
    form.append(fields);
}

function organizeConnectionActions(api) {
    for (const connect of api.querySelectorAll('.api_button')) {
        const row = connect.parentElement;
        if (!row || row.classList.contains('neconyan-connect-actions') || row.tagName === 'FORM') continue;
        row.classList.add('neconyan-connect-actions');
        const parent = row.parentElement;
        if (!parent) continue;
        const status = parent.querySelector(':scope > .online_status') ?? parent.parentElement?.querySelector(':scope > .online_status');
        if (status) row.append(status);
        if (connect.id === 'api_button_openai') {
            const source = parent.querySelector('#chat_completion_source');
            source?.after(row);
            const extras = [...row.children].filter(node => !node.matches('.api_button, .api_loading, .online_status'));
            if (extras.length) {
                const more = element('details', 'neconyan-connection-tools');
                more.append(element('summary', '', 'Connection tools'), ...extras);
                row.append(more);
            }
        } else {
            parent.prepend(row);
        }
    }
}

const SIMPLE_CONNECTION_PROVIDERS = Object.freeze(['openrouter', 'openai', 'claude', 'makersuite', 'deepseek', 'custom']);
const simpleConnectionProviderLabel = value => value === 'custom' ? t`Proxy or other` : '';
const SIMPLE_CONNECTION_MODEL_FIELD = 'select[id*="model"], input[id*="model"], .nn-model-list, [id$="_model_picker"]';

function setTextOnce(node, text) {
    if (node.textContent !== text) node.textContent = text;
}

/**
 * Simple Mode shows the same connection form with only provider, key, model,
 * Connect and Test in view. Fields are marked and a stylesheet hides them (only
 * the OpenRouter sign-in button moves), so 'More connection options' and leaving
 * Simple Mode both bring the full page back as it was. Runs under the page's observer, so
 * every write is skipped when the value already matches.
 */
function syncSimpleConnections(api) {
    const stack = api.querySelector('.neconyan-model-provider-stack');
    const provider = api.querySelector('#chat_completion_source');
    if (!(stack instanceof HTMLElement) || !(provider instanceof HTMLSelectElement)) return;
    const offered = document.documentElement.classList.contains('neconyan-simple-mode')
        && api.querySelector('#main_api')?.value === 'openai';
    const short = offered && api.dataset.neconyanConnectionsAll !== 'true';

    let toggle = stack.querySelector(':scope > .neconyan-connections-more');
    if (!toggle) {
        toggle = button('', 'menu_button menu_button_icon neconyan-connections-more');
        toggle.addEventListener('click', () => {
            if (api.dataset.neconyanConnectionsAll === 'true') delete api.dataset.neconyanConnectionsAll;
            else api.dataset.neconyanConnectionsAll = 'true';
            syncSimpleConnections(api);
        });
        stack.append(toggle);
        for (const control of [provider, api.querySelector('#main_api')]) {
            control?.addEventListener('change', () => syncSimpleConnections(api));
            globalThis.jQuery?.(control).on('change', () => syncSimpleConnections(api));
        }
    }
    if (toggle.hidden !== !offered) toggle.hidden = !offered;
    setTextOnce(toggle, short ? t`More connection options` : t`Fewer connection options`);
    toggle.setAttribute('aria-expanded', String(!short));
    api.classList.toggle('neconyan-connections-short', short);

    for (const option of provider.options) {
        const simpleLabel = simpleConnectionProviderLabel(option.value);
        if (simpleLabel) {
            if (short && option.dataset.neconyanFullLabel === undefined) option.dataset.neconyanFullLabel = option.textContent;
            if (option.dataset.neconyanFullLabel !== undefined) setTextOnce(option, short ? simpleLabel : option.dataset.neconyanFullLabel);
        }
        // A provider chosen earlier stays in the list even when it is not one of the short ones.
        option.hidden = short && !SIMPLE_CONNECTION_PROVIDERS.includes(option.value) && option.value !== provider.value;
    }
    for (const group of provider.querySelectorAll('optgroup')) {
        group.hidden = short && [...group.children].every(option => option.hidden);
    }

    for (const model of api.querySelectorAll('.neconyan-provider-model')) {
        for (const child of model.children) {
            child.toggleAttribute('data-neconyan-simple-extra', !(child.matches(`h4, ${SIMPLE_CONNECTION_MODEL_FIELD}`) || child.querySelector(SIMPLE_CONNECTION_MODEL_FIELD)));
        }
    }

    const row = api.querySelector('#openai_api .neconyan-connect-actions');
    if (row && !api.querySelector('#neconyan-connection-test-result')) {
        const result = element('small', 'neconyan-connection-test-result');
        result.id = 'neconyan-connection-test-result';
        result.setAttribute('role', 'status');
        row.after(result);
    }
    // Test sits in a closed 'Connection tools' section; the short page shows it in the open,
    // and puts the OpenRouter sign-in under the key box it fills in.
    const tools = row?.querySelector('.neconyan-connection-tools');
    if (tools && short && !tools.open) {
        tools.dataset.neconyanSimpleOpened = 'true';
        tools.open = true;
    } else if (tools && !short && tools.dataset.neconyanSimpleOpened === 'true') {
        delete tools.dataset.neconyanSimpleOpened;
        tools.open = false;
    }
    const signIn = api.querySelector('.openrouter_authorize[data-source="openrouter"]');
    const keyRow = api.querySelector('#api_key_openrouter')?.parentElement;
    if (signIn && keyRow && tools) {
        if (short && signIn.previousElementSibling !== keyRow) keyRow.after(signIn);
        else if (!short && signIn.parentElement !== tools) tools.querySelector(':scope > summary')?.after(signIn);
    }
}

let simpleConnectionsWatched = false;

function watchSimpleConnections() {
    if (simpleConnectionsWatched) return;
    simpleConnectionsWatched = true;
    new MutationObserver(() => {
        const api = document.getElementById('rm_api_block');
        if (api) syncSimpleConnections(api);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
}

function ensureModelConnectionWorkspace(apiRoot) {
    const api = apiRoot.querySelector('#rm_api_block') ?? apiRoot;
    if (!(api instanceof HTMLElement)) return;
    api.classList.add('neconyan-model-connections-page');
    let page = api.querySelector(':scope > #neconyan-model-connections-native');
    if (!page) {
        page = element('section', 'neconyan-model-connections-native');
        page.id = 'neconyan-model-connections-native';
        page.setAttribute('aria-label', 'Model connections');
        const stack = api.querySelector(':scope > .flex-container');
        const title = api.querySelector(':scope > #title_api');
        api.prepend(page);
        if (title) title.hidden = true;
        if (stack) { stack.classList.add('neconyan-model-provider-stack'); page.append(stack); }
    }
    organizeSavedConnections(api, page);
    const selector = page.querySelector('#main-API-selector-block');
    if (selector) {
        selector.classList.add('neconyan-model-service-selector');
        if (!selector.querySelector('label[for="main_api"]')) {
            const label = element('label', '', 'Reply format');
            label.htmlFor = 'main_api';
            selector.prepend(label);
            selector.querySelector('#main_api')?.setAttribute('aria-label', 'Reply format');
        }
        if (!selector.querySelector(':scope > .neconyan-reply-format-help')) {
            const help = element('small', 'neconyan-reply-format-help', t`Most services use Chat Completion. Pick Text Completion for local backends such as KoboldCpp.`);
            help.id = 'neconyan-reply-format-help';
            selector.append(help);
            selector.querySelector('#main_api')?.setAttribute('aria-describedby', help.id);
        }
    }
    const provider = page.querySelector('#chat_completion_source');
    const providerLabel = provider?.previousElementSibling;
    // Compared by key: the shown word is translated, and comparing it would write it again on every pass.
    if (providerLabel?.tagName === 'H4' && providerLabel.dataset.i18n !== 'Provider') {
        providerLabel.dataset.i18n = 'Provider';
        providerLabel.textContent = t`Provider`;
        provider.dataset.i18n = '[aria-label]Provider';
        provider.setAttribute('aria-label', t`Provider`);
    }
    const customForm = page.querySelector('#custom_form');
    if (customForm) ensureCustomConnectionWorkflow(customForm);
    for (const form of page.querySelectorAll('form, #openai_api > div[data-source][id$="_form"]:not(#prompt_post_processing_form), #openai_api > #azure_openai_settings')) organizeProviderFields(form);
    organizeConnectionActions(api);
    syncSimpleConnections(api);
    watchSimpleConnections();
    const nav = document.querySelector('#left-nav-panel .sb-model-native-nav-wrapper .sb-shell-nav');
    const connectionTab = nav?.querySelector('[data-sb-tab="api"]');
    if (connectionTab && nav.firstElementChild !== connectionTab) nav.prepend(connectionTab);
    if (api.dataset.neconyanConnectionObserver !== 'true') {
        api.dataset.neconyanConnectionObserver = 'true';
        let scheduled = false;
        new MutationObserver(() => {
            if (scheduled) return;
            scheduled = true;
            requestAnimationFrame(() => { scheduled = false; ensureModelConnectionWorkspace(api); });
        }).observe(api, { childList: true, subtree: true });
    }
}

export function mountNeconyanModelWorkspace(root = document) {
    initModelRotation();
    const config = root.querySelector?.('#ai_response_configuration') ?? document.getElementById('ai_response_configuration');
    if (!(config instanceof HTMLElement)) return;
    nativeState.modelRoot = config;
    ensureModelPresetWorkspace(config);
    const apiRoot = root.querySelector?.('#sys-settings-button > .sb-shell-embedded-content')
        ?? root.querySelector?.('#rm_api_block')
        ?? document.getElementById('rm_api_block');
    if (apiRoot instanceof HTMLElement) ensureModelConnectionWorkspace(apiRoot);
}

function getLorebookFolderName(metadata, folderId) {
    return metadata.folders.find(folder => folder.id === folderId)?.name || t`Unfiled`;
}

async function mutateLorebookFolders(mutator, render) {
    try {
        await updateNeconyanLorebookFolders(mutator);
        render();
        return true;
    } catch (error) {
        globalThis.toastr?.error?.(shownError(error) || 'Lorebook folders could not be saved.', 'Lorebooks');
        render();
        return false;
    }
}

function createLorebookLibrary(worldInfo) {
    let library = worldInfo.querySelector('#neconyan-lorebook-library');
    if (library instanceof HTMLElement) {
        const toolbar = library.querySelector('.neconyan-lorebook-toolbar');
        const primaryActions = worldInfo.querySelector('#world_popup_primary_actions');
        if (toolbar instanceof HTMLElement && primaryActions instanceof HTMLElement && primaryActions.parentElement !== toolbar) {
            primaryActions.classList.add('neconyan-lorebook-primary-actions');
            toolbar.appendChild(primaryActions);
        }
        return library;
    }

    library = element('section', 'neconyan-native-workspace neconyan-lorebook-library');
    library.id = 'neconyan-lorebook-library';
    library.setAttribute('aria-labelledby', 'neconyan-lorebook-library-title');
    const heading = element('div', 'neconyan-native-workspace-heading');
    const libraryLabel = element('span', 'neconyan-native-kicker', 'Library');
    libraryLabel.id = 'neconyan-lorebook-library-title';
    heading.append(libraryLabel);
    heading.appendChild(element('span', 'neconyan-lorebook-selected', 'Choose a book to edit its entries.'));
    const toolbar = element('div', 'neconyan-lorebook-toolbar');
    const back = button('Back to library', 'menu_button menu_button_icon neconyan-lorebook-back');
    back.innerHTML = '<i class="fa-solid fa-arrow-left" aria-hidden="true"></i><span>Back to library</span>';
    back.addEventListener('click', () => {
        nativeState.lorebookBrowsing = true;
        renderLorebookLibrary(library);
    });
    const newFolder = button('New folder', 'menu_button menu_button_icon neconyan-lorebook-new-folder');
    newFolder.innerHTML = '<i class="fa-solid fa-folder-plus" aria-hidden="true"></i><span>New folder</span>';
    const searchWrap = element('div', 'neconyan-lorebook-search');
    const searchField = element('div', 'neconyan-lorebook-search-field');
    const searchIcon = element('i', 'fa-solid fa-magnifying-glass neconyan-lorebook-search-icon');
    searchIcon.setAttribute('aria-hidden', 'true');
    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'text_pole neconyan-lorebook-search-input';
    search.placeholder = 'Search lorebooks';
    search.setAttribute('aria-label', 'Search lorebooks');
    search.autocomplete = 'off';
    search.spellcheck = false;
    const clearSearch = button('', 'neconyan-lorebook-search-clear');
    clearSearch.setAttribute('aria-label', 'Clear search');
    clearSearch.title = 'Clear search';
    clearSearch.hidden = true;
    clearSearch.innerHTML = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
    const searchStatus = element('span', 'neconyan-lorebook-search-status');
    searchStatus.setAttribute('role', 'status');
    searchStatus.setAttribute('aria-live', 'polite');
    searchStatus.hidden = true;
    searchField.append(searchIcon, search);
    searchWrap.append(searchField, clearSearch, searchStatus);
    // Each pass rebuilds every book row, so typing waits for a pause.
    let searchTimer = 0;
    const syncClearButton = () => {
        clearSearch.hidden = !search.value.length;
    };
    const applySearchNow = () => {
        clearTimeout(searchTimer);
        searchTimer = 0;
        nativeState.lorebookQuery = search.value.trim();
        syncClearButton();
        renderLorebookLibrary(library);
    };
    search.addEventListener('input', () => {
        nativeState.lorebookQuery = search.value.trim();
        syncClearButton();
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            searchTimer = 0;
            renderLorebookLibrary(library);
        }, 120);
    });
    search.addEventListener('keydown', event => {
        if (event.key === 'Escape' && search.value.length) {
            event.preventDefault();
            event.stopPropagation();
            search.value = '';
            applySearchNow();
            search.focus();
            return;
        }
        if (event.key === 'Enter' && search.value.trim()) {
            event.preventDefault();
            applySearchNow();
            const topBook = library.querySelector('.neconyan-lorebook-book-open');
            if (topBook instanceof HTMLButtonElement) topBook.click();
        }
    });
    clearSearch.addEventListener('click', () => {
        search.value = '';
        applySearchNow();
        search.focus();
    });
    newFolder.addEventListener('click', async () => {
        const name = window.prompt(t`Name this lorebook folder:`)?.trim();
        if (!name) return;
        const metadata = getNeconyanLorebookFolders();
        if (metadata.folders.some(folder => folder.name.toLowerCase() === name.toLowerCase())) {
            globalThis.toastr?.warning?.(t`A folder with that name already exists.`, 'Lorebooks');
            return;
        }
        await mutateLorebookFolders(current => ({
            ...current,
            folders: [...current.folders, createNeconyanFolder(name)],
        }), () => renderLorebookLibrary(library));
    });
    toolbar.append(back, newFolder, searchWrap);
    const primaryActions = worldInfo.querySelector('#world_popup_primary_actions');
    if (primaryActions instanceof HTMLElement && primaryActions.parentElement !== toolbar) {
        primaryActions.classList.add('neconyan-lorebook-primary-actions');
        toolbar.appendChild(primaryActions);
    }
    const folderNav = element('nav', 'neconyan-lorebook-folders');
    folderNav.setAttribute('aria-label', 'Lorebook folders');
    const books = element('div', 'neconyan-lorebook-books');
    library.append(heading, toolbar, folderNav, books);
    const holder = worldInfo.querySelector('#wi-holder');
    if (holder instanceof HTMLElement) holder.prepend(library);
    else worldInfo.prepend(library);
    return library;
}

const lorebookLibrarySnapshots = new WeakMap();

function renderLorebookLibrary(library) {
    if (!(library instanceof HTMLElement)) return;
    const metadata = getNeconyanLorebookFolders();
    const names = getLorebookNames();
    const editorSelect = document.getElementById('world_editor_select');
    const selectedValue = editorSelect instanceof HTMLSelectElement ? editorSelect.value.trim() : '';
    const selectedIndex = selectedValue === '' ? -1 : Number(selectedValue);
    nativeState.lorebookSelected = Number.isInteger(selectedIndex) && selectedIndex >= 0 ? names[selectedIndex] || '' : '';
    const view = nativeState.lorebookSelected && !nativeState.lorebookBrowsing ? 'book' : 'library';
    if (library.dataset.view !== view) library.dataset.view = view;
    const worldInfo = library.closest('#WorldInfo');
    if (worldInfo && worldInfo.dataset.neconyanLorebookView !== view) worldInfo.dataset.neconyanLorebookView = view;
    const selectedCopy = library.querySelector('.neconyan-lorebook-selected');
    const selectedText = view === 'book'
        ? `${nativeState.lorebookSelected} · ${getLorebookFolderName(metadata, metadata.assignments[nativeState.lorebookSelected])}`
        : t`Choose a book to edit its entries.`;
    if (selectedCopy instanceof HTMLElement && selectedCopy.textContent !== selectedText) selectedCopy.textContent = selectedText;
    // The line is a book's name and its folder (the folder caption is built with t), or a caption built with t.
    if (selectedCopy instanceof HTMLElement) selectedCopy.toggleAttribute('data-i18n-ignore', view === 'book');
    const primaryActions = library.querySelector('#world_popup_primary_actions');
    const primaryGroup = primaryActions?.querySelector('.world_popup_action_group--select');
    if (primaryGroup) {
        let legacyPicker = primaryGroup.querySelector('.neconyan-legacy-book-picker');
        if (!legacyPicker) {
            legacyPicker = element('div', 'neconyan-legacy-book-picker');
            legacyPicker.hidden = true;
            primaryGroup.append(legacyPicker);
        }
        for (const child of [...primaryGroup.children]) {
            if (child !== legacyPicker && !child.matches('button:not(.sb-select-picker-button), input[type="file"], .menu_button, [data-extension-name]')) legacyPicker.append(child);
        }
        for (const id of ['world_import_button', 'world_batch_import_embedded']) {
            const action = document.getElementById(id);
            if (action && action.parentElement !== primaryGroup) primaryGroup.append(action);
        }
    }
    const folderNav = library.querySelector('.neconyan-lorebook-folders');
    const books = library.querySelector('.neconyan-lorebook-books');
    if (!(folderNav instanceof HTMLElement) || !(books instanceof HTMLElement)) return;
    // The book editor hides both lists. Read their latest state when returning
    // to the library, rather than rebuilding them after every editor update.
    if (view === 'book') return;
    const snapshot = JSON.stringify([names, metadata.folders, metadata.assignments,
        nativeState.lorebookFolder, nativeState.lorebookQuery, document.documentElement.lang, t`All books`, t`Unfiled`]);
    if (lorebookLibrarySnapshots.get(library) === snapshot) return;
    lorebookLibrarySnapshots.set(library, snapshot);
    folderNav.replaceChildren();

    const counts = new Map(metadata.folders.map(folder => [folder.id, 0]));
    for (const name of names) {
        const folderId = metadata.assignments[name];
        if (folderId && counts.has(folderId)) counts.set(folderId, counts.get(folderId) + 1);
    }
    const folderButtons = [
        ['all', t`All books`, names.length],
        ['unfiled', t`Unfiled`, names.filter(name => !metadata.assignments[name]).length],
        ...metadata.folders.map(folder => [folder.id, folder.name, counts.get(folder.id) || 0]),
    ];
    for (const [id, label, count] of folderButtons) {
        const item = element('div', 'neconyan-lorebook-folder-item');
        const select = button(`${label} ${count}`, `neconyan-lorebook-folder${nativeState.lorebookFolder === id ? ' is-active' : ''}`);
        select.setAttribute('aria-pressed', String(nativeState.lorebookFolder === id));
        select.addEventListener('click', () => {
            nativeState.lorebookFolder = id;
            renderLorebookLibrary(library);
        });
        item.appendChild(select);
        if (id !== 'all' && id !== 'unfiled') {
            const rename = button('Rename', 'neconyan-lorebook-folder-action');
            rename.addEventListener('click', async event => {
                event.stopPropagation();
                const nextName = window.prompt(t`Rename this folder:`, label)?.trim();
                if (!nextName || nextName === label) return;
                const currentMetadata = getNeconyanLorebookFolders();
                if (currentMetadata.folders.some(folder => folder.id !== id && folder.name.toLowerCase() === nextName.toLowerCase())) {
                    globalThis.toastr?.warning?.(t`A folder with that name already exists.`, 'Lorebooks');
                    return;
                }
                await mutateLorebookFolders(current => ({
                    ...current,
                    folders: current.folders.map(folder => folder.id === id ? { ...folder, name: nextName.slice(0, 120) } : folder),
                }), () => renderLorebookLibrary(library));
            });
            const remove = button('Delete', 'neconyan-lorebook-folder-action caution');
            remove.addEventListener('click', async event => {
                event.stopPropagation();
                if (!window.confirm(t`Delete the folder “${label}”? Its books will become Unfiled.`)) return;
                if (nativeState.lorebookFolder === id) nativeState.lorebookFolder = 'all';
                await mutateLorebookFolders(current => ({
                    ...current,
                    folders: current.folders.filter(folder => folder.id !== id),
                    assignments: Object.fromEntries(Object.entries(current.assignments).filter(([, folderId]) => folderId !== id)),
                }), () => renderLorebookLibrary(library));
            });
            item.append(rename, remove);
        }
        folderNav.appendChild(item);
    }

    const query = nativeState.lorebookQuery;
    const selectedFolder = nativeState.lorebookFolder;
    const folderById = new Map(metadata.folders.map(folder => [folder.id, folder.name]));
    const folderNames = names.filter(name => {
        const folderId = metadata.assignments[name];
        if (selectedFolder === 'unfiled') return !folderId;
        return selectedFolder === 'all' || folderId === selectedFolder;
    });
    const visibleNames = query
        ? filterAndRankLorebooks(folderNames, query, {
            getSecondary: name => folderById.get(metadata.assignments[name]) || '',
        })
        : folderNames;
    const searchStatus = library.querySelector('.neconyan-lorebook-search-status');
    if (searchStatus instanceof HTMLElement) {
        if (!query) {
            searchStatus.textContent = '';
            searchStatus.hidden = true;
        } else {
            const statusText = visibleNames.length === 0
                ? t`No matches`
                : formatInterfaceCount('matches', visibleNames.length, { translate, getCurrentLocale });
            if (searchStatus.textContent !== statusText) searchStatus.textContent = statusText;
            searchStatus.hidden = false;
        }
    }
    books.replaceChildren();
    if (!visibleNames.length) {
        books.appendChild(element('p', 'neconyan-lorebook-empty', names.length ? 'No lorebooks match this view.' : 'No lorebooks yet. Create or import one to get started.'));
        return;
    }
    for (const name of visibleNames) {
        const row = element('article', 'neconyan-lorebook-book');
        const open = button('', 'neconyan-lorebook-book-open');
        open.setAttribute('aria-label', t`Open ${name}`);
        // The class is in ui-localization.js userText: a lorebook's name is data.
        open.append(element('i', 'fa-solid fa-book-open', ''), element('span', 'neconyan-lorebook-book-name', name));
        open.addEventListener('click', () => selectLorebook(name));
        const location = element('span', 'neconyan-lorebook-book-location', getLorebookFolderName(metadata, metadata.assignments[name]));
        // "Unfiled" is built with t; any other text here is a folder's name.
        location.setAttribute('data-i18n-ignore', '');
        const move = document.createElement('select');
        move.className = 'text_pole neconyan-lorebook-book-move';
        move.setAttribute('aria-label', t`Folder for ${name}`);
        move.setAttribute('data-i18n-ignore', '');
        // Every caption in the picker is built with t; the folder names beside them are data.
        move.appendChild(new Option(t`Unfiled`, ''));
        for (const folder of metadata.folders) move.appendChild(new Option(folder.name, folder.id));
        move.value = metadata.assignments[name] || '';
        move.addEventListener('change', async () => {
            move.disabled = true;
            const saved = await mutateLorebookFolders(current => moveNeconyanLorebook(current, name, move.value), () => renderLorebookLibrary(library));
            // The library skips a redraw when the metadata is back where it was, so a
            // refused move must put its own control back rather than wait for a render.
            if (!saved) move.value = getNeconyanLorebookFolders().assignments[name] || '';
            move.disabled = false;
        });
        row.append(open, location, move);
        books.appendChild(row);
    }
}

function ensureLorebookSecondarySettings(worldInfo) {
    const topBlock = worldInfo.querySelector('#wiTopBlock');
    if (!(topBlock instanceof HTMLElement) || topBlock.dataset.neconyanNativeDisclosure === 'true') return;
    topBlock.dataset.neconyanNativeDisclosure = 'true';
    const details = document.createElement('details');
    details.className = 'neconyan-lorebook-secondary-settings';
    const summary = document.createElement('summary');
    summary.textContent = 'Lorebook settings';
    const parent = topBlock.parentElement;
    parent?.insertBefore(details, topBlock);
    details.append(summary, topBlock);
}

function syncLorebookSelectedWorkspace(worldInfo) {
    const popup = worldInfo.querySelector('#world_popup');
    const select = document.getElementById('world_editor_select');
    if (!(popup instanceof HTMLElement)) return;
    const hasSelection = select instanceof HTMLSelectElement && select.value.trim() !== '';
    popup.classList.toggle('neconyan-lorebook-no-selection', !hasSelection);
}

export function mountNeconyanLorebookWorkspace(root = document) {
    const worldInfo = root.querySelector?.('#WorldInfo') ?? document.getElementById('WorldInfo');
    if (!(worldInfo instanceof HTMLElement)) return;
    nativeState.lorebookRoot = worldInfo;
    const library = createLorebookLibrary(worldInfo);
    ensureLorebookSecondarySettings(worldInfo);
    renderLorebookLibrary(library);
    syncLorebookSelectedWorkspace(worldInfo);
    // The toolbar controls exist from the first frame of the tab. The tools module fills and binds
    // them once it has loaded, and until then a book can open without the toolbar changing size.
    mountLorebookToolbarSeats(worldInfo);
    syncLorebookToolbarSeats(worldInfo, Boolean(getWorldInfoEditorBookName()));
    void import('./neconyan-lorebook-tools.js').then(({ mountLorebookTools }) => mountLorebookTools(worldInfo))
        .catch(error => console.error('Lorebook tools failed to load:', error));
    void import('./neconyan-lorebook-tour.js').then(({ mountLorebookTour }) => mountLorebookTour(worldInfo))
        .catch(error => console.error('Lorebook tour failed to load:', error));
    if (worldInfo.dataset.neconyanNativeObserver !== 'true') {
        worldInfo.dataset.neconyanNativeObserver = 'true';
        window.addEventListener('neconyan:lorebooks-updated', () => renderLorebookLibrary(library));
        window.addEventListener('neconyan:lorebook-editor', () =>
            syncLorebookToolbarSeats(worldInfo, Boolean(getWorldInfoEditorBookName())));
        const namesObserver = new MutationObserver(() => renderLorebookLibrary(library));
        const editorSelect = document.getElementById('world_editor_select');
        if (editorSelect instanceof HTMLElement) {
            namesObserver.observe(editorSelect, { childList: true });
            // Native imports and renames dispatch jQuery change events.
            $(editorSelect).on('change.neconyanNativeWorkspace', () => {
                const name = getLorebookNames()[Number(editorSelect.value)];
                if (name !== nativeState.lorebookSelected) nativeState.lorebookBrowsing = false;
                renderLorebookLibrary(library);
                syncLorebookSelectedWorkspace(worldInfo);
            });
        }
    }
}
