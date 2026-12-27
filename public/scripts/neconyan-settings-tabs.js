import { extensionNames, findExtension, getExtensionManifest, getExtensionType } from './extensions.js';
import { eventSource, event_types } from './events.js';
import { getRequestHeaders } from '../script.js';
import { accountStorage } from './util/AccountStorage.js';
import { t } from './i18n.js';
import { getCurrentLocale, localeReady, localizeMessage, translate } from './i18n.js';
import { formatInterfaceCount, formatLocaleSlots } from './localization-format.js';
import { shownError } from './shown-error.js';
import { uiText } from './ui-text.js';
import { createDefaultLowMemoryPreferences, getLowMemoryState } from './low-memory-mode.js';
import { BUNDLED_MOVING_UI_NAMES, getEffectiveFastUiMode, getEffectiveLowMemoryPolicy, power_user, syncLowMemorySettingsUi } from './power-user.js';
import { isSimpleModeEnabled, setSimpleModeEnabled, SIMPLE_MODE_EVENT } from './neconyan-simple-mode.js';
import { foldSearchText } from './util/fuzzy-search.js';
import { isIOSWebKitPlatform } from './mobile-send-button.js';
import { isAndroidStreamingPlatform } from './mobile-streaming.js';

/**
 * Neconyan Settings Tabs Overhaul
 * Self-contained settings tab layout and search integration.
 */

(function () {
    const tabStyles = `
        /* Tab bar container */
        .sb-settings-tabs-nav {
            display: flex;
            flex-direction: row;
            gap: 8px;
            margin: 12px 0 16px 0;
            border-bottom: 1px solid color-mix(in srgb, var(--sb-shell-border, #cfcfc5) 20%, transparent);
            padding-bottom: 8px;
            overflow-x: auto;
            -webkit-overflow-scrolling: touch;
        }

        /* Tab buttons */
        .sb-settings-tab-btn {
            background: var(--sb-card-bg, #2f3238);
            color: var(--sb-text-muted, #999992);
            border: 1px solid color-mix(in srgb, var(--sb-shell-border, #cfcfc5) 15%, transparent);
            border-radius: var(--sb-radius-button, 14px);
            padding: 10px 16px;
            font-family: var(--sb-font-display, "Fredoka One", "Figtree", sans-serif);
            font-size: calc(var(--mainFontSize, 16px) * 0.88);
            font-weight: 700;
            cursor: pointer;
            display: inline-flex;
            align-items: center;
            gap: 8px;
            transition: all 0.2s ease-in-out;
            white-space: nowrap;
        }

        .sb-settings-tab-btn:hover {
            background: var(--sb-bg-hover, #393d41);
            color: var(--sb-text-color, #cfcfc5);
        }

        .sb-settings-tab-btn.active {
            background: var(--color-primary, var(--sb-accent, #c9c6a8));
            color: var(--sb-on-accent, #050607);
            border-color: var(--color-primary, var(--sb-accent, #c9c6a8));
            box-shadow: 0 4px 12px color-mix(in srgb, var(--color-primary, var(--sb-accent, #c9c6a8)) 25%, transparent);
        }

        /* Content grid layout on desktop */
        @media (min-width: 769px) {
            #user-settings-block-content {
                display: grid !important;
                grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)) !important;
                gap: 16px !important;
                align-items: start !important;
            }

            /* Hide original columns so they don't affect layout boxes */
            [name="UserSettingsFirstColumn"],
            [name="UserSettingsSecondColumn"],
            [name="UserSettingsThirdColumn"] {
                display: contents !important;
            }
        }

        /* Standard responsive fallback for tablet/mobile */
        @media (max-width: 768px) {
            #user-settings-block-content {
                display: flex !important;
                flex-direction: column !important;
                gap: 12px !important;
            }
        }

        /* Declarative visibility rules based on active tab.
           Only drawers that carry a tag are hidden. An untagged drawer -- a third-party one that
           landed here after tagDrawersWithCategories() last ran -- stays visible rather than
           vanishing from every tab; tagUntaggedDrawers() then settles it into one. */
        #user-settings-block-content:not([data-search-active="true"])[data-active-tab="appearance"] .inline-drawer[data-settings-tab]:not([data-settings-tab="appearance"]),
        #user-settings-block-content:not([data-search-active="true"])[data-active-tab="layout"] .inline-drawer[data-settings-tab]:not([data-settings-tab="layout"]),
        #user-settings-block-content:not([data-search-active="true"])[data-active-tab="chat"] .inline-drawer[data-settings-tab]:not([data-settings-tab="chat"]),
        #user-settings-block-content:not([data-search-active="true"])[data-active-tab="privacy-alerts"] .inline-drawer[data-settings-tab]:not([data-settings-tab="privacy-alerts"]),
        #user-settings-block-content:not([data-search-active="true"])[data-active-tab="account-data"] .inline-drawer[data-settings-tab]:not([data-settings-tab="account-data"]),
        #user-settings-block-content:not([data-search-active="true"])[data-active-tab="advanced"] .inline-drawer[data-settings-tab]:not([data-settings-tab="advanced"]),
        #user-settings-block-content .inline-drawer[data-sb-platform-hidden="true"] {
            display: none !important;
        }

        /* Highlighting of search results inside inactive tabs */
        .highlighted-drawer {
            border-color: var(--color-primary, var(--sb-accent, #c9c6a8)) !important;
            box-shadow: 0 0 10px color-mix(in srgb, var(--color-primary, var(--sb-accent, #c9c6a8)) 30%, transparent) !important;
        }

        /* Style for account and cache drawers when placed inside the content block */
        #sb-account-settings-drawer #account_controls,
        #sb-account-settings-drawer #passkey_controls,
        #sb-cache-settings-drawer #user-settings-utility-actions {
            background: none !important;
            border: none !important;
            padding: 8px 0 !important;
            box-shadow: none !important;
            margin: 0 !important;
            width: 100% !important;
        }

        #sb-cache-settings-drawer #user-settings-utility-actions {
            flex-direction: column !important;
            align-items: stretch !important;
        }

        #sb-cache-settings-drawer #user-settings-utility-actions .sb-settings-utility-note {
            flex: 0 0 auto !important;
            margin-bottom: 12px !important;
        }

        #sb-cache-settings-drawer #user-settings-utility-actions .sb-settings-utility-action {
            flex: 0 0 auto !important;
        }
    `;

    function injectStyles() {
        if (document.getElementById('sb-settings-tabs-styles')) {
            return;
        }
        const style = document.createElement('style');
        style.id = 'sb-settings-tabs-styles';
        style.textContent = tabStyles;
        document.head.appendChild(style);
    }

    function promoteNestedDrawers() {
        // Promote nested subdrawers from AppearanceSection
        const parentAppearance = document.getElementById('AppearanceSection');
        const col1 = document.querySelector('[name="UserSettingsFirstColumn"]');
        if (parentAppearance && col1) {
            // Give parent drawer header a cleaner title
            const mainHeaderSpan = parentAppearance.querySelector(':scope > .inline-drawer-header b span');
            if (mainHeaderSpan) {
                mainHeaderSpan.textContent = 'Theme';
                mainHeaderSpan.setAttribute('data-i18n', 'Theme');
                mainHeaderSpan.closest('.inline-drawer-header')?.setAttribute('data-sb-search-aliases', 'UI Theme');
            }

            // Keep palettes and accent controls separate from full UI themes
            const themePresets = parentAppearance.querySelector('#UI-presets-block > .sb-theme-presets');
            if (themePresets && !document.getElementById('sb-theme-presets-drawer')) {
                const presetsDrawer = document.createElement('div');
                presetsDrawer.id = 'sb-theme-presets-drawer';
                presetsDrawer.className = 'inline-drawer wide100p flexFlowColumn sb-settings-subdrawer';
                presetsDrawer.innerHTML = `
                    <div class="inline-drawer-toggle inline-drawer-header userSettingsInnerExpandable">
                        <b><i class="fa-solid fa-swatchbook"></i> <span data-i18n="Accent Profiles">Accent Profiles</span></b>
                        <div class="fa-solid fa-circle-chevron-down inline-drawer-icon down"></div>
                    </div>
                    <div class="inline-drawer-content sb-settings-subdrawer-body" style="display:none">
                    </div>
                `;
                parentAppearance.insertAdjacentElement('afterend', presetsDrawer);
                presetsDrawer.querySelector('.inline-drawer-content').appendChild(themePresets);
            }

            // Find AppearanceLayoutSection
            const layoutSec = document.getElementById('AppearanceLayoutSection');
            if (layoutSec) {
                col1.appendChild(layoutSec);
            }

            // Find ThemeTogglesSection
            const togglesSec = document.getElementById('ThemeTogglesSection');
            if (togglesSec) {
                col1.appendChild(togglesSec);
            }

            // Theme colours: found by the colour picker block it holds, never by its translated title
            const themeColorsDrawer = document.getElementById('sb-theme-colors-drawer')
                || parentAppearance.querySelector('#color-picker-block')?.closest('.inline-drawer');
            if (themeColorsDrawer && themeColorsDrawer !== parentAppearance) {
                themeColorsDrawer.id = 'sb-theme-colors-drawer';
                themeColorsDrawer.classList.add('sb-settings-subdrawer');
                col1.appendChild(themeColorsDrawer);
            }

            // Promote Avatar & Chat Styles inline-drawer
            const avatarChatBlock = document.querySelector('[name="AvatarAndChatDisplay"]');
            if (avatarChatBlock && col1 && !document.getElementById('sb-avatar-chat-styles-drawer')) {
                const avatarChatDrawer = document.createElement('div');
                avatarChatDrawer.id = 'sb-avatar-chat-styles-drawer';
                avatarChatDrawer.className = 'inline-drawer wide100p flexFlowColumn sb-settings-subdrawer';
                avatarChatDrawer.innerHTML = `
                    <div class="inline-drawer-toggle inline-drawer-header userSettingsInnerExpandable" title="Avatar shapes, chat layout, reply buttons and media." data-i18n="[title]Avatar shapes, chat layout, reply buttons and media." data-sb-search-aliases="Avatar &amp; Chat Styles, Avatar Style">
                        <b><i class="fa-solid fa-wand-magic-sparkles"></i> <span data-i18n="Chat style">Chat style</span></b>
                        <div class="fa-solid fa-circle-chevron-down inline-drawer-icon down"></div>
                    </div>
                    <div class="inline-drawer-content sb-settings-subdrawer-body" style="display:none">
                    </div>
                `;
                avatarChatBlock.parentNode.insertBefore(avatarChatDrawer, avatarChatBlock);
                avatarChatDrawer.querySelector('.inline-drawer-content').appendChild(avatarChatBlock);
                col1.appendChild(avatarChatDrawer);
            }
        }

        const col2 = document.querySelector('[name="UserSettingsSecondColumn"]');

        // Phone streaming safeguards: each gets its own drawer, shown only on its own platform.
        const streamingDrawers = [
            {
                name: 'IOSWebKitStreamingToggles',
                id: 'sb-ios-webkit-streaming-drawer',
                icon: 'fa-mobile-screen-button',
                label: 'iOS Streaming Stability',
                title: 'Safeguards for iPhone and iPad while long replies stream in.',
            },
            {
                name: 'AndroidStreamingToggles',
                id: 'sb-android-streaming-drawer',
                icon: 'fa-mobile-screen',
                label: 'Android Streaming Stability',
                title: 'Safeguards for Android browsers while long replies stream in.',
            },
        ];
        for (const { name: blockName, id, icon, label, title } of streamingDrawers) {
            const block = document.querySelector(`[name="${blockName}"]`);
            if (!block || !col2 || document.getElementById(id)) continue;
            const drawer = document.createElement('div');
            drawer.id = id;
            drawer.className = 'inline-drawer wide100p flexFlowColumn sb-settings-subdrawer';
            drawer.innerHTML = `
                <div class="inline-drawer-toggle inline-drawer-header userSettingsInnerExpandable" title="${title}" data-i18n="[title]${title}">
                    <b><i class="fa-solid ${icon}"></i> <span data-i18n="${label}">${label}</span></b>
                    <div class="fa-solid fa-circle-chevron-down inline-drawer-icon down"></div>
                </div>
                <div class="inline-drawer-content sb-settings-subdrawer-body" style="display:none">
                </div>
            `;
            block.parentNode.insertBefore(drawer, block);
            drawer.querySelector('.inline-drawer-content').appendChild(block);
            col2.appendChild(drawer);
        }
        applyStreamingPlatformGates();

        // Memory saving: low-memory mode, background saving and staying open.
        const domUnloadBlock = document.querySelector('[name="AggressiveDomUnloadToggles"]');
        if (domUnloadBlock && col2 && !document.getElementById('sb-aggressive-dom-unload-drawer')) {
            const domUnloadDrawer = document.createElement('div');
            domUnloadDrawer.id = 'sb-aggressive-dom-unload-drawer';
            domUnloadDrawer.className = 'inline-drawer wide100p flexFlowColumn sb-settings-subdrawer nn-settings-cards';
            domUnloadDrawer.innerHTML = `
                <div class="inline-drawer-toggle inline-drawer-header userSettingsInnerExpandable" title="Uses lighter display settings on devices with very little memory. Your saved choices are kept." data-i18n="[title]Uses lighter display settings on devices with very little memory. Your saved choices are kept." data-sb-search-aliases="Memory and performance">
                    <b><i class="fa-solid fa-memory"></i> <span data-i18n="Memory saving">Memory saving</span></b>
                    <div class="fa-solid fa-circle-chevron-down inline-drawer-icon down"></div>
                </div>
                <div class="inline-drawer-content sb-settings-subdrawer-body" style="display:none">
                </div>
            `;
            domUnloadBlock.parentNode.insertBefore(domUnloadDrawer, domUnloadBlock);
            domUnloadDrawer.querySelector('.inline-drawer-content').appendChild(domUnloadBlock);
            col2.appendChild(domUnloadDrawer);
        }
    }

    // The iOS and Android streaming safeguards only do anything on their own platform, so other
    // devices never see them, not even in search results. Saved choices are kept either way.
    function applyStreamingPlatformGates(navigatorRef = globalThis.navigator) {
        const gates = [
            ['sb-ios-webkit-streaming-drawer', isIOSWebKitPlatform(navigatorRef)],
            ['sb-android-streaming-drawer', isAndroidStreamingPlatform(navigatorRef)],
        ];
        for (const [id, applies] of gates) {
            const drawer = document.getElementById(id);
            if (!(drawer instanceof HTMLElement)) continue;
            if (applies) {
                drawer.removeAttribute('data-sb-platform-hidden');
                drawer.removeAttribute('data-sb-search-index-ignore');
            } else {
                drawer.setAttribute('data-sb-platform-hidden', 'true');
                drawer.setAttribute('data-sb-search-index-ignore', 'true');
            }
        }
    }

    function ensureSettingsHeaderIcons() {
        const content = document.getElementById('user-settings-block-content');
        if (!(content instanceof HTMLElement)) return;

        const icons = new Map([
            ['AppearanceSection', 'fa-palette'],
            ['sb-theme-presets-drawer', 'fa-swatchbook'],
            ['AppearanceLayoutSection', 'fa-ruler-combined'],
            ['sb-theme-colors-drawer', 'fa-fill-drip'],
            ['ThemeTogglesSection', 'fa-toggle-on'],
            ['sb-avatar-chat-styles-drawer', 'fa-wand-magic-sparkles'],
            ['ChatCharactersSection', 'fa-comments'],
            ['CharacterHandlingSection', 'fa-address-card'],
            ['AutoSwipeContinueSection', 'fa-forward'],
            ['ChatFineTuningSection', 'fa-screwdriver-wrench'],
            ['MovingUISection', 'fa-up-down-left-right'],
            ['CustomCSS-block', 'fa-code'],
            ['GoogleFont-block', 'fa-font'],
            ['DesktopSection', 'fa-desktop'],
            ['MobileSection', 'fa-mobile-screen-button'],
        ]);
        const textIcons = [
            [/auto.?complete/i, 'fa-keyboard'],
            [/theme\s*colou?r/i, 'fa-fill-drip'],
            [/visual\s*toggle/i, 'fa-toggle-on'],
            [/page\s*size|clarity/i, 'fa-ruler-combined'],
            [/avatar.*chat|chat\s*style/i, 'fa-wand-magic-sparkles'],
            [/google\s*font|^\s*fonts\s*$/i, 'fa-font'],
            [/custom\s*css/i, 'fa-code'],
        ];

        for (const drawer of content.querySelectorAll('.inline-drawer')) {
            const header = drawer.querySelector(':scope > .inline-drawer-header');
            const label = header?.querySelector(':scope b, :scope strong, :scope span');
            if (!(header instanceof HTMLElement) || !(label instanceof HTMLElement) || label.querySelector('i')) continue;
            const icon = icons.get(drawer.id) || textIcons.find(([pattern]) => pattern.test(label.textContent || ''))?.[1];
            if (!icon) continue;
            const glyph = document.createElement('i');
            glyph.className = `fa-solid ${icon}`;
            glyph.setAttribute('aria-hidden', 'true');
            label.prepend(glyph, ' ');
        }
    }

    const MOVING_UI_PRESET_CARDS = new Map([
        ['Default', { icon: 'fa-house', description: 'Panels open where Neconyan puts them.' }],
        ['Pop-outs on the Right', { icon: 'fa-clone', description: 'Author\'s Note and other pop-outs open as cards on the right.' }],
        ['Writing Desk', { icon: 'fa-feather', description: 'A tall Author\'s Note on the right, made for long writing sessions.' }],
        ['Centred Card', { icon: 'fa-window-restore', description: 'Pop-outs open as a roomy card in the middle of the window.' }],
        ['Compact Corner', { icon: 'fa-compress', description: 'Small pop-outs tucked into the bottom-right corner.' }],
    ]);

    function ensureMovingUIPresetCards() {
        const select = document.getElementById('movingUIPresets');
        const host = document.querySelector('[data-nn-cw-preset-cards]');
        if (!(select instanceof HTMLSelectElement) || !(host instanceof HTMLElement)) return;

        const sync = () => {
            for (const card of host.querySelectorAll('.nn-cw-preset-card')) {
                card.setAttribute('aria-pressed', String(card.dataset.preset === select.value));
            }
        };

        const render = () => {
            const order = Array.from(MOVING_UI_PRESET_CARDS.keys());
            const rank = name => (order.includes(name) ? order.indexOf(name) : order.length);
            const names = Array.from(select.options, option => option.value).filter(Boolean)
                .sort((a, b) => rank(a) - rank(b));
            const signature = names.join('\n');
            if (host.dataset.nnCwPresetSignature === signature) {
                sync();
                return;
            }
            host.dataset.nnCwPresetSignature = signature;
            const cards = names.map(name => {
                const info = MOVING_UI_PRESET_CARDS.get(name) || { icon: 'fa-bookmark', description: 'Your saved layout.' };
                const card = document.createElement('button');
                card.type = 'button';
                card.className = 'nn-cw-preset-card';
                card.dataset.preset = name;
                const icon = document.createElement('i');
                icon.className = `fa-solid ${info.icon} nn-cw-preset-card-icon`;
                icon.setAttribute('aria-hidden', 'true');
                const title = document.createElement('span');
                title.className = 'nn-cw-preset-card-name';
                title.textContent = name;
                if (!BUNDLED_MOVING_UI_NAMES.has(name)) title.setAttribute('data-i18n-ignore', '');
                const description = document.createElement('span');
                description.className = 'nn-cw-preset-card-desc';
                description.textContent = info.description;
                card.append(icon, title, description);
                return card;
            });
            host.replaceChildren(...cards);
            sync();
        };

        if (host.dataset.nnCwPresetCardsBound !== 'true') {
            host.dataset.nnCwPresetCardsBound = 'true';
            host.addEventListener('click', event => {
                const card = event.target instanceof Element ? event.target.closest('.nn-cw-preset-card') : null;
                if (!(card instanceof HTMLElement) || !card.dataset.preset) return;
                select.value = card.dataset.preset;
                select.dispatchEvent(new Event('change', { bubbles: true }));
                sync();
            });
            select.addEventListener('change', sync);
            // Reset and slash commands select a preset without a change event, so re-check on view and on clicks nearby.
            host.closest('.inline-drawer')?.addEventListener('click', () => setTimeout(sync, 250));
            if (typeof IntersectionObserver !== 'undefined') {
                new IntersectionObserver(entries => {
                    if (entries.some(entry => entry.isIntersecting)) sync();
                }).observe(host);
            }
            if (typeof MutationObserver !== 'undefined') {
                new MutationObserver(render).observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ['selected'] });
            }
        }

        render();
    }

    function createLitterboxDrawer(parent) {
        if (!(parent instanceof HTMLElement) || document.getElementById('nn-litterbox-drawer')) return;
        const drawer = document.createElement('div');
        drawer.id = 'nn-litterbox-drawer';
        drawer.className = 'inline-drawer wide100p flexFlowColumn sb-settings-subdrawer';
        drawer.dataset.settingsTab = 'account-data';
        drawer.innerHTML = `
            <div class="inline-drawer-toggle inline-drawer-header userSettingsInnerExpandable" title="How long deleted things are kept before they are gone for good." data-i18n="[title]How long deleted things are kept before they are gone for good." data-sb-search-aliases="Trash, Bin, Deleted items, Undo delete, Recover">
                <b><i class="fa-solid fa-trash-can" aria-hidden="true"></i> <span data-i18n="Litterbox">Litterbox</span></b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content sb-settings-subdrawer-body" style="display:none"></div>
        `;
        parent.appendChild(drawer);
        // Its code and its size are only fetched once somebody looks.
        drawer.querySelector('.inline-drawer-toggle').addEventListener('click', () => {
            void import('./litterbox/index.js').then(module => module.fillLitterboxDrawer(drawer.querySelector('.inline-drawer-content'))).catch(error => {
                console.error('[Neconyan] The Litterbox settings could not load', error);
            });
        });
    }

    function createRetiredContentDrawer(parent) {
        if (!(parent instanceof HTMLElement) || document.getElementById('nn-retired-content-drawer')) return;
        const drawer = document.createElement('div');
        drawer.id = 'nn-retired-content-drawer';
        drawer.className = 'inline-drawer wide100p flexFlowColumn sb-settings-subdrawer neconyan-retired-content-drawer';
        drawer.dataset.settingsTab = 'account-data';
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'inline-drawer-toggle inline-drawer-header neconyan-retired-content-toggle';
        toggle.setAttribute('aria-expanded', 'false');
        toggle.innerHTML = '<span><i class="fa-solid fa-box-archive" aria-hidden="true"></i> <span>Old defaults &amp; recovery</span></span><i class="fa-solid fa-chevron-down" aria-hidden="true"></i>';
        const body = document.createElement('div');
        body.id = 'nn-retired-content-body';
        toggle.setAttribute('aria-controls', body.id);
        body.className = 'inline-drawer-content sb-settings-subdrawer-body neconyan-retired-content-body';
        body.hidden = true;
        const intro = document.createElement('p');
        intro.className = 'neconyan-retired-content-copy';
        intro.textContent = 'Paw through untouched files left by older installs. Your edits and personal imports stay put.';
        const controls = document.createElement('div');
        controls.className = 'neconyan-retired-content-controls';
        const buttons = ['Check old defaults', 'Archive selected', 'Retry', 'Reload Neconyan'].map(label => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'menu_button menu_button_icon';
            button.textContent = label;
            controls.appendChild(button);
            return button;
        });
        const [checkButton, archiveButton, retryButton, reloadButton] = buttons;
        const status = document.createElement('p');
        status.className = 'neconyan-retired-content-status';
        status.setAttribute('role', 'status');
        status.setAttribute('aria-live', 'polite');
        status.tabIndex = -1;
        const list = document.createElement('div');
        body.append(intro, controls, status, list);
        drawer.append(toggle, body);
        parent.appendChild(drawer);

        const state = { handle: '', candidates: [], archived: [], selected: new Set(), busy: false, loaded: false, changed: false, retry: null, focus: null };
        const selectedCandidates = () => state.candidates.filter(entry => entry.state === 'ready' && state.selected.has(entry.id));
        const rememberFocus = () => { state.focus = body.contains(document.activeElement) ? document.activeElement : null; };
        const restoreFocus = () => {
            if (state.busy || !state.focus) return;
            const old = state.focus;
            state.focus = null;
            if (body.hidden || (document.activeElement !== document.body && document.activeElement !== old && !body.contains(document.activeElement))) return;
            const id = old.dataset?.retiredId;
            const target = id ? [...list.querySelectorAll('input, button')].find(element => element.dataset.retiredId === id) : old;
            if (target?.isConnected && !target.disabled && target.getClientRects().length) target.focus({ preventScroll: true });
            else if (status.getClientRects().length) status.focus({ preventScroll: true });
        };
        const request = async (endpoint, payload) => {
            const response = await fetch(`/api/content/retired/${endpoint}`, {
                method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(payload),
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || formatLocaleSlots(uiText('Request failed (${0}).'), response.status));
            return data;
        };
        const fetchInventory = async () => {
            const data = await request('list', {});
            if (typeof data.handle !== 'string' || !data.handle || !Array.isArray(data.candidates) || !Array.isArray(data.archived)) {
                throw new Error(uiText('The recovery list could not be read. Please retry.'));
            }
            if (state.handle !== data.handle) {
                state.selected.clear();
                state.changed = false;
            }
            state.handle = data.handle;
            state.candidates = data.candidates;
            state.archived = data.archived;
            state.loaded = true;
            return Array.isArray(data.warnings) ? data.warnings.map(warning => localizeMessage(warning)).join(' ') : '';
        };
        const render = () => {
            list.replaceChildren();
            body.setAttribute('aria-busy', String(state.busy));
            const selected = selectedCandidates();
            archiveButton.textContent = selected.some(entry => entry.action === 'replace')
                ? selected.length === 1 ? 'Replace with Neconyan avatar' : 'Archive files and replace avatar'
                : 'Archive selected';
            for (const button of buttons) button.disabled = state.busy;
            archiveButton.disabled = state.busy || !state.handle || !selected.length;
            retryButton.hidden = !state.retry;
            reloadButton.hidden = !state.changed;
            for (const [title, entries, archived] of [
                ['Ready to archive', state.candidates.filter(entry => entry.state === 'ready'), false],
                ['Still in use', state.candidates.filter(entry => entry.state !== 'ready'), false],
                ['Archived', state.archived, true],
            ]) {
                const section = document.createElement('section');
                section.className = 'neconyan-retired-content-section';
                const heading = document.createElement('h4');
                heading.textContent = title;
                section.appendChild(heading);
                if (!entries.length) {
                    const empty = document.createElement('p');
                    empty.className = 'neconyan-retired-content-empty';
                    empty.textContent = archived ? 'Nothing is archived yet.' : 'Nothing here.';
                    section.appendChild(empty);
                }
                for (const entry of entries) {
                    const row = document.createElement(archived ? 'div' : 'label');
                    row.className = 'neconyan-retired-content-row';
                    const copy = document.createElement('div');
                    copy.className = 'neconyan-retired-content-row-copy';
                    const name = document.createElement('strong');
                    name.textContent = entry.name;
                    const detail = document.createElement('span');
                    detail.className = 'neconyan-retired-content-row-detail';
                    detail.textContent = entry.reason || (entry.status === 'attention'
                        ? 'This archive needs attention. Check the archived files before restoring.'
                        : entry.status === 'restored' ? `Restored as ${entry.restoredName || entry.name}.`
                            : entry.action === 'replace' ? 'Archive the old avatar and use the Neconyan avatar.' : '');
                    copy.append(name, detail);
                    row.appendChild(copy);
                    if (archived) {
                        const restore = document.createElement('button');
                        restore.type = 'button';
                        restore.className = 'menu_button menu_button_icon';
                        restore.dataset.retiredId = entry.id;
                        restore.textContent = entry.status === 'restoring' ? 'Retry restore' : 'Restore';
                        restore.disabled = state.busy || ['attention', 'pending'].includes(entry.status);
                        restore.addEventListener('click', () => restoreOne(entry.id));
                        row.appendChild(restore);
                    } else {
                        const checkbox = document.createElement('input');
                        checkbox.type = 'checkbox';
                        checkbox.dataset.retiredId = entry.id;
                        checkbox.checked = state.selected.has(entry.id);
                        checkbox.disabled = state.busy || entry.state !== 'ready';
                        checkbox.setAttribute('aria-label', `Select ${entry.name}`);
                        checkbox.addEventListener('change', () => {
                            rememberFocus();
                            if (checkbox.checked) {
                                state.selected.add(entry.id);
                                for (const id of entry.dependencies || []) {
                                    if (state.candidates.some(candidate => candidate.id === id && candidate.state === 'ready')) state.selected.add(id);
                                }
                            } else {
                                state.selected.delete(entry.id);
                                for (const candidate of state.candidates) {
                                    if ((candidate.dependencies || []).includes(entry.id)) state.selected.delete(candidate.id);
                                }
                            }
                            render();
                        });
                        row.prepend(checkbox);
                    }
                    section.appendChild(row);
                }
                list.appendChild(section);
            }
            queueMicrotask(restoreFocus);
        };
        async function load() {
            if (state.busy) return;
            rememberFocus();
            state.busy = true;
            state.retry = null;
            status.textContent = 'Checking old defaults...';
            render();
            try {
                const warning = await fetchInventory();
                status.textContent = warning || (state.candidates.length ? '' : 'All tidy. No old defaults are waiting. Purrfect.');
            } catch (error) {
                status.textContent = shownError(error);
                state.retry = load;
            } finally {
                state.busy = false;
                render();
            }
        }
        async function archive() {
            if (state.busy || !selectedCandidates().length) return;
            rememberFocus();
            state.busy = true;
            state.retry = null;
            status.textContent = 'Archiving selected files...';
            const names = new Map(state.candidates.map(entry => [entry.id, entry.name]));
            const ids = selectedCandidates().map(entry => entry.id);
            const handle = state.handle;
            let message = '';
            render();
            try {
                const data = await request('archive', { handle, ids });
                if (!Array.isArray(data.results)) throw new Error(uiText('The archive result could not be read. Check old defaults before retrying.'));
                const failed = data.results.filter(result => !result.ok);
                for (const result of data.results) {
                    if (result.ok) { state.selected.delete(result.id); state.changed = true; }
                }
                message = failed.length ? failed.map(result => `${names.get(result.id) || t`File`}: ${result.reason ? localizeMessage(result.reason) : t`Could not archive this file.`}`).join(' ')
                    : t`Selected old defaults are safely archived.`;
                const warning = await fetchInventory();
                status.textContent = handle === state.handle ? [message, warning].filter(Boolean).join(' ') : 'Account changed. Check the files for this account.';
                if (failed.length) state.retry = archive;
            } catch (error) {
                status.textContent = [message, shownError(error)].filter(Boolean).join(' ');
                state.retry = message ? load : archive;
            } finally {
                state.busy = false;
                render();
            }
        }
        async function restoreOne(id) {
            if (state.busy) return;
            rememberFocus();
            state.busy = true;
            state.retry = null;
            status.textContent = 'Restoring archived file...';
            const handle = state.handle;
            let message = '';
            render();
            try {
                const data = await request('restore', { handle, id });
                if (!data.ok || typeof data.name !== 'string') throw new Error(uiText('The restore result could not be read. Check old defaults before retrying.'));
                message = t`Restored as ${data.name}.`;
                state.changed = true;
                const warning = await fetchInventory();
                status.textContent = handle === state.handle ? [message, warning].filter(Boolean).join(' ') : 'Account changed. Check the files for this account.';
            } catch (error) {
                status.textContent = [message, shownError(error)].filter(Boolean).join(' ');
                state.retry = message ? load : () => restoreOne(id);
            } finally {
                state.busy = false;
                render();
            }
        }
        toggle.addEventListener('click', event => {
            event.stopPropagation();
            const open = body.hidden;
            body.hidden = !open;
            body.style.display = open ? 'block' : 'none';
            toggle.setAttribute('aria-expanded', String(open));
            if (open && !state.loaded) void load();
        });
        checkButton.addEventListener('click', () => void load());
        archiveButton.addEventListener('click', () => void archive());
        retryButton.addEventListener('click', () => { if (state.retry) void state.retry(); });
        reloadButton.addEventListener('click', () => window.location.reload());
        render();
    }

    function promoteCacheAccount() {
        const col1 = document.querySelector('[name="UserSettingsFirstColumn"]');
        const col2 = document.querySelector('[name="UserSettingsSecondColumn"]');
        const accountControls = document.getElementById('account_controls');
        const cacheActions = document.getElementById('user-settings-utility-actions');

        // Create Account Controls drawer in Col 1
        if (accountControls && col1 && !document.getElementById('sb-account-settings-drawer')) {
            const accountDrawer = document.createElement('div');
            accountDrawer.id = 'sb-account-settings-drawer';
            accountDrawer.className = 'inline-drawer wide100p flexFlowColumn sb-settings-subdrawer';
            accountDrawer.setAttribute('data-settings-tab', 'account-data');
            accountDrawer.innerHTML = `
                <div class="inline-drawer-toggle inline-drawer-header userSettingsInnerExpandable" title="Your account, sign-in passkeys and admin controls." data-i18n="[title]Your account, sign-in passkeys and admin controls." data-sb-search-aliases="Cache &amp; Account, Passkeys">
                    <b><i class="fa-solid fa-user-shield"></i> <span data-i18n="Account Settings">Account Settings</span></b>
                    <div class="fa-solid fa-circle-chevron-down inline-drawer-icon down"></div>
                </div>
                <div class="inline-drawer-content sb-settings-subdrawer-body" style="display:block">
                </div>
            `;
            accountControls.parentNode.insertBefore(accountDrawer, accountControls);
            accountDrawer.querySelector('.inline-drawer-content').appendChild(accountControls);
            const passkeyControls = document.getElementById('passkey_controls');
            if (passkeyControls) {
                accountDrawer.querySelector('.inline-drawer-content').appendChild(passkeyControls);
            }
            col1.appendChild(accountDrawer);
        } else if (document.getElementById('sb-account-settings-drawer')) {
            // Late-arriving passkey section still belongs in the account drawer.
            const passkeyControls = document.getElementById('passkey_controls');
            const accountDrawer = document.getElementById('sb-account-settings-drawer');
            if (passkeyControls && accountDrawer && !accountDrawer.contains(passkeyControls)) {
                accountDrawer.querySelector('.inline-drawer-content').appendChild(passkeyControls);
            }
        }

        // Create Cache Utilities drawer in Col 2
        if (cacheActions && col2 && !document.getElementById('sb-cache-settings-drawer')) {
            const cacheDrawer = document.createElement('div');
            cacheDrawer.id = 'sb-cache-settings-drawer';
            cacheDrawer.className = 'inline-drawer wide100p flexFlowColumn sb-settings-subdrawer';
            cacheDrawer.setAttribute('data-settings-tab', 'account-data');
            cacheDrawer.innerHTML = `
                <div class="inline-drawer-toggle inline-drawer-header userSettingsInnerExpandable" title="Clear temporary files, the browser cache and other data saved on this device." data-i18n="[title]Clear temporary files, the browser cache and other data saved on this device." data-sb-search-aliases="Cache &amp; Account">
                    <b><i class="fa-solid fa-broom"></i> <span data-i18n="Cache &amp; Storage Utilities">Cache &amp; Storage Utilities</span></b>
                    <div class="fa-solid fa-circle-chevron-down inline-drawer-icon down"></div>
                </div>
                <div class="inline-drawer-content sb-settings-subdrawer-body" style="display:none">
                </div>
            `;
            cacheActions.parentNode.insertBefore(cacheDrawer, cacheActions);
            cacheDrawer.querySelector('.inline-drawer-content').appendChild(cacheActions);
            col2.appendChild(cacheDrawer);
        }

        createLitterboxDrawer(col2 || col1);
        createRetiredContentDrawer(col2 || col1);
    }

    // Every drawer this fork owns, tab by tab, in the order it appears on that tab.
    const SETTINGS_TAB_LAYOUT = Object.freeze({
        'appearance': Object.freeze([
            'AppearanceSection',
            'sb-theme-presets-drawer',
            'sb-shell-style-drawer',
            'sb-panel-look-drawer',
            'sb-theme-colors-drawer',
            'sb-avatar-chat-styles-drawer',
            'AppearanceLayoutSection',
            'ThemeTogglesSection',
            'sb-interface-drawer',
            'sb-paper-texture-drawer',
            'GoogleFont-block',
            'CustomCSS-block',
        ]),
        'layout': Object.freeze([
            'sb-simple-mode-drawer',
            'sb-page-tours-drawer',
            'DesktopSection',
            'MobileSection',
            'sb-quick-access-shortcuts-drawer',
            'sb-topbar-label-drawer',
            'MovingUISection',
        ]),
        'chat': Object.freeze([
            'ChatCharactersSection',
            'CharacterHandlingSection',
            'sb-character-prompts-drawer',
            'AutoSwipeContinueSection',
        ]),
        'privacy-alerts': Object.freeze([
            'sb-notifications-drawer',
            'sb-privacy-drawer',
        ]),
        'account-data': Object.freeze([
            'sb-account-settings-drawer',
            'nn-device-sync-drawer',
            'SillyTavernImportSection',
            'sb-cache-settings-drawer',
            'nn-litterbox-drawer',
            'nn-retired-content-drawer',
            'sb-aggressive-dom-unload-drawer',
        ]),
        'advanced': Object.freeze([
            'AutoCompleteToggle',
            'ChatFineTuningSection',
            'sb-prompt-context-drawer',
            'sb-developer-drawer',
            'sb-reply-sliders-drawer',
            'sb-reply-display-drawer',
            'sb-ios-webkit-streaming-drawer',
            'sb-android-streaming-drawer',
        ]),
    });

    function findSettingsLayoutDrawer(idOrName) {
        return document.getElementById(idOrName) || document.querySelector(`[name="${idOrName}"]`);
    }

    function tagDrawersWithCategories() {
        for (const [tab, ids] of Object.entries(SETTINGS_TAB_LAYOUT)) {
            for (const idOrName of ids) {
                const el = findSettingsLayoutDrawer(idOrName);
                if (el && el.getAttribute('data-settings-tab') !== tab) {
                    el.setAttribute('data-settings-tab', tab);
                }
            }
        }
    }

    // The settings columns render as one flowing list (display: contents), so the order on screen
    // is the order in the page. Put this fork's drawers in tab order, at the end of the second
    // column, and leave anything else (extension drawers) where it already is. Moves happen only
    // when the order is wrong, so running this again after late drawers arrive costs nothing.
    function arrangeSettingsDrawers() {
        const col2 = document.querySelector('[name="UserSettingsSecondColumn"]');
        if (!(col2 instanceof HTMLElement)) return;
        const ordered = Object.values(SETTINGS_TAB_LAYOUT)
            .flat()
            .map(findSettingsLayoutDrawer)
            .filter(drawer => drawer instanceof HTMLElement && drawer.closest('#user-settings-block-content'));
        const inPlace = ordered.every((drawer, index) => drawer.parentElement === col2
            && (index === 0 || ordered[index - 1].compareDocumentPosition(drawer) & Node.DOCUMENT_POSITION_FOLLOWING));
        if (inPlace) return;
        col2.append(...ordered);
    }

    // Third-party extensions append their settings drawers long after initialize() runs, and the
    // map above only knows this fork's own drawers. Give the leftovers a home so they show up in
    // exactly one tab instead of every tab.
    const DEFAULT_SETTINGS_TAB = 'advanced';
    const SETTINGS_SEARCH_DELAY_MS = 120;

    function tagUntaggedDrawers() {
        const content = document.getElementById('user-settings-block-content');
        if (!content) return;

        content.querySelectorAll('.inline-drawer:not([data-settings-tab])').forEach(drawer => {
            // A drawer nested inside an already-tagged section rides its parent's visibility.
            if (drawer.parentElement?.closest('.inline-drawer[data-settings-tab]')) return;
            drawer.setAttribute('data-settings-tab', DEFAULT_SETTINGS_TAB);
        });
    }

    const SETTINGS_CATEGORIES = Object.freeze([
        { id: 'appearance', label: 'Appearance', icon: 'fa-palette' },
        { id: 'layout', label: 'Layout', icon: 'fa-table-columns' },
        { id: 'chat', label: 'Chat', icon: 'fa-comments' },
        { id: 'privacy-alerts', label: 'Privacy & alerts', icon: 'fa-bell' },
        { id: 'account-data', label: 'Account & data', icon: 'fa-user-shield' },
        { id: 'advanced', label: 'Advanced', icon: 'fa-flask' },
    ]);
    // Tab ids from before the six-tab layout. Saved choices, links and extensions that still use
    // them land on the tab that now holds those settings.
    const LEGACY_SETTINGS_CATEGORY_IDS = Object.freeze({
        'chat-writing': 'chat',
        'system-device': 'account-data',
        'cache-account': 'account-data',
        'device-sync': 'account-data',
    });
    const SETTINGS_CATEGORY_STORAGE_KEY = 'sb-settings-category';
    const SIMPLE_MODE_HIDDEN_CATEGORIES = Object.freeze(new Set(['advanced']));
    const settingsControllerState = { controller: null };
    const extensionsControllerState = { controller: null };

    function resolveSettingsCategoryId(categoryId) {
        const id = LEGACY_SETTINGS_CATEGORY_IDS[categoryId] || categoryId;
        return SETTINGS_CATEGORIES.some(category => category.id === id) ? id : null;
    }

    function getSettingsCategory(categoryId) {
        const id = resolveSettingsCategoryId(categoryId);
        return SETTINGS_CATEGORIES.find(category => category.id === id) || SETTINGS_CATEGORIES[0];
    }

    function isSettingsCategoryAvailable(categoryId) {
        return !(SIMPLE_MODE_HIDDEN_CATEGORIES.has(categoryId) && isSimpleModeEnabled());
    }

    function readSavedSettingsCategory() {
        try {
            const saved = globalThis.localStorage?.getItem(SETTINGS_CATEGORY_STORAGE_KEY);
            const categoryId = resolveSettingsCategoryId(saved);
            if (categoryId && categoryId !== saved) {
                globalThis.localStorage.setItem(SETTINGS_CATEGORY_STORAGE_KEY, categoryId);
            }
            return categoryId;
        } catch {
            return null;
        }
    }

    function saveSettingsCategory(categoryId) {
        try {
            globalThis.localStorage?.setItem(SETTINGS_CATEGORY_STORAGE_KEY, categoryId);
        } catch {
            // Private browsing can refuse storage; the tab still switches.
        }
    }

    function getSettingsTopDrawers(content) {
        if (!(content instanceof HTMLElement)) {
            return [];
        }

        return Array.from(content.querySelectorAll('.inline-drawer[data-settings-tab]')).filter(drawer => (
            !drawer.parentElement?.closest('.inline-drawer[data-settings-tab]')
            && drawer.getAttribute('data-sb-platform-hidden') !== 'true'
            && isSettingsCategoryAvailable(drawer.dataset.settingsTab)
        ));
    }

    // Renamed settings keep their old names as search aliases, so 'UI Theme' still finds Theme.
    function getSettingsDrawerSearchText(drawer) {
        const aliases = [drawer, ...drawer.querySelectorAll('[data-sb-search-aliases]')]
            .map(element => element.getAttribute('data-sb-search-aliases') || '')
            .filter(Boolean);
        return [drawer.textContent, ...aliases].join(' ');
    }

    function normalizeSettingsSearchText(value) {
        return foldSearchText(value).replace(/\s+/g, ' ').trim();
    }

    function clearSettingsSearch(searchInput) {
        if (!searchInput || !searchInput.value) {
            return;
        }
        searchInput.value = '';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    }

    function markSearchIndexIgnored(element) {
        element?.setAttribute('data-sb-search-index-ignore', 'true');
        return element;
    }

    const MISO_GUIDE_ROOT_ID = 'nn-settings-miso-guide';
    const MISO_GUIDE_TRIGGER_ID = 'nn-settings-ask-miso';
    const MISO_GUIDE_STORAGE_KEY = 'NeconyanMisoSettingsGuide.v1';
    const MISO_SETTING_CONTROLS = Object.freeze({
        chatDisplay: 'chat_display',
        fontScale: 'font_scale',
        lineSpacing: 'line_spacing',
        messageTokenCount: 'messageTokensEnabled',
        messageTimer: 'messageTimerEnabled',
        messageModelName: 'messageModelNameEnabled',
        reducedMotion: 'reduced_motion',
        fastUi: 'fast_ui_mode',
        autoLoadChat: 'auto-load-chat-checkbox',
        replyLocation: 'reply_generation_location',
        smoothStreaming: 'smooth_streaming',
        quickContinue: 'quick_continue',
        quickImpersonate: 'quick_impersonate',
        sendOnEnter: 'send_on_enter',
        messageSound: 'play_message_sound',
        backgroundSound: 'play_sound_unfocused',
        spoilerFree: 'spoiler_free_mode',
        lowMemoryMode: 'low_memory_mode',
        streamingFps: 'streaming_fps',
        chatTruncation: 'chat_truncation',
    });
    const MISO_SETTING_IDS = Object.freeze([
        ...Object.keys(MISO_SETTING_CONTROLS),
        'simpleMode',
        'compactMode',
        'kittyless',
    ]);

    let misoGuideInstance = null;
    let misoGuideLoading = null;

    function misoControl(settingId) {
        const controlId = MISO_SETTING_CONTROLS[settingId];
        return controlId ? document.getElementById(controlId) : null;
    }

    function readMisoEffectiveValue(settingId) {
        switch (settingId) {
            case 'simpleMode':
                return isSimpleModeEnabled();
            case 'compactMode':
                return Boolean(globalThis.NeconyanShell?.getCompactMode?.());
            case 'kittyless':
                return document.documentElement.dataset.sbKittyless === 'true';
            case 'chatDisplay':
                return Number(power_user.chat_display);
            case 'fontScale':
                return Number(power_user.font_scale);
            case 'lineSpacing':
                return Number(power_user.line_spacing);
            case 'messageTokenCount':
                return Boolean(power_user.message_token_count_enabled);
            case 'messageTimer':
                return Boolean(power_user.timer_enabled);
            case 'messageModelName':
                return Boolean(power_user.timestamp_model_name);
            case 'reducedMotion': {
                const input = misoControl('reducedMotion');
                return input instanceof HTMLInputElement ? input.checked : Boolean(power_user.reduced_motion);
            }
            case 'fastUi':
                return Boolean(getEffectiveFastUiMode());
            case 'autoLoadChat':
                return Boolean(power_user.auto_load_chat);
            case 'replyLocation':
                return power_user.reply_generation_location === 'server' ? 'server' : 'browser';
            case 'smoothStreaming':
                return Boolean(power_user.smooth_streaming);
            case 'quickContinue':
                return Boolean(power_user.quick_continue);
            case 'quickImpersonate':
                return Boolean(power_user.quick_impersonate);
            case 'sendOnEnter':
                return Number(power_user.send_on_enter);
            case 'messageSound':
                return Boolean(power_user.play_message_sound);
            case 'backgroundSound':
                return Boolean(power_user.play_sound_unfocused);
            case 'spoilerFree':
                return Boolean(power_user.spoiler_free_mode);
            case 'lowMemoryMode':
                return getLowMemoryState().mode;
            case 'streamingFps':
                return Number(power_user.streaming_fps);
            case 'chatTruncation':
                return Number(getEffectiveLowMemoryPolicy().roleplayWindowSize);
            default:
                return undefined;
        }
    }

    function readMisoRawValue(settingId) {
        if (settingId === 'reducedMotion') return Boolean(power_user.reduced_motion);
        if (settingId === 'fastUi') return Boolean(power_user.fast_ui_mode);
        if (settingId === 'chatTruncation') return Number(power_user.chat_truncation);
        return readMisoEffectiveValue(settingId);
    }

    function getMisoValues() {
        return Object.fromEntries(MISO_SETTING_IDS.map(settingId => [settingId, readMisoEffectiveValue(settingId)]));
    }

    function getMisoLockedSettings() {
        const locked = {};
        const reducedMotion = misoControl('reducedMotion');
        if (reducedMotion instanceof HTMLInputElement && reducedMotion.disabled) {
            locked.reducedMotion = 'Your device asks for reduced motion, so Miso cannot turn it off.';
        }
        const kittyless = document.getElementById('sb-kittyless-enabled-input');
        if (kittyless instanceof HTMLInputElement && kittyless.disabled) {
            locked.kittyless = 'The current Shell Style hides the cats itself, so Miso cannot change this here.';
        }
        if (power_user.aggressive_dom_unload) {
            const windowSize = Number(power_user.aggressive_dom_window_size) || 5;
            locked.chatTruncation = `Unload older messages keeps the chat at ${windowSize} messages. Turn it off, just below Messages to load in Settings → Chat → Chat & messages, before changing Messages to load.`;
        }
        return locked;
    }

    function getMisoBlockedReason() {
        const missing = Object.values(MISO_SETTING_CONTROLS).filter(controlId => !document.getElementById(controlId));
        if (missing.length) return 'The settings page is still loading. Wait a moment and try again.';
        if (!(document.getElementById('sb-kittyless-enabled-input') instanceof HTMLInputElement)) {
            return 'The appearance settings are still loading. Wait a moment and try again.';
        }
        if (typeof globalThis.NeconyanShell?.setCompactMode !== 'function') {
            return 'The app shell is still loading. Wait a moment and try again.';
        }
        return '';
    }

    function applyMisoSetting(settingId, value) {
        if (settingId === 'simpleMode') {
            setSimpleModeEnabled(Boolean(value));
            return;
        }
        if (settingId === 'compactMode') {
            if (typeof globalThis.NeconyanShell?.setCompactMode !== 'function') {
                throw new Error(uiText('The compact layout control is not ready.'));
            }
            globalThis.NeconyanShell.setCompactMode(Boolean(value));
            return;
        }
        if (settingId === 'kittyless') {
            const input = document.getElementById('sb-kittyless-enabled-input');
            if (!(input instanceof HTMLInputElement)) throw new Error(uiText('The cat decoration control is not ready.'));
            const next = Boolean(value);
            if (input.disabled && input.checked !== next) {
                throw new Error(uiText('The current shell style sets the cat decorations itself.'));
            }
            if (input.checked !== next) {
                input.checked = next;
                input.dispatchEvent(new Event('change', { bubbles: true }));
            }
            return;
        }

        const control = misoControl(settingId);
        if (settingId === 'reducedMotion' && control instanceof HTMLInputElement && control.disabled) {
            const next = Boolean(value);
            if (control.checked === next) return;
            throw new Error(uiText('Your device asks for reduced motion, so Miso will not turn it off.'));
        }
        if (control instanceof HTMLInputElement && control.type === 'checkbox') {
            const next = Boolean(value);
            if (readMisoRawValue(settingId) !== next || control.checked !== next) {
                control.checked = next;
                control.dispatchEvent(new Event('input', { bubbles: true }));
                control.dispatchEvent(new Event('change', { bubbles: true }));
            }
            return;
        }
        if (control instanceof HTMLInputElement && control.type === 'range') {
            control.value = String(value);
            control.dispatchEvent(new Event('input', { bubbles: true }));
            control.dispatchEvent(new Event('change', { bubbles: true }));
            const counter = document.getElementById(`${control.id}_counter`);
            if (counter instanceof HTMLInputElement) counter.value = String(value);
            return;
        }
        if (control instanceof HTMLSelectElement) {
            control.value = String(value);
            control.dispatchEvent(new Event('change', { bubbles: true }));
            return;
        }
        throw new Error(uiText('That setting control is not ready.'));
    }

    function cloneLowMemoryPreferences(value) {
        try {
            return JSON.parse(JSON.stringify(value ?? createDefaultLowMemoryPreferences()));
        } catch {
            return createDefaultLowMemoryPreferences();
        }
    }

    function captureMisoSnapshot(settingIds) {
        const ids = [...new Set(settingIds)];
        const tracksLowMemoryPreferences = ids.some(settingId => settingId === 'fastUi' || settingId === 'chatTruncation');
        return {
            values: Object.fromEntries(ids.map(settingId => [settingId, readMisoRawValue(settingId)])),
            effective: Object.fromEntries(ids.map(settingId => [settingId, readMisoEffectiveValue(settingId)])),
            lowMemoryPreferences: tracksLowMemoryPreferences ? cloneLowMemoryPreferences(power_user.low_memory_preferences) : null,
        };
    }

    function restoreMisoSnapshot(snapshot) {
        if (!snapshot || typeof snapshot !== 'object') throw new Error(uiText('There is no saved state to put back.'));
        const values = snapshot.values ?? {};
        if (Object.hasOwn(values, 'lowMemoryMode')) {
            applyMisoSetting('lowMemoryMode', values.lowMemoryMode);
        }
        for (const [settingId, value] of Object.entries(values)) {
            if (settingId === 'lowMemoryMode') continue;
            applyMisoSetting(settingId, value);
        }
        if (snapshot.lowMemoryPreferences && typeof snapshot.lowMemoryPreferences === 'object') {
            power_user.low_memory_preferences = cloneLowMemoryPreferences(snapshot.lowMemoryPreferences);
            syncLowMemorySettingsUi();
            // Re-run the current mode so the checkbox, notes and policy follow the restored flags.
            applyMisoSetting('lowMemoryMode', getLowMemoryState().mode);
        }
    }

    function getMisoLowMemoryPreferences() {
        return JSON.stringify(power_user.low_memory_preferences ?? null);
    }

    function findMisoSettingControl(settingId) {
        if (settingId === 'simpleMode') return document.getElementById('sb-simple-mode-input');
        if (settingId === 'kittyless') return document.getElementById('sb-kittyless-enabled-input');
        if (settingId === 'compactMode') {
            const mode = globalThis.NeconyanShell?.isMobileViewport?.() ? 'mobile' : 'desktop';
            return document.querySelector(`[data-sb-compact-mode-input="${mode}"]`);
        }
        if (settingId === 'chatDisplay') {
            // The chat style select stays hidden behind the style gallery, so point at the gallery people actually use.
            const gallery = document.getElementById('nn-chat-style-gallery');
            if (gallery instanceof HTMLElement && !gallery.hidden) return gallery;
        }
        return misoControl(settingId);
    }

    // 'Find it in' on a Miso pick: open the right tab and drawer, then scroll to the control.
    function revealMisoSetting(settingId) {
        const control = findMisoSettingControl(settingId);
        if (!(control instanceof HTMLElement)) return false;
        const target = control.closest('.nn-vt-row, .nn-cw-field, .sb-theme-slider-group, label') || control;
        if (typeof globalThis.NeconyanShell?.revealSettingsElement === 'function') {
            globalThis.NeconyanShell.revealSettingsElement(target);
            return true;
        }
        const drawer = target.closest('.inline-drawer[data-settings-tab]');
        if (drawer instanceof HTMLElement) {
            settingsControllerState.controller?.setCategory(drawer.dataset.settingsTab);
        }
        target.scrollIntoView({ block: 'center' });
        return true;
    }

    function createMisoGuideDeps() {
        return {
            revealSetting: revealMisoSetting,
            getValues: getMisoValues,
            getLockedSettings: getMisoLockedSettings,
            getBlockedReason: getMisoBlockedReason,
            applySetting: applyMisoSetting,
            captureSnapshot: captureMisoSnapshot,
            restoreSnapshot: restoreMisoSnapshot,
            getLowMemoryPreferences: getMisoLowMemoryPreferences,
            loadAnswers: () => accountStorage.getItem(MISO_GUIDE_STORAGE_KEY),
            saveAnswers: value => accountStorage.setItem(MISO_GUIDE_STORAGE_KEY, JSON.stringify(value)),
        };
    }

    async function ensureMisoSettingsGuide(root) {
        if (misoGuideInstance) return misoGuideInstance;
        if (!misoGuideLoading) {
            misoGuideLoading = import('./miso-settings-guide.js')
                .then(({ createMisoSettingsGuide }) => {
                    misoGuideInstance = createMisoSettingsGuide({ root, deps: createMisoGuideDeps() });
                    return misoGuideInstance;
                })
                .finally(() => {
                    misoGuideLoading = null;
                });
        }
        return misoGuideLoading;
    }

    async function toggleMisoSettingsGuide(root, trigger) {
        if (misoGuideInstance?.isOpen) {
            misoGuideInstance.close();
            return;
        }
        if (misoGuideLoading) return;
        trigger.setAttribute('aria-busy', 'true');
        try {
            const guide = await ensureMisoSettingsGuide(root);
            guide.open();
        } catch (error) {
            console.error('[Neconyan] Miso\'s settings guide could not be opened.', error);
            trigger.setAttribute('aria-expanded', 'false');
            trigger.title = t`Miso could not open. Reload the page and try again.`;
        } finally {
            trigger.setAttribute('aria-busy', 'false');
        }
    }

    function createSettingsNavigator(content) {
        if (!(content instanceof HTMLElement) || !(content.parentElement instanceof HTMLElement)) {
            return null;
        }

        const existingLayout = content.closest('.sb-settings-layout');
        if (existingLayout instanceof HTMLElement) {
            return existingLayout;
        }

        const sourceParent = content.parentElement;
        const layout = document.createElement('div');
        layout.className = 'sb-settings-layout';

        const navColumn = document.createElement('div');
        navColumn.className = 'sb-settings-nav-column';

        const nav = markSearchIndexIgnored(document.createElement('nav'));
        nav.id = 'sb-settings-tabs';
        nav.className = 'sb-settings-tabs-nav';
        nav.setAttribute('aria-label', 'Settings categories');

        const detail = document.createElement('div');
        detail.className = 'sb-settings-detail';

        const searchBar = markSearchIndexIgnored(document.createElement('div'));
        searchBar.className = 'sb-settings-search';
        const searchLabel = document.createElement('label');
        searchLabel.className = 'sb-settings-search-label';
        searchLabel.textContent = 'Find a setting';
        const searchInput = document.getElementById('settingsSearch');
        if (searchInput instanceof HTMLInputElement || searchInput instanceof HTMLTextAreaElement) {
            searchInput.classList.remove('sb-legacy-search-hidden');
            searchInput.setAttribute('aria-label', 'Find a setting');
            searchLabel.htmlFor = searchInput.id;
            searchBar.append(searchLabel, searchInput);
        }

        const askMiso = markSearchIndexIgnored(document.createElement('button'));
        askMiso.type = 'button';
        askMiso.id = MISO_GUIDE_TRIGGER_ID;
        askMiso.className = 'menu_button menu_button_icon sb-settings-ask-miso';
        askMiso.setAttribute('aria-expanded', 'false');
        askMiso.setAttribute('aria-controls', MISO_GUIDE_ROOT_ID);
        const askMisoIcon = document.createElement('i');
        askMisoIcon.className = 'fa-solid fa-wand-magic-sparkles';
        askMisoIcon.setAttribute('aria-hidden', 'true');
        const askMisoLabel = document.createElement('span');
        askMisoLabel.textContent = 'Help me choose';
        askMiso.append(askMisoIcon, askMisoLabel);
        searchBar.append(askMiso);

        const misoGuideRoot = markSearchIndexIgnored(document.createElement('section'));
        misoGuideRoot.id = MISO_GUIDE_ROOT_ID;
        misoGuideRoot.className = 'nn-miso-guide';
        misoGuideRoot.hidden = true;
        misoGuideRoot.setAttribute('aria-label', 'Miso\'s settings guide');
        askMiso.addEventListener('click', () => {
            void toggleMisoSettingsGuide(misoGuideRoot, askMiso);
        });

        const heading = markSearchIndexIgnored(document.createElement('h3'));
        heading.className = 'sb-settings-detail-heading';
        const resultCount = document.createElement('p');
        resultCount.className = 'sb-settings-search-count';
        resultCount.setAttribute('role', 'status');
        resultCount.setAttribute('aria-live', 'polite');
        const noResults = document.createElement('p');
        noResults.className = 'sb-settings-no-results';
        noResults.textContent = 'No settings match that search.';
        noResults.hidden = true;

        for (const category of SETTINGS_CATEGORIES) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'sb-settings-tab-btn';
            button.dataset.tab = category.id;
            button.innerHTML = `<i class="fa-solid ${category.icon}" aria-hidden="true"></i><span data-i18n="${category.label}">${category.label}</span>`;
            nav.appendChild(button);
        }

        navColumn.append(nav);
        layout.append(navColumn, detail);
        sourceParent.insertBefore(layout, content);
        detail.append(searchBar, misoGuideRoot, heading, resultCount, noResults, content);

        return {
            layout,
            nav,
            detail,
            heading,
            resultCount,
            noResults,
            searchInput,
            askMiso,
            misoGuideRoot,
            content,
            settingsBlock: document.getElementById('user-settings-block'),
        };
    }

    function createSettingsController(content) {
        const refs = createSettingsNavigator(content);
        if (!refs) {
            return null;
        }

        const pickAvailableCategory = categoryId => {
            const resolved = getSettingsCategory(categoryId).id;
            return isSettingsCategoryAvailable(resolved) ? resolved : SETTINGS_CATEGORIES[0].id;
        };

        let activeCategory = pickAvailableCategory(readSavedSettingsCategory() || refs.content.dataset.activeTab);
        let query = '';
        let drawers = [];

        const setCategory = (categoryId, { persist = true } = {}) => {
            activeCategory = pickAvailableCategory(categoryId);
            if (persist) saveSettingsCategory(activeCategory);
            const category = getSettingsCategory(activeCategory);
            for (const root of [refs.layout, refs.detail, refs.content, refs.settingsBlock]) {
                root?.setAttribute('data-active-tab', activeCategory);
            }
            refs.heading.textContent = category.label;
            refs.nav.querySelectorAll('.sb-settings-tab-btn').forEach(button => {
                const isActive = button.dataset.tab === activeCategory;
                button.classList.toggle('active', isActive);
                if (isActive) {
                    button.setAttribute('aria-current', 'page');
                } else {
                    button.removeAttribute('aria-current');
                }
            });
            return activeCategory;
        };

        const applySearch = () => {
            drawers = getSettingsTopDrawers(refs.content);
            query = normalizeSettingsSearchText(refs.searchInput?.value);
            if (query) {
                refs.content.setAttribute('data-search-active', 'true');
            } else {
                refs.content.removeAttribute('data-search-active');
            }
            const heading = query ? 'Search results' : getSettingsCategory(activeCategory).label;
            if (refs.heading.textContent !== heading) refs.heading.textContent = heading;

            let matches = 0;
            for (const drawer of drawers) {
                const isMatch = !query || normalizeSettingsSearchText(getSettingsDrawerSearchText(drawer)).includes(query);
                // Only real changes: every hidden write restyles the whole panel, because
                // :has() rules elsewhere watch the attribute.
                if (drawer.hidden === isMatch) drawer.hidden = !isMatch;
                matches += Number(isMatch);
            }

            const count = query ? formatInterfaceCount('settings_found', matches, { translate, getCurrentLocale }) : '';
            if (refs.resultCount.textContent !== count) refs.resultCount.textContent = count;
            const noResultsHidden = !query || matches > 0;
            if (refs.noResults.hidden !== noResultsHidden) refs.noResults.hidden = noResultsHidden;
        };

        const revealTarget = target => {
            if (!(target instanceof HTMLElement) || !refs.content.contains(target)) {
                return;
            }

            const drawer = target.closest('.inline-drawer[data-settings-tab]');
            if (drawer?.dataset.settingsTab) {
                setCategory(drawer.dataset.settingsTab);
            }
            clearSettingsSearch(refs.searchInput);
            applySearch();
        };

        refs.nav.querySelectorAll('.sb-settings-tab-btn').forEach(button => {
            button.addEventListener('click', () => {
                clearSettingsSearch(refs.searchInput);
                setCategory(button.dataset.tab);
                applySearch();
            });
        });
        globalThis.addEventListener?.(SIMPLE_MODE_EVENT, () => {
            if (!isSettingsCategoryAvailable(activeCategory)) {
                setCategory(SETTINGS_CATEGORIES[0].id);
            }
            applySearch();
        });
        refs.content.addEventListener('sb:reveal-search-target', event => {
            revealTarget(event.detail?.target || event.target);
        });

        const refresh = () => {
            setCategory(activeCategory, { persist: false });
            applySearch();
        };

        const selectCategory = categoryId => {
            clearSettingsSearch(refs.searchInput);
            const selected = setCategory(categoryId);
            applySearch();
            return selected;
        };

        refresh();
        return { refs, refresh, revealTarget, setCategory: selectCategory, getCategory: () => activeCategory };
    }

    function setupSearchIntegration(controller) {
        const searchInput = controller?.refs?.searchInput;
        if (!(searchInput instanceof HTMLInputElement || searchInput instanceof HTMLTextAreaElement)
            || searchInput.dataset.sbSettingsSearchBound === 'true') {
            return;
        }

        searchInput.dataset.sbSettingsSearchBound = 'true';
        // Each pass reads the text of every settings drawer, so typing waits for a pause.
        let searchTimer = 0;
        const handleSearchChange = () => {
            clearTimeout(searchTimer);
            controller.refresh();
        };
        searchInput.addEventListener('input', () => {
            clearTimeout(searchTimer);
            searchTimer = setTimeout(handleSearchChange, SETTINGS_SEARCH_DELAY_MS);
        });
        searchInput.addEventListener('change', handleSearchChange);
    }

    function watchForLateDrawers(controller) {
        const content = document.getElementById('user-settings-block-content');
        if (!content || typeof MutationObserver === 'undefined') return;

        let queued = 0;
        const observer = new MutationObserver(() => {
            if (queued) return;
            queued = requestAnimationFrame(() => {
                queued = 0;
                ensureSettingsHeaderIcons();
                ensureMovingUIPresetCards();
                tagDrawersWithCategories();
                tagUntaggedDrawers();
                arrangeSettingsDrawers();
                controller?.refresh();
            });
        });

        observer.observe(content, { childList: true, subtree: true });
    }

    const extensionUnitSessionKeys = new WeakMap();
    let nextExtensionUnitSessionKey = 0;
    const extensionPinsStorageKey = 'NeconyanPinnedExtensions.v1';

    function readPinnedExtensionKeys() {
        try {
            const value = JSON.parse(accountStorage.getItem(extensionPinsStorageKey) || '[]');
            return new Set(Array.isArray(value) ? value.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim()) : []);
        } catch {
            return new Set();
        }
    }

    function writePinnedExtensionKeys(keys) {
        accountStorage.setItem(extensionPinsStorageKey, JSON.stringify([...keys]));
    }

    function titleCaseExtensionId(value) {
        return String(value || '')
            .replace(/(?:[_-]?container)$/i, '')
            .replace(/[_-]+/g, ' ')
            .replace(/\b\w/g, character => character.toUpperCase())
            .trim();
    }

    function getExtensionUnitLabel(unit) {
        const explicitName = unit.dataset.extensionName?.trim();
        const header = unit.querySelector('.inline-drawer-header, summary');
        const headerLabel = header?.querySelector('[data-i18n]') || header?.querySelector('b, strong') || header;
        const candidate = unit.querySelector('.extension_name') || headerLabel
            || unit.querySelector('h3, h4, strong');
        const label = candidate?.textContent?.replace(/\s+/g, ' ').trim();
        const explicitLabel = explicitName && !/^(?:Neconyan|Silly(?:Bunny|Tavern))[-_]/i.test(explicitName) ? explicitName : '';
        return explicitLabel || label || titleCaseExtensionId(unit.getAttribute('data-extension-id') || unit.id) || 'Extension';
    }

    function getExtensionUnitId(unit) {
        const existingId = String(unit.id || '').trim();
        if (existingId) {
            return `id:${existingId}`;
        }

        if (!extensionUnitSessionKeys.has(unit)) {
            nextExtensionUnitSessionKey += 1;
            extensionUnitSessionKeys.set(unit, `session-${nextExtensionUnitSessionKey}`);
        }
        return extensionUnitSessionKeys.get(unit);
    }

    function getExtensionUnitSearchText(unit, name, id) {
        const attributeText = Array.from(unit.querySelectorAll('[title], [aria-label]'))
            .flatMap(element => [element.getAttribute('title'), element.getAttribute('aria-label')])
            .filter(Boolean)
            .join(' ');
        return normalizeSettingsSearchText([name, id, unit.textContent, unit.getAttribute('title'), attributeText].join(' '));
    }

    function getExtensionSettingsUnits(host) {
        if (!(host instanceof HTMLElement)) {
            return [];
        }

        return Array.from(host.children).filter(unit => (
            unit instanceof HTMLElement
            && !['SCRIPT', 'STYLE', 'TEMPLATE', 'LINK'].includes(unit.tagName)
            && (unit.children.length > 0 || Boolean(unit.textContent.trim()))
        ));
    }

    function normalizeExtensionLookup(value) {
        return String(value || '')
            .replace(/^id:/i, '')
            .replace(/^third-party[\\/]/i, '')
            .replace(/(?:[_-]?container)$/i, '')
            .replace(/[^a-z0-9]+/gi, '')
            .toLowerCase();
    }

    function getLiveThirdPartyExtensions() {
        const names = typeof extensionNames !== 'undefined' && Array.isArray(extensionNames) ? extensionNames : [];
        const seen = new Set();
        return names.flatMap(name => {
            const type = typeof getExtensionType === 'function' ? getExtensionType(name) : '';
            if (!['local', 'global'].includes(type)) {
                return [];
            }

            const extension = typeof findExtension === 'function' ? findExtension(name) : null;
            const canonicalName = extension?.name || name;
            const key = normalizeExtensionLookup(canonicalName);
            if (!key || seen.has(key)) {
                return [];
            }

            seen.add(key);
            const manifest = typeof getExtensionManifest === 'function' ? getExtensionManifest(canonicalName) || {} : {};
            const displayName = String(manifest.display_name || titleCaseExtensionId(canonicalName) || canonicalName).trim();
            return [{
                key: `third-party:${key}`,
                name: displayName,
                canonicalName,
                displayName,
                searchText: normalizeSettingsSearchText(`${displayName} ${canonicalName} ${manifest.description || ''}`),
            }];
        });
    }

    function getExtensionUnitCandidates(unit, name, id) {
        const data = unit?.dataset || {};
        return [
            data.extensionName,
            data.extensionId,
            unit?.getAttribute?.('data-extension-name'),
            unit?.getAttribute?.('data-extension-id'),
            name,
            id,
            unit?.id,
        ].filter(Boolean);
    }

    function normalizeIncludedToolLookup(value) {
        return normalizeExtensionLookup(value).replace(/^neconyan/, '');
    }

    function unitMatchesSelector(unit, selector) {
        if (!selector || typeof unit?.matches !== 'function') {
            return false;
        }
        try {
            return unit.matches(selector);
        } catch {
            return false;
        }
    }

    function getNeconyanNativeToolDefinitions() {
        const definitions = globalThis.NeconyanNativeTools?.getDefinitions?.();
        return Array.isArray(definitions) ? definitions : [];
    }

    function getIncludedToolDefinition(info) {
        if (info?.scope !== 'built-in') {
            return null;
        }

        // A declared settings drawer identifies the tool whatever language its heading is in.
        const definitions = getNeconyanNativeToolDefinitions();
        const declared = definitions.find(definition => (info.units || [])
            .some(unit => unitMatchesSelector(unit, definition.unit)));
        if (declared) {
            return declared;
        }

        const candidates = [
            info.name,
            ...(info.units || []).flatMap(unit => getExtensionUnitCandidates(unit, info.name, getExtensionUnitId(unit))),
        ].map(normalizeIncludedToolLookup).filter(Boolean);

        return definitions.find(definition => (
            [definition.id, definition.label].filter(Boolean)
                .map(normalizeIncludedToolLookup)
                .some(candidate => candidates.includes(candidate))
        )) || null;
    }

    function getVisibleExtensionGroups(groups, scope) {
        return groups.filter(info => info.scope === scope && !getIncludedToolDefinition(info));
    }

    // Bundled tools keep their settings on their own page, so the page links to them instead.
    function getIncludedToolGroups(groups, scope) {
        return groups.filter(info => info.scope === scope && getIncludedToolDefinition(info));
    }

    function findExtensionGroupForLabel(groups, label) {
        const targetText = normalizeSettingsSearchText(label);
        if (!targetText) {
            return null;
        }
        const exact = groups.filter(info => normalizeSettingsSearchText(info.name) === targetText);
        const contains = groups.filter(info => info.searchText.includes(targetText));
        return exact.find(info => getIncludedToolDefinition(info))
            || exact[0]
            || contains.find(info => getIncludedToolDefinition(info))
            || contains[0]
            || null;
    }

    function findExtensionGroupForTarget(groups, target) {
        return groups.find(info => info.units.some(unit => unit === target || unit.contains?.(target))) || null;
    }

    function findIncludedToolGroup(groups, label, extensionId = label, unitSelector = '') {
        // A declared drawer identifies the tool whatever language its heading is in.
        const declared = unitSelector
            ? groups.find(info => info.scope === 'built-in'
                && info.units.some(unit => unitMatchesSelector(unit, unitSelector)))
            : null;
        if (declared) {
            return declared;
        }

        const normalize = normalizeIncludedToolLookup;
        return groups.find(info => normalize(info.name) === normalize(label)
            || info.units.some(unit => getExtensionUnitCandidates(unit, info.name, getExtensionUnitId(unit))
                .some(candidate => normalize(candidate) === normalize(extensionId)))) || null;
    }

    function findIncludedToolDefinitionByLabel(label) {
        const target = normalizeIncludedToolLookup(label);
        if (!target) {
            return null;
        }
        return getNeconyanNativeToolDefinitions().find(definition => {
            const labelKey = normalizeIncludedToolLookup(definition?.label);
            const idKey = normalizeIncludedToolLookup(definition?.id);
            return labelKey === target || idKey === target;
        }) || null;
    }

    function openIncludedToolDefinition(definition) {
        const opener = globalThis.NeconyanNativeTools?.openSettings;
        if (!definition || typeof opener !== 'function') {
            return false;
        }
        void opener(definition);
        return true;
    }

    function openIncludedToolSettings(info) {
        const definition = getIncludedToolDefinition(info);
        const opener = globalThis.NeconyanNativeTools?.openSettings;
        if (!definition || typeof opener !== 'function') {
            return false;
        }
        void opener(definition);
        return true;
    }

    function findExtensionForUnit(unit, name, id, thirdPartyExtensions) {
        const candidates = getExtensionUnitCandidates(unit, name, id).map(normalizeExtensionLookup).filter(Boolean);
        return thirdPartyExtensions.find(extension => candidates.includes(normalizeExtensionLookup(extension.canonicalName))
            || candidates.includes(normalizeExtensionLookup(extension.displayName))) || null;
    }

    // Search text reads every settings control, and the list refreshes whenever an
    // extension redraws its settings, so it is only built when a search reads it.
    function createExtensionGroup(fields, registrySearchText, firstUnit, firstName, firstId) {
        let searchText = null;
        const group = { ...fields, units: [], searchSources: [] };
        Object.defineProperty(group, 'searchText', {
            enumerable: true,
            get() {
                if (searchText === null) {
                    searchText = normalizeSettingsSearchText([registrySearchText, firstName, firstId, firstUnit.textContent].filter(Boolean).join(' '));
                    for (const [unit, name, id] of group.searchSources) {
                        searchText = normalizeSettingsSearchText(`${searchText} ${getExtensionUnitSearchText(unit, name, id)}`);
                    }
                }
                return searchText;
            },
        });
        return group;
    }

    function collectExtensionGroups(units, thirdPartyExtensions) {
        const groups = new Map();
        for (const unit of units) {
            const id = getExtensionUnitId(unit);
            const name = getExtensionUnitLabel(unit);
            const registryEntry = findExtensionForUnit(unit, name, id, thirdPartyExtensions);
            const normalizedName = normalizeExtensionLookup(name);
            const key = registryEntry?.key || `built-in:${normalizedName || id}`;
            let group = groups.get(key);
            if (!group) {
                group = createExtensionGroup({
                    key,
                    scope: registryEntry ? 'third-party' : 'built-in',
                    name: registryEntry?.displayName || name,
                }, registryEntry?.searchText, unit, name, id);
                groups.set(key, group);
            }
            group.units.push(unit);
            group.searchSources.push([unit, name, id]);
        }

        for (const extension of thirdPartyExtensions) {
            if (!groups.has(extension.key)) {
                groups.set(extension.key, { ...extension, scope: 'third-party', units: [] });
            }
        }

        return Array.from(groups.values()).sort((left, right) => left.name.localeCompare(right.name));
    }

    function createExtensionsController(root, firstHost, secondHost) {
        if (!(root instanceof HTMLElement) || !(firstHost instanceof HTMLElement) || !(secondHost instanceof HTMLElement)) {
            return null;
        }

        const block = root.querySelector(':scope > .extensions_block') || root.querySelector('.extensions_block');
        if (!(block instanceof HTMLElement)) {
            return null;
        }

        const existingLayout = block.querySelector(':scope > .sb-extensions-layout');
        if (existingLayout instanceof HTMLElement) {
            return null;
        }

        const layout = document.createElement('div');
        layout.className = 'sb-extensions-layout';
        const master = markSearchIndexIgnored(document.createElement('aside'));
        master.className = 'sb-extensions-master';
        const masterHeading = document.createElement('h3');
        masterHeading.textContent = 'Extension settings';
        const scope = document.createElement('div');
        scope.className = 'sb-extensions-scope';
        scope.setAttribute('role', 'group');
        scope.setAttribute('aria-label', 'Extension settings scope');
        const scopeButtons = new Map();
        for (const [value, label] of [['third-party', 'Third-party'], ['built-in', 'Built-in']]) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'sb-extensions-scope-button';
            button.dataset.extensionsScope = value;
            button.textContent = label;
            button.setAttribute('aria-pressed', String(value === 'third-party'));
            scopeButtons.set(value, button);
            scope.appendChild(button);
        }
        const searchInput = document.createElement('input');
        searchInput.type = 'search';
        searchInput.className = 'text_pole sb-extensions-search';
        searchInput.placeholder = 'Find an extension';
        searchInput.setAttribute('aria-label', 'Find an extension');
        const mobileSelect = markSearchIndexIgnored(document.createElement('select'));
        mobileSelect.className = 'sb-extensions-select';
        mobileSelect.setAttribute('aria-label', 'Choose an extension');
        const mobilePin = document.createElement('button');
        mobilePin.type = 'button';
        mobilePin.className = 'sb-extension-pin sb-extension-mobile-pin';
        mobilePin.setAttribute('aria-label', 'Pin selected extension');
        const count = document.createElement('p');
        count.className = 'sb-extensions-count';
        count.setAttribute('role', 'status');
        count.setAttribute('aria-live', 'polite');
        const list = markSearchIndexIgnored(document.createElement('div'));
        list.className = 'sb-extensions-list';
        const tools = markSearchIndexIgnored(document.createElement('div'));
        tools.className = 'sb-extensions-tools';
        tools.setAttribute('role', 'group');
        tools.setAttribute('aria-label', 'Tool settings');
        tools.hidden = true;
        const toolsHeading = document.createElement('span');
        toolsHeading.className = 'sb-extensions-tools-heading';
        toolsHeading.textContent = 'Tool settings';
        const toolsList = document.createElement('div');
        toolsList.className = 'sb-extensions-tools-list';
        tools.append(toolsHeading, toolsList);
        const detail = document.createElement('section');
        detail.className = 'sb-extension-detail';
        const empty = document.createElement('p');
        empty.className = 'sb-extensions-empty';

        master.append(masterHeading, scope, searchInput, mobileSelect, mobilePin, count, tools, list);
        layout.append(master, detail);
        block.insertBefore(layout, firstHost);
        detail.append(firstHost, secondHost, empty);

        const state = {
            refs: { root, firstHost, secondHost, searchInput, mobileSelect, list, count, detail, empty, scope, scopeButtons },
            units: [],
            groups: [],
            allGroups: [],
            scope: 'third-party',
            selectedKey: '',
            query: '',
            refresh: null,
            setScope: null,
            focusUnit: null,
            mountedUnits: new Set(),
            mountedOrigins: new Map(),
            mountedHost: null,
            mountedKey: '',
            pinnedKeys: new Set(),
        };

        const ensureUnitPin = (unit, info) => {
            const header = unit.querySelector('.inline-drawer-toggle');
            if (!(header instanceof HTMLElement)) return;
            let pin = header.querySelector(':scope > .sb-extension-unit-pin');
            if (!pin) {
                pin = document.createElement('button');
                pin.type = 'button';
                pin.className = 'sb-extension-pin sb-extension-unit-pin';
                pin.innerHTML = '<i class="fa-solid fa-thumbtack" aria-hidden="true"></i>';
                pin.addEventListener('click', event => {
                    event.preventDefault();
                    event.stopPropagation();
                    const key = pin.dataset.extensionId;
                    if (state.pinnedKeys.has(key)) state.pinnedKeys.delete(key); else state.pinnedKeys.add(key);
                    writePinnedExtensionKeys(state.pinnedKeys);
                    refresh();
                });
                header.appendChild(pin);
            }
            const pinned = state.pinnedKeys.has(info.key);
            pin.dataset.extensionId = info.key;
            pin.setAttribute('aria-pressed', String(pinned));
            const label = pinned ? t`Unpin ${info.name}` : t`Pin ${info.name}`;
            pin.setAttribute('aria-label', label);
            pin.title = label;
        };

        const refresh = () => {
            const units = [...getExtensionSettingsUnits(firstHost), ...getExtensionSettingsUnits(secondHost), ...state.mountedUnits];
            state.pinnedKeys = readPinnedExtensionKeys();
            const thirdPartyExtensions = getLiveThirdPartyExtensions();
            state.allGroups = collectExtensionGroups(units, thirdPartyExtensions);
            state.allGroups.sort((left, right) => {
                const pinDelta = Number(state.pinnedKeys.has(right.key)) - Number(state.pinnedKeys.has(left.key));
                return pinDelta || left.name.localeCompare(right.name);
            });
            const mountedGroup = state.allGroups.find(info => info.key === state.mountedKey);
            if (state.mountedHost?.isConnected && mountedGroup) {
                for (const unit of mountedGroup.units) {
                    if (state.mountedUnits.has(unit)) continue;
                    state.mountedUnits.add(unit);
                    state.mountedOrigins.set(unit, { parent: unit.parentElement, next: unit.nextSibling });
                    state.mountedHost.appendChild(unit);
                }
            }
            const infos = getVisibleExtensionGroups(state.allGroups, state.scope);
            state.units = units;
            state.groups = infos;
            state.query = normalizeSettingsSearchText(searchInput.value);
            const filtered = state.query
                ? infos.filter(info => info.searchText.includes(state.query))
                : infos;
            const selected = filtered.find(info => info.key === state.selectedKey) || filtered[0] || null;
            state.selectedKey = selected?.key || '';

            const focusedControl = list.contains(document.activeElement) ? document.activeElement : null;
            const existingRows = new Map(Array.from(list.querySelectorAll('.sb-extension-master-row'), row => [row.dataset.extensionId, row]));
            const rows = filtered.map(info => {
                let row = existingRows.get(info.key);
                if (!row) {
                    row = document.createElement('div');
                    row.className = 'sb-extension-master-row';
                    const selection = document.createElement('button');
                    selection.type = 'button';
                    selection.className = 'sb-extension-master-item';
                    selection.addEventListener('click', () => {
                        selection.focus({ preventScroll: true });
                        state.selectedKey = selection.dataset.extensionId;
                        refresh();
                    });
                    const pin = document.createElement('button');
                    pin.type = 'button';
                    pin.className = 'sb-extension-pin';
                    pin.addEventListener('click', event => {
                        event.stopPropagation();
                        const key = pin.dataset.extensionId;
                        if (state.pinnedKeys.has(key)) state.pinnedKeys.delete(key); else state.pinnedKeys.add(key);
                        writePinnedExtensionKeys(state.pinnedKeys);
                        refresh();
                    });
                    row.append(selection, pin);
                }
                const selection = row.querySelector('.sb-extension-master-item');
                const pin = row.querySelector('.sb-extension-pin');
                row.dataset.extensionId = info.key;
                selection.dataset.extensionId = info.key;
                selection.dataset.extensionName = info.name;
                if (selection.textContent !== info.name) selection.textContent = info.name;
                selection.setAttribute('aria-current', String(info.key === state.selectedKey));
                pin.dataset.extensionId = info.key;
                pin.setAttribute('aria-pressed', String(state.pinnedKeys.has(info.key)));
                pin.setAttribute('aria-label', state.pinnedKeys.has(info.key) ? t`Unpin ${info.name}` : t`Pin ${info.name}`);
                pin.title = pin.getAttribute('aria-label');
                if (!pin.firstChild) pin.innerHTML = '<i class="fa-solid fa-thumbtack" aria-hidden="true"></i>';
                return row;
            });
            // Reuse rows and their selection/pin buttons so WebKit never loses a pointer target.
            if (rows.length !== list.children.length || rows.some((row, index) => list.children[index] !== row)) list.replaceChildren(...rows);
            mobileSelect.replaceChildren(...filtered.map(info => {
                const option = document.createElement('option');
                option.value = info.key;
                option.dataset.extensionId = info.key;
                option.dataset.extensionName = info.name;
                option.textContent = info.name;
                return option;
            }));
            mobileSelect.value = state.selectedKey;
            mobilePin.dataset.extensionId = state.selectedKey;
            const selectedPinned = state.pinnedKeys.has(state.selectedKey);
            mobilePin.disabled = !state.selectedKey;
            mobilePin.setAttribute('aria-pressed', String(selectedPinned));
            mobilePin.setAttribute('aria-label', state.selectedKey && selectedPinned ? t`Unpin selected extension` : t`Pin selected extension`);
            mobilePin.title = mobilePin.getAttribute('aria-label');
            if (!mobilePin.firstChild) mobilePin.innerHTML = '<i class="fa-solid fa-thumbtack" aria-hidden="true"></i>';
            const toolGroups = getIncludedToolGroups(state.allGroups, state.scope)
                .filter(info => !state.query || info.searchText.includes(state.query));
            const existingTools = new Map(Array.from(toolsList.children, button => [button.dataset.extensionId, button]));
            const toolButtons = toolGroups.map(info => {
                let button = existingTools.get(info.key);
                if (!button) {
                    button = document.createElement('button');
                    button.type = 'button';
                    button.className = 'menu_button sb-extensions-tool';
                    const icon = document.createElement('i');
                    icon.className = 'sb-extensions-tool-icon fa-solid fa-sliders';
                    icon.setAttribute('aria-hidden', 'true');
                    const label = document.createElement('span');
                    label.className = 'sb-extensions-tool-label';
                    const arrow = document.createElement('i');
                    arrow.className = 'sb-extensions-tool-arrow fa-solid fa-chevron-right';
                    arrow.setAttribute('aria-hidden', 'true');
                    button.append(icon, label, arrow);
                    button.addEventListener('click', () => {
                        openIncludedToolSettings(state.allGroups.find(group => group.key === button.dataset.extensionId));
                    });
                }
                const iconName = getIncludedToolDefinition(info)?.icon || 'fa-sliders';
                const iconClassName = `sb-extensions-tool-icon fa-solid ${iconName}`;
                const icon = button.querySelector('.sb-extensions-tool-icon');
                const label = button.querySelector('.sb-extensions-tool-label');
                if (icon && icon.className !== iconClassName) icon.className = iconClassName;
                if (label && label.textContent !== info.name) label.textContent = info.name;
                button.dataset.extensionId = info.key;
                button.title = t`Opens the ${info.name} settings page`;
                return button;
            });
            if (toolButtons.length !== toolsList.children.length || toolButtons.some((button, index) => toolsList.children[index] !== button)) toolsList.replaceChildren(...toolButtons);
            tools.hidden = !toolButtons.length;
            count.textContent = formatInterfaceCount(state.scope === 'third-party' ? 'extensions_third_party' : 'extensions_built_in', filtered.length, { translate, getCurrentLocale });
            empty.textContent = infos.length && state.query && !selected
                ? 'No extensions match that search.'
                : state.scope === 'third-party' && !infos.length
                    ? 'No third-party extensions installed. Use Install extension to add one.'
                    : selected && !selected.units.length
                        ? `No settings are available for ${selected.name}.`
                        : 'No built-in extension settings are available.';

            // Every matching extension panel stays on one scrollable page at every width, pinned
            // groups first, as on phones. `order` sequences the stacked panels without moving
            // them out of their extension hosts.
            const shownUnits = new Set(filtered.flatMap(info => info.units));
            empty.hidden = shownUnits.size > 0;
            let panelOrder = 0;
            for (const info of filtered) {
                for (const unit of info.units) {
                    panelOrder += 1;
                    ensureUnitPin(unit, info);
                    if (!state.mountedUnits.has(unit)) unit.style.order = String(panelOrder);
                }
            }
            for (const unit of units) {
                unit.hidden = !state.mountedUnits.has(unit) && !shownUnits.has(unit);
            }
            root.dataset.extensionsScope = state.scope;
            for (const [value, button] of scopeButtons) {
                button.setAttribute('aria-pressed', String(value === state.scope));
            }

            if (focusedControl?.isConnected && document.activeElement !== focusedControl) focusedControl.focus({ preventScroll: true });
        };

        state.refresh = refresh;
        if (typeof window.matchMedia === 'function') {
            window.matchMedia('(max-width: 768px)').addEventListener?.('change', () => refresh());
        }
        state.setScope = (nextScope, { clearSearch = true } = {}) => {
            state.scope = nextScope === 'built-in' ? 'built-in' : 'third-party';
            if (clearSearch) {
                searchInput.value = '';
            }
            state.selectedKey = '';
            refresh();
        };
        state.focusUnit = label => {
            refresh();
            const directDefinition = findIncludedToolDefinitionByLabel(label);
            if (openIncludedToolDefinition(directDefinition)) {
                return true;
            }
            const included = findExtensionGroupForLabel(state.allGroups, label);
            if (openIncludedToolSettings(included)) {
                return true;
            }
            state.setScope('built-in');
            const target = findExtensionGroupForLabel(state.groups, label);
            if (!target) {
                searchInput.value = label;
                refresh();
                return false;
            }
            state.selectedKey = target.key;
            refresh();
            target.units.find(unit => unit.isConnected)?.scrollIntoView({ block: 'center' });
            return true;
        };
        for (const [value, button] of scopeButtons) {
            button.addEventListener('click', () => state.setScope(value));
        }
        searchInput.addEventListener('input', refresh);
        searchInput.addEventListener('change', refresh);
        mobileSelect.addEventListener('change', () => {
            state.selectedKey = mobileSelect.value;
            refresh();
        });
        mobilePin.addEventListener('click', event => {
            event.stopPropagation();
            if (!state.selectedKey) return;
            if (state.pinnedKeys.has(state.selectedKey)) state.pinnedKeys.delete(state.selectedKey); else state.pinnedKeys.add(state.selectedKey);
            writePinnedExtensionKeys(state.pinnedKeys);
            refresh();
        });
        root.addEventListener('sb:reveal-search-target', event => {
            const target = event.detail?.target || event.target;
            refresh();
            const owner = findExtensionGroupForTarget(state.allGroups, target);
            if (!owner) {
                return;
            }
            if (openIncludedToolSettings(owner)) {
                event.stopPropagation();
                return;
            }
            searchInput.value = '';
            state.scope = owner.scope;
            state.selectedKey = owner.key;
            refresh();
        });

        if (typeof MutationObserver !== 'undefined') {
            let queued = 0;
            const observer = new MutationObserver(() => {
                if (queued) return;
                queued = requestAnimationFrame(() => {
                    queued = 0;
                    refresh();
                });
            });
            observer.observe(firstHost, { childList: true, subtree: true });
            observer.observe(secondHost, { childList: true, subtree: true });
        }

        for (const eventName of [event_types?.APP_READY, event_types?.EXTENSION_SETTINGS_LOADED, event_types?.EXTENSION_DISABLED].filter(Boolean)) {
            eventSource?.on?.(eventName, refresh);
        }

        refresh();
        globalThis.NeconyanExtensions = {
            resetThirdParty: () => state.setScope('third-party'),
            focusUnit: label => state.focusUnit(label),
            mountUnit: (label, host, extensionId = label, unitSelector = '') => {
                if (!(host instanceof HTMLElement)) return false;
                let target = findIncludedToolGroup(state.allGroups, label, extensionId, unitSelector);
                if (!target?.units?.length) {
                    refresh();
                    target = findIncludedToolGroup(state.allGroups, label, extensionId, unitSelector);
                }
                if (!target?.units?.length) return false;
                state.mountedHost = host;
                state.mountedKey = target.key;
                for (const unit of target.units) {
                    if (!state.mountedUnits.has(unit)) {
                        state.mountedUnits.add(unit);
                        state.mountedOrigins.set(unit, { parent: unit.parentElement, next: unit.nextSibling });
                    }
                    host.appendChild(unit);
                    unit.hidden = false;
                }
                refresh();
                return target.units[0];
            },
            restoreMountedUnits: () => {
                state.mountedHost = null;
                state.mountedKey = '';
                for (const unit of [...state.mountedUnits].reverse()) {
                    const origin = state.mountedOrigins.get(unit);
                    if (!(origin?.parent instanceof HTMLElement)) continue;
                    origin.parent.insertBefore(unit, origin.next?.parentNode === origin.parent ? origin.next : null);
                }
                state.mountedUnits.clear();
                state.mountedOrigins.clear();
                refresh();
            },
        };
        return state;
    }

    // Device sync loads its module and asks the server for its state only when someone opens the
    // drawer, so the Account & data tab stays quick for everyone else.
    function createDeviceSyncDrawer(content) {
        if (document.getElementById('nn-device-sync-drawer')) return;
        const drawer = document.createElement('div');
        drawer.id = 'nn-device-sync-drawer';
        drawer.className = 'inline-drawer wide100p flexFlowColumn sb-settings-subdrawer';
        drawer.setAttribute('data-settings-tab', 'account-data');
        drawer.innerHTML = `
            <div class="inline-drawer-toggle inline-drawer-header userSettingsInnerExpandable" title="Encrypted files, WebDAV, a secret GitHub Gist or direct pairing between your own installations." data-i18n="[title]Encrypted files, WebDAV, a secret GitHub Gist or direct pairing between your own installations." data-sb-search-aliases="Sync devices">
                <b><i class="fa-solid fa-arrows-rotate" aria-hidden="true"></i> <span data-i18n="Device sync">Device sync</span></b>
                <div class="fa-solid fa-circle-chevron-down inline-drawer-icon down"></div>
            </div>
            <div class="inline-drawer-content sb-settings-subdrawer-body" style="display:none"></div>
        `;
        const root = document.getElementById('nn-device-sync') || document.createElement('section');
        root.id = 'nn-device-sync';
        root.removeAttribute('data-settings-tab');
        root.className = '';
        root.setAttribute('aria-label', t`Device sync`);
        if (!root.dataset.mounted) {
            root.textContent = 'Encrypted files, WebDAV, a secret GitHub Gist and direct pairing. Share between separate installations.';
        }
        const body = drawer.querySelector('.inline-drawer-content');
        body.append(root);
        let mountStarted = false;
        // A drawer left open last time is reopened without a click, so watch the body itself too.
        const openWatcher = new MutationObserver(() => {
            if (body.style.display !== 'none' && !body.hidden) mount();
        });
        const mount = () => {
            if (mountStarted) return;
            mountStarted = true;
            openWatcher.disconnect();
            // A remembered open drawer mounts before the language has arrived.
            void Promise.all([import('./neconyan-device-sync.js'), localeReady]).then(([{ mountDeviceSync }]) => mountDeviceSync(root));
        };
        openWatcher.observe(body, { attributes: true, attributeFilter: ['style', 'hidden'] });
        drawer.querySelector('.inline-drawer-toggle').addEventListener('click', mount, { once: true });
        drawer.addEventListener('sb:reveal-search-target', mount, { once: true });
        content.append(drawer);
    }

    function initializeSettings() {
        const content = document.getElementById('user-settings-block-content');
        if (!(content instanceof HTMLElement) || content.children.length === 0 || settingsControllerState.controller) {
            return;
        }

        injectStyles();
        promoteNestedDrawers();
        ensureSettingsHeaderIcons();
        ensureMovingUIPresetCards();
        promoteCacheAccount();
        createDeviceSyncDrawer(content);
        tagDrawersWithCategories();
        tagUntaggedDrawers();
        arrangeSettingsDrawers();
        settingsControllerState.controller = createSettingsController(content);
        globalThis.NeconyanSettingsTabs = Object.freeze({
            setCategory: categoryId => settingsControllerState.controller?.setCategory(categoryId),
            getCategory: () => settingsControllerState.controller?.getCategory() || null,
            resolveCategory: resolveSettingsCategoryId,
        });
        setupSearchIntegration(settingsControllerState.controller);
        watchForLateDrawers(settingsControllerState.controller);
    }

    function initializeExtensions() {
        const root = document.getElementById('rm_extensions_block');
        const firstHost = document.getElementById('extensions_settings');
        const secondHost = document.getElementById('extensions_settings2');
        if (!(root instanceof HTMLElement) || !(firstHost instanceof HTMLElement) || !(secondHost instanceof HTMLElement)
            || extensionsControllerState.controller) {
            return;
        }

        injectStyles();
        extensionsControllerState.controller = createExtensionsController(root, firstHost, secondHost);
    }

    function initialize() {
        try {
            initializeSettings();
            initializeExtensions();
        } catch (error) {
            console.error('[Neconyan Settings Tabs] Initialization failed:', error);
        }
    }

    const pollInterval = setInterval(() => {
        initialize();
        if (settingsControllerState.controller && extensionsControllerState.controller) {
            clearInterval(pollInterval);
        }
    }, 100);
})();
