import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { foldSearchText } from '../public/scripts/util/fuzzy-search.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSource = (...parts) => readFileSync(path.join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');

describe('Neconyan settings theme drawers', () => {
    const indexSource = readSource('public', 'index.html');
    const settingsTabsSource = readSource('public', 'scripts', 'neconyan-settings-tabs.js');
    const shellTabsSource = readSource('public', 'scripts', 'neconyan-tabs.js');
    const shellTabsCssSource = readSource('public', 'css', 'neconyan-tabs.css');
    const getTabLayout = tabId => {
        const list = settingsTabsSource.match(new RegExp(`'${tabId}': Object\\.freeze\\(\\[([^\\]]*)\\]\\)`))?.[1];
        expect(list).toBeTruthy();
        return [...list.matchAll(/'([^']+)'/g)].map(match => match[1]);
    };

    test('separates full UI themes from palette and accent presets', () => {
        expect(settingsTabsSource).not.toContain('UI Theme & Presets');
        expect(settingsTabsSource).toContain('mainHeaderSpan.textContent = \'Theme\';');
        expect(settingsTabsSource).toContain('mainHeaderSpan.setAttribute(\'data-i18n\', \'Theme\');');
        expect(settingsTabsSource).toContain('setAttribute(\'data-sb-search-aliases\', \'UI Theme\')');
        expect(settingsTabsSource).toContain('parentAppearance.querySelector(\'#UI-presets-block > .sb-theme-presets\')');
        expect(settingsTabsSource).toContain('presetsDrawer.id = \'sb-theme-presets-drawer\';');
        expect(settingsTabsSource).toContain('<span data-i18n="Accent Profiles">Accent Profiles</span>');
        expect(settingsTabsSource).not.toContain('<span data-i18n="Presets">Presets</span>');
        expect(settingsTabsSource).toContain('presetsDrawer.querySelector(\'.inline-drawer-content\').appendChild(themePresets);');
        expect(getTabLayout('appearance')).toContain('sb-theme-presets-drawer');
    });

    test('keeps full theme controls in their original injection target', () => {
        const themeBlockMatch = indexSource.match(/<div id="UI-presets-block"[^>]*>([\s\S]*?)<div class="sb-theme-presets">/);
        expect(themeBlockMatch).not.toBeNull();
        const themeBlock = themeBlockMatch[1];

        expect(themeBlock).toContain('id="themes"');
        expect(themeBlock).toContain('id="ui_preset_import_file"');
        expect(themeBlock).toContain('id="ui_preset_export_button"');
        expect(themeBlock).toContain('id="ui-preset-save-button"');
    });

    test('removes the empty shell card and duplicate inner UI Theme heading', () => {
        expect(shellTabsSource).toContain('dataset.themePickerInitialized === \'true\'');
        expect(shellTabsSource).toContain('if (!card.hasChildNodes()) {\n        card.remove();\n    }');
        expect(shellTabsSource).toContain('themeBlock.dataset.themePickerInitialized = \'true\';');
        const themeBlock = indexSource.match(/<div id="UI-presets-block"[^>]*>([\s\S]*?)<div class="sb-theme-presets">/)[1];
        expect(themeBlock).toContain('class="sb-ui-theme-actions"');
        expect(themeBlock).not.toContain('<h4');
        expect(themeBlock).not.toContain('data-i18n="UI Theme"');
        const themeCss = readSource('public', 'css', 'neconyan-theme.css');
        expect(themeCss.match(/#UI-presets-block \{([^}]+)\}/)[1].trim()).toBe('gap: 12px;');
    });

    test('groups shell theme controls into persisted appearance drawers', () => {
        const drawerIds = [
            'sb-shell-style-drawer',
            'sb-panel-look-drawer',
            'sb-interface-drawer',
            'sb-topbar-label-drawer',
            'sb-quick-access-shortcuts-drawer',
        ];

        expect(shellTabsSource).toContain('function createThemeSettingsDrawer({ id, title, content, className = \'\', settingsTab = \'appearance\', searchAliases = \'\' })');
        expect(shellTabsSource).toContain('\'data-settings-tab\': settingsTab');
        expect(shellTabsSource).toContain('body.style.display = \'none\';');
        expect(shellTabsSource).toContain('themeBlock.append(card);');
        expect(shellTabsSource).not.toContain('themeBlock.prepend(card);');
        for (const drawerId of drawerIds) {
            expect(shellTabsSource).toContain(`'${drawerId}'`);
        }
        expect(shellTabsSource).toContain('content: [frontendIconSettingsGroup, createSleeperCoatSettingsGroup()],');
        expect(shellTabsSource).toContain('title: \'Cats & icons\',');
        expect(shellTabsSource).toContain('placeBottomBarSizeSlider(bottomBarSliderGroup, desktopButtonSliderGroup, mobileButtonSliderGroup);');
        expect(shellTabsSource).toContain('id: \'sb-paper-texture-drawer\',');
        expect(shellTabsSource).toContain('content: createPanelLookControls(),');
        expect(shellTabsSource).not.toContain('sb-frontend-icon-drawer');
        expect(shellTabsSource).not.toContain('sb-background-visibility-drawer');
        expect(shellTabsSource).not.toContain('sb-bottom-bar-size-drawer');
        expect(shellTabsCssSource).toContain('.sb-theme-settings-drawer > .inline-drawer-header');
        expect(shellTabsCssSource).toContain('.sb-theme-settings-drawer > .sb-theme-settings-drawer-body');
        expect(shellTabsCssSource).toContain('.sb-interface-settings-group + .sb-interface-settings-group');
    });

    test('lifts shell theme drawers out of UI Theme as top-level appearance drawers', () => {
        const neconyanCssSource = readSource('public', 'css', 'neconyan.css');
        expect(shellTabsSource).toContain('placeThemeSettingsDrawers(themeBlock, card, themeSettingsDrawers);');
        expect(shellTabsSource).toContain('const anchor = document.getElementById(\'sb-theme-presets-drawer\') || themeDrawer;');
        expect(shellTabsSource).toContain('anchor.after(...drawers);');
        expect(shellTabsSource).toContain('drawer.classList.remove(\'sb-theme-settings-drawer\');');
        expect(shellTabsSource).toContain('header?.classList.add(\'userSettingsInnerExpandable\');');
        expect(shellTabsSource).not.toContain('card.append(shellStyleSettingsGroup');
        expect(neconyanCssSource).toContain('.sb-theme-lifted-drawer > .sb-settings-subdrawer-body[style*=\'display: block\']');
    });

    test('normalizeSettingsSearchText folds Turkish İ/ı and English terms via foldSearchText', () => {
        const fnSource = settingsTabsSource.match(/^ {4}function normalizeSettingsSearchText\([\s\S]*?^ {4}\}/m)?.[0];
        expect(fnSource).toBeTruthy();
        const context = vm.createContext({ foldSearchText });
        vm.runInContext(`${fnSource}\nglobalThis.normalizeSettingsSearchText = normalizeSettingsSearchText;`, context);

        expect(context.normalizeSettingsSearchText('İçe   aktar')).toBe('ice aktar');
        expect(context.normalizeSettingsSearchText('içe aktar')).toBe('ice aktar');
        expect(context.normalizeSettingsSearchText('API')).toBe('api');
        expect(context.normalizeSettingsSearchText('Işık')).toBe('isik');
        expect(context.normalizeSettingsSearchText('ışık')).toBe('isik');
        expect(context.normalizeSettingsSearchText('Quick Image Gen')).toBe(context.normalizeSettingsSearchText('quıck ımage gen'));
    });

    test('gives settings drawers icons and files every drawer under one of the six tabs', () => {
        expect(settingsTabsSource).toContain('function ensureSettingsHeaderIcons()');
        for (const icon of ['fa-ruler-combined', 'fa-fill-drip', 'fa-toggle-on', 'fa-keyboard', 'fa-code', 'fa-font', 'fa-address-card', 'fa-screwdriver-wrench']) {
            expect(settingsTabsSource).toContain(icon);
        }
        expect(getTabLayout('appearance')).toEqual([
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
        ]);
        expect(getTabLayout('layout')).toEqual([
            'sb-simple-mode-drawer',
            'sb-page-tours-drawer',
            'DesktopSection',
            'MobileSection',
            'sb-quick-access-shortcuts-drawer',
            'sb-topbar-label-drawer',
            'MovingUISection',
        ]);
        expect(getTabLayout('chat')).toEqual(['ChatCharactersSection', 'CharacterHandlingSection', 'sb-character-prompts-drawer', 'AutoSwipeContinueSection']);
        expect(getTabLayout('privacy-alerts')).toEqual(['sb-notifications-drawer', 'sb-privacy-drawer']);
        expect(getTabLayout('account-data')).toEqual([
            'sb-account-settings-drawer',
            'nn-device-sync-drawer',
            'SillyTavernImportSection',
            'sb-cache-settings-drawer',
            'nn-litterbox-drawer',
            'nn-retired-content-drawer',
            'sb-aggressive-dom-unload-drawer',
        ]);
        expect(getTabLayout('advanced')).toEqual([
            'AutoCompleteToggle',
            'ChatFineTuningSection',
            'sb-prompt-context-drawer',
            'sb-developer-drawer',
            'sb-reply-sliders-drawer',
            'sb-reply-display-drawer',
            'sb-ios-webkit-streaming-drawer',
            'sb-android-streaming-drawer',
        ]);
        expect(settingsTabsSource).toContain('const DEFAULT_SETTINGS_TAB = \'advanced\';');
        // Every static drawer the layout names exists in the page or is built by a script.
        const scriptsSource = settingsTabsSource + shellTabsSource;
        for (const id of ['appearance', 'layout', 'chat', 'privacy-alerts', 'account-data', 'advanced'].flatMap(getTabLayout)) {
            const inPage = indexSource.includes(`id="${id}"`) || indexSource.includes(`name="${id}"`);
            expect(inPage || scriptsSource.includes(`'${id}'`)).toBe(true);
        }
        // The Background tab carries Animated background previews now, not Characters → Importing.
        const backgroundsPanel = indexSource.slice(indexSource.indexOf('<div id="Backgrounds"'));
        expect(backgroundsPanel.slice(0, backgroundsPanel.indexOf('id="bg_tabs"'))).toContain('id="background_thumbnails_animation"');
        expect(indexSource.match(/id="background_thumbnails_animation"/g)).toHaveLength(1);
        expect(settingsTabsSource).not.toContain('function ensureStscriptDrawer()');
        expect(settingsTabsSource).not.toContain('sb-auto-swipe-drawer');
    });

    test('shows MovingUI presets as cards that drive the preset select', () => {
        expect(settingsTabsSource).toContain('function ensureMovingUIPresetCards()');
        expect(settingsTabsSource).toContain('select.dispatchEvent(new Event(\'change\', { bubbles: true }));');
        expect(settingsTabsSource).toContain('card.setAttribute(\'aria-pressed\', String(card.dataset.preset === select.value));');
    });

    test('keeps the new top-bar Quick Actions wording and removes replacement-page controls', () => {
        expect(shellTabsSource).toContain('Show Custom Quick Actions at the top bar');
        expect(shellTabsSource).not.toContain('Use a chosen page instead of Quick Actions');
        expect(shellTabsSource).toContain('id: \'sb-topbar-quick-actions\'');
        expect(shellTabsSource).toContain('refreshDesktopTopbarQuickActions');
    });

    test('places Memory saving under Account & data and unloading beside Messages to load', () => {
        expect(settingsTabsSource).toContain('domUnloadDrawer.id = \'sb-aggressive-dom-unload-drawer\';');
        expect(settingsTabsSource).toContain('domUnloadDrawer.className = \'inline-drawer wide100p flexFlowColumn sb-settings-subdrawer nn-settings-cards\';');
        expect(settingsTabsSource).toContain('<span data-i18n="Memory saving">Memory saving</span>');
        expect(settingsTabsSource).toContain('data-sb-search-aliases="Memory and performance"');
        expect(getTabLayout('account-data')).toContain('sb-aggressive-dom-unload-drawer');
        // Miso locks Messages to load while unloading is on, so the switch sits right below it.
        const truncation = indexSource.indexOf('id="chat_truncation"');
        const unload = indexSource.indexOf('id="aggressive_dom_unload"');
        const nextRow = indexSource.indexOf('for="show_group_chat_queue"');
        expect(truncation).toBeGreaterThan(-1);
        expect(unload).toBeGreaterThan(truncation);
        expect(indexSource.indexOf('id="aggressive_dom_window_size"')).toBeGreaterThan(unload);
        expect(nextRow).toBeGreaterThan(indexSource.indexOf('id="aggressive_dom_window_size_counter"'));

        expect(indexSource).toContain('id="low_memory_mode"');
        expect(indexSource).toContain('aria-describedby="low_memory_mode_status"');
        expect(indexSource).toContain('id="low_memory_mode_status"');
        expect(indexSource).toContain('id="low_memory_use_recommendations"');
        expect(indexSource).toContain('id="aggressive_dom_unload"');
        expect(indexSource).toContain('id="aggressive_dom_window_size"');
        expect(indexSource).toContain('id="aggressive_dom_window_size_counter"');
    });

    test('places Miso\'s Help me choose beside the settings search, not in the tab row', () => {
        const guideSource = readSource('public', 'scripts', 'miso-settings-guide.js');
        const recommendationsSource = readSource('public', 'scripts', 'miso-settings-recommendations.js');

        expect(settingsTabsSource).toContain('askMiso.id = MISO_GUIDE_TRIGGER_ID;');
        expect(settingsTabsSource).toContain('searchBar.append(askMiso);');
        expect(settingsTabsSource).toContain('detail.append(searchBar, misoGuideRoot, heading, resultCount, noResults, content);');
        expect(settingsTabsSource).toContain('misoGuideRoot.className = \'nn-miso-guide\';');
        expect(settingsTabsSource).toContain('misoGuideRoot.setAttribute(\'aria-label\', \'Miso\\\'s settings guide\');');
        expect(settingsTabsSource).toContain('markSearchIndexIgnored(document.createElement(\'section\'));');
        expect(settingsTabsSource).not.toContain('nav.append(askMiso');
        expect(settingsTabsSource).toContain('import(\'./miso-settings-guide.js\')');
        expect(settingsTabsSource).toContain('loadAnswers: () => accountStorage.getItem(MISO_GUIDE_STORAGE_KEY)');
        expect(settingsTabsSource).toContain('NeconyanMisoSettingsGuide.v1');
        expect(settingsTabsSource).toContain('aria-expanded');
        expect(settingsTabsSource).toContain('aria-controls');

        expect(guideSource).toContain('getAssistantIconSrc(\'miso\')');
        expect(guideSource).toContain('Miso asks, you decide');
        expect(guideSource).toContain('Four short questions. Miso suggests settings for how you read and chat, and nothing changes until you press the button.');
        expect(guideSource).toContain('event.key === \'Escape\'');
        expect(guideSource).toContain('neconyan:assistant-gender-changed');
        expect(guideSource).toContain('window.addEventListener(\'neconyan:simple-mode-changed\'');
        expect(guideSource).not.toContain('document.addEventListener(\'neconyan:simple-mode-changed\'');
        expect(guideSource).toContain('settingsContent?.addEventListener(\'input\'');
        expect(guideSource).toContain('settingsContent?.addEventListener(\'change\'');
        expect(guideSource).toContain('if (!built || root.hidden || view !== \'results\' || busy) return;');
        expect(guideSource).toContain('const SHELL_APPEARANCE_CONTROL_IDS = new Set([');
        expect(guideSource).toContain('\'sb-desktop-compact-mode-input\'');
        expect(guideSource).toContain('\'sb-mobile-compact-mode-input\'');
        expect(guideSource).toContain('\'sb-kittyless-enabled-input\'');
        expect(guideSource).toContain('settingsBlock?.addEventListener(\'change\', handleAppearanceControlChange)');
        expect(guideSource).toContain('settingsBlock?.removeEventListener(\'change\', handleAppearanceControlChange)');
        expect(settingsTabsSource).toContain('if (readMisoRawValue(settingId) !== next || control.checked !== next)');
        expect(settingsTabsSource).toContain('Unload older messages keeps the chat at');
        expect(settingsTabsSource).toContain('just below Messages to load in Settings → Chat → Chat & messages');
        expect(settingsTabsSource).not.toContain('Settings → System & Device');
        expect(settingsTabsSource).toContain('revealSetting: revealMisoSetting,');
        expect(guideSource).toContain('deps.revealSetting(pick.settingId)');
        expect(recommendationsSource).toContain('NeconyanMisoSettingsGuide.v1');

        const chatWritingCss = readSource('public', 'css', 'neconyan-chat-writing.css');
        expect(chatWritingCss).toMatch(/#nn-settings-ask-miso,\s*#nn-settings-miso-guide \.nn-miso-guide-close \{\s*min-height: 44px;/);
    });

    test('finds Theme colours by the colour picker it holds, never by its translated title', () => {
        expect(settingsTabsSource).not.toMatch(/textContent\.includes\('Theme Colou?rs'\)/);
        expect(settingsTabsSource).toContain('parentAppearance.querySelector(\'#color-picker-block\')?.closest(\'.inline-drawer\')');
        const appearance = indexSource.slice(indexSource.indexOf('id="AppearanceSection"'), indexSource.indexOf('id="AppearanceLayoutSection"'));
        const colourDrawer = appearance.slice(appearance.lastIndexOf('<div class="inline-drawer ', appearance.indexOf('id="color-picker-block"')));
        expect(colourDrawer).toContain('<span data-i18n="Theme colours">Theme colours</span>');
        expect(colourDrawer.indexOf('Theme colours')).toBeLessThan(colourDrawer.indexOf('id="color-picker-block"'));
    });

    test('has one labelled tab row and no hidden category dropdown', () => {
        expect(settingsTabsSource).not.toContain('sb-settings-category-select');
        expect(readSource('public', 'css', 'neconyan.css')).not.toContain('sb-settings-category-select');
        expect(readSource('AGENTS.md')).not.toContain('sb-settings-category-select');
        expect(settingsTabsSource).toContain('navColumn.append(nav);');
    });

    describe('remembered tab', () => {
        const helperSource = settingsTabsSource.match(/^ {4}const SETTINGS_CATEGORIES = [\s\S]*?(?=^ {4}function getSettingsTopDrawers)/m)?.[0];

        const loadHelpers = ({ saved = null, simpleMode = false, storageThrows = false } = {}) => {
            expect(helperSource).toBeTruthy();
            const store = new Map(saved === null ? [] : [['sb-settings-category', saved]]);
            const localStorage = {
                getItem: key => {
                    if (storageThrows) throw new Error('denied');
                    return store.has(key) ? store.get(key) : null;
                },
                setItem: (key, value) => {
                    if (storageThrows) throw new Error('denied');
                    store.set(key, String(value));
                },
            };
            const context = vm.createContext({ localStorage, isSimpleModeEnabled: () => simpleMode });
            vm.runInContext(`${helperSource}\nglobalThis.helpers = { SETTINGS_CATEGORIES, resolveSettingsCategoryId, getSettingsCategory, isSettingsCategoryAvailable, readSavedSettingsCategory, saveSettingsCategory };`, context);
            return { helpers: context.helpers, store };
        };

        test('lists the six tabs in order', () => {
            const { helpers } = loadHelpers();
            expect(helpers.SETTINGS_CATEGORIES.map(category => [category.id, category.label, category.icon])).toEqual([
                ['appearance', 'Appearance', 'fa-palette'],
                ['layout', 'Layout', 'fa-table-columns'],
                ['chat', 'Chat', 'fa-comments'],
                ['privacy-alerts', 'Privacy & alerts', 'fa-bell'],
                ['account-data', 'Account & data', 'fa-user-shield'],
                ['advanced', 'Advanced', 'fa-flask'],
            ]);
        });

        test('saves the open tab and reads it back', () => {
            const { helpers, store } = loadHelpers();
            expect(helpers.readSavedSettingsCategory()).toBeNull();
            helpers.saveSettingsCategory('privacy-alerts');
            expect(store.get('sb-settings-category')).toBe('privacy-alerts');
            expect(helpers.readSavedSettingsCategory()).toBe('privacy-alerts');
        });

        test.each([
            ['chat-writing', 'chat'],
            ['system-device', 'account-data'],
            ['cache-account', 'account-data'],
            ['device-sync', 'account-data'],
        ])('sends the old %s tab to %s', (legacyId, newId) => {
            const { helpers, store } = loadHelpers({ saved: legacyId });
            expect(helpers.resolveSettingsCategoryId(legacyId)).toBe(newId);
            expect(helpers.getSettingsCategory(legacyId).id).toBe(newId);
            expect(helpers.readSavedSettingsCategory()).toBe(newId);
            expect(store.get('sb-settings-category')).toBe(newId);
        });

        test('ignores unknown saved values and refused storage', () => {
            expect(loadHelpers({ saved: 'not-a-tab' }).helpers.readSavedSettingsCategory()).toBeNull();
            expect(loadHelpers().helpers.getSettingsCategory('not-a-tab').id).toBe('appearance');
            const { helpers } = loadHelpers({ storageThrows: true });
            expect(helpers.readSavedSettingsCategory()).toBeNull();
            expect(() => helpers.saveSettingsCategory('chat')).not.toThrow();
        });

        test('Simple Mode makes Advanced unavailable and the controller falls back to Appearance', () => {
            expect(loadHelpers({ simpleMode: false }).helpers.isSettingsCategoryAvailable('advanced')).toBe(true);
            const { helpers } = loadHelpers({ simpleMode: true });
            expect(helpers.isSettingsCategoryAvailable('advanced')).toBe(false);
            expect(helpers.isSettingsCategoryAvailable('chat')).toBe(true);
            expect(settingsTabsSource).toContain('return isSettingsCategoryAvailable(resolved) ? resolved : SETTINGS_CATEGORIES[0].id;');
            expect(settingsTabsSource).toContain('let activeCategory = pickAvailableCategory(readSavedSettingsCategory() || refs.content.dataset.activeTab);');
            expect(settingsTabsSource).toMatch(/globalThis\.addEventListener\?\.\(SIMPLE_MODE_EVENT, \(\) => \{\s*if \(!isSettingsCategoryAvailable\(activeCategory\)\) \{\s*setCategory\(SETTINGS_CATEGORIES\[0\]\.id\);/);
        });
    });
});
