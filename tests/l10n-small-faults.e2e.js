/* global document, window, localStorage, Range, getComputedStyle */
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { isolateSettingsSaves } from './chat-scroll-regression-helpers.js';
import { applyIOSOnlyCss } from './ios-safari-emulation.js';
import { PLUGIN_ID, PROTOCOL_VERSION } from '../public/scripts/extensions/third-party/Neconyan-BotSearcher/shared/schema.js';
import { normalizeSession, normalizeSettings } from '../public/scripts/extensions/third-party/Neconyan-Hopper/src/core.js';

const BOTSEARCHER_BASE = `/api/plugins/${PLUGIN_ID}`;

async function loadLocale(language) {
    if (language === 'en') return {};
    const base = JSON.parse(await readFile(new URL(`../public/locales/${language}.json`, import.meta.url), 'utf8'));
    const supplement = JSON.parse(await readFile(new URL(`../public/locales/neconyan/${language}.json`, import.meta.url), 'utf8'));
    return { ...base, ...supplement };
}

const OPT_IN_EXTENSIONS = [
    'third-party/Neconyan-Regex-Agent-Themes',
    'third-party/Neconyan-PromptTags',
    'third-party/Neconyan-Hopper',
    'third-party/Neconyan-Terminal-UI',
    'third-party/sillytavern-character-colors',
    'third-party/Neconyan-Deep-Swipe',
    'third-party/Neconyan-BotSearcher',
];

async function installHopperStoreMock(page) {
    let hopperStore = {
        account: 'default-user',
        format: 1,
        revision: 1,
        settings: normalizeSettings({
            activeSessionId: 'one',
            sessions: { one: normalizeSession({ id: 'one', name: 'Timeline', invited: [], ambient: false }, 'one') },
        }),
        feeds: { one: { version: 1, posts: [], interactions: [] } },
    };
    await page.route('**/api/plugins/hopper/store*', (route) => {
        if (route.request().method() === 'POST') {
            const body = route.request().postDataJSON();
            hopperStore = {
                ...body,
                account: 'default-user',
                format: 1,
                revision: hopperStore.revision + 1,
            };
        }
        return route.fulfill({ json: hopperStore });
    });
}

async function openConfiguredPage(page, { language = 'en', phone = false, settingsPatch } = {}) {
    await isolateSettingsSaves(page, (settings) => {
        settings.firstRun = false;
        settings.extension_settings ||= {};
        settings.extension_settings.bundledOptInProcessedExtensions = [
            ...new Set([...(settings.extension_settings.bundledOptInProcessedExtensions || []), ...OPT_IN_EXTENSIONS]),
        ];
        const disabled = new Set(settings.extension_settings.disabledExtensions || []);
        for (const ext of OPT_IN_EXTENSIONS) disabled.delete(ext);
        disabled.delete('tts');
        disabled.delete('quick-reply');
        disabled.delete('regex');
        settings.extension_settings.disabledExtensions = [...disabled];
        settings.accountStorage = {
            ...settings.accountStorage,
            'NeconyanTutorialStatus.v1': 'skipped',
            'NeconyanSimpleMode.v1': 'off',
            WelcomePage_PanelMode: 'full',
        };
        if (settingsPatch) settingsPatch(settings);
    });
    if (language !== 'en') {
        await page.addInitScript((lang) => {
            localStorage.setItem('language', lang);
        }, language);
    }
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready') && !document.querySelector('#preloader'), null, { timeout: 60000 });
    if (phone) await applyIOSOnlyCss(page);
    await page.evaluate(() => {
        document.getElementById('neconyan-tour-coachmark')?.querySelector('[data-tour-coach-skip]')?.click();
        window.toastr?.clear?.();
    });
}

function measureContentBoxes(elements) {
    return elements
        .filter((element) => {
            const rect = element.getBoundingClientRect();
            return rect.width > 0 || rect.height > 0;
        })
        .map((element) => {
            const rect = element.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(element);
            const content = range instanceof Range ? range.getBoundingClientRect() : rect;
            return {
                text: element.textContent?.trim() ?? '',
                scrollWidth: element.scrollWidth,
                clientWidth: element.clientWidth,
                boxLeft: rect.left,
                boxRight: rect.right,
                contentLeft: content.left,
                contentRight: content.right,
            };
        });
}

test.describe('translator, popups, regex draft button, and placeholders', () => {
    test.use({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });
    test.setTimeout(120000);

    for (const language of ['de-de', 'ja-jp']) {
        test(`UI localises composer hint, secrets hint, popups, regex button, and keeps reasoning placeholders in ${language}`, async ({ page }) => {
            const dict = await loadLocale(language);
            await openConfiguredPage(page, {
                language,
                settingsPatch: (settings) => {
                    settings.extension_settings.regex = [
                        {
                            id: 'seed-1',
                            scriptName: 'Seed Rule',
                            findRegex: 'foo',
                            replaceString: '',
                            trimStrings: [],
                            placement: [2],
                            disabled: false,
                            markdownOnly: false,
                            promptOnly: false,
                            runOnEdit: false,
                            substituteRegex: 0,
                            minDepth: null,
                            maxDepth: null,
                        },
                    ];
                    settings.extension_settings['Neconyan-Terminal-UI'] = {
                        version: 4,
                        enabled: true,
                        palette: 'inherit',
                        crt: false,
                        minimal: false,
                        topbarVisible: null,
                        avatarVisible: true,
                        avatarTint: false,
                        chatTopbarVisible: null,
                        bottomBarVisible: null,
                        kittyless: null,
                    };
                },
            });

            // Point 1: connected_text & key_saved_text attributes + live placeholder when connected
            const secretsSaved = page.locator('#viewSecrets');
            await expect(secretsSaved).toHaveAttribute('key_saved_text', dict['Key saved']);
            await expect(page.locator('#send_textarea')).toHaveAttribute('connected_text', dict['Type a message, or /? for help']);
            await page.evaluate(async () => {
                const { setOnlineStatus } = await import('/script.js');
                setOnlineStatus('fixture-model');
            });
            await expect(page.locator('#send_textarea')).toHaveAttribute('placeholder', dict['Type a message, or /? for help']);

            // Point 4: Popup default & custom button captions
            const popupStates = await page.evaluate(async () => {
                const { Popup, POPUP_TYPE } = await import('/scripts/popup.js');
                const capture = async (type, options) => {
                    const popup = new Popup('Test', type, '', options);
                    const okText = popup.okButton.textContent;
                    const cancelText = popup.cancelButton.textContent;
                    const okKey = popup.okButton.dataset.i18n ?? null;
                    const cancelKey = popup.cancelButton.dataset.i18n ?? null;
                    await popup.completeCancelled();
                    return { okText, cancelText, okKey, cancelKey };
                };
                return {
                    input: await capture(POPUP_TYPE.INPUT),
                    confirm: await capture(POPUP_TYPE.CONFIRM),
                    crop: await capture(POPUP_TYPE.CROP, { cropImage: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' }),
                    custom: await capture(POPUP_TYPE.CONFIRM, { okButton: 'Save', cancelButton: 'Cancel' }),
                };
            });
            expect(popupStates.input).toEqual({ okText: dict['popup-button-save'], cancelText: dict['popup-button-cancel'], okKey: null, cancelKey: null });
            expect(popupStates.confirm).toEqual({ okText: dict['popup-button-yes'], cancelText: dict['popup-button-no'], okKey: null, cancelKey: null });
            expect(popupStates.crop).toEqual({ okText: dict['popup-button-crop'], cancelText: dict['popup-button-cancel'], okKey: null, cancelKey: null });
            expect(popupStates.custom.okKey).toBe('Save');
            expect(popupStates.custom.cancelKey).toBe('Cancel');

            // Point 5: Regex Improve rule / Draft rule toggle on a seeded rule
            await page.evaluate(() => window.NeconyanShell.openIncludedTool('regex'));
            await page.evaluate(() => {
                const toggle = document.querySelector('.regex_settings .inline-drawer-toggle');
                const content = document.querySelector('.regex_settings .inline-drawer-content');
                if (toggle && content && getComputedStyle(content).display === 'none') toggle.click();
            });
            const seededEditButton = page.locator('#saved_regex_scripts .regex-script-label[id="seed-1"] .edit_existing_regex');
            await expect(seededEditButton).toBeVisible();
            await seededEditButton.click();
            const regexFind = page.locator('.regex_editor .find_regex');
            const regexAiLabel = page.locator('.regex_editor .regex_ai_run_label');
            await expect(regexAiLabel).toBeVisible();
            await expect(regexAiLabel).toHaveText(dict['Improve rule']);
            await expect(regexAiLabel).toHaveAttribute('data-i18n', 'Improve rule');
            await regexFind.fill('');
            await expect(regexAiLabel).toHaveText(dict['Draft rule']);
            await expect(regexAiLabel).toHaveAttribute('data-i18n', 'Draft rule');
            await page.keyboard.press('Escape');

            // Point 13: Custom reasoning enabled/disabled placeholders stay literal English
            await page.evaluate(() => window.NeconyanShell.openTab('left', 'api'));
            await page.locator('#main_api').selectOption('openai');
            await page.locator('#chat_completion_source').selectOption('custom');
            await page.locator('.neconyan-connection-tools summary').click();
            await expect(page.locator('#customize_additional_parameters')).toBeVisible();
            await page.locator('#customize_additional_parameters').click();
            await expect(page.locator('#custom_reasoning_param_format')).toBeVisible();
            await page.locator('#custom_reasoning_param_format').selectOption('string');
            await expect(page.locator('#custom_reasoning_enabled_value')).toHaveAttribute('placeholder', 'enabled');
            await expect(page.locator('#custom_reasoning_disabled_value')).toHaveAttribute('placeholder', 'disabled');
            await page.keyboard.press('Escape');
        });
    }

    test('English UI keeps Popup default captions unchanged', async ({ page }) => {
        await openConfiguredPage(page, { language: 'en' });
        const popupStates = await page.evaluate(async () => {
            const { Popup, POPUP_TYPE } = await import('/scripts/popup.js');
            const capture = async (type, options) => {
                const popup = new Popup('Test', type, '', options);
                const okText = popup.okButton.textContent;
                const cancelText = popup.cancelButton.textContent;
                await popup.completeCancelled();
                return { okText, cancelText };
            };
            return {
                input: await capture(POPUP_TYPE.INPUT),
                confirm: await capture(POPUP_TYPE.CONFIRM),
                crop: await capture(POPUP_TYPE.CROP, { cropImage: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' }),
            };
        });
        expect(popupStates.input).toEqual({ okText: 'Save', cancelText: 'Cancel' });
        expect(popupStates.confirm).toEqual({ okText: 'Yes', cancelText: 'No' });
        expect(popupStates.crop).toEqual({ okText: 'Crop', cancelText: 'Cancel' });
    });
});

function resolveExpectations(dict, language) {
    if (language === 'en') {
        return {
            expectedIcon: 'Icon',
            expectedUnreachable: 'None of the card sites could be reached.',
            generationLabel: 'Generation',
        };
    }
    return {
        expectedIcon: dict.Icon,
        expectedUnreachable: dict['None of the card sites could be reached.'],
        generationLabel: dict.Generation,
    };
}

test.describe('extension captions, TTS, Meower, and BotSearcher', () => {
    test.use({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });
    test.setTimeout(120000);

    for (const language of ['de-de', 'ja-jp', 'en']) {
        test(`Quick Reply Icon, Meower no-null, and BotSearcher all-sources error in ${language}`, async ({ page }) => {
            const dict = await loadLocale(language);
            const { expectedIcon, expectedUnreachable, generationLabel } = resolveExpectations(dict, language);

            await page.route(`**${BOTSEARCHER_BASE}/healthz`, route => route.fulfill({
                json: {
                    protocol: PROTOCOL_VERSION,
                    sources: [
                        { id: 'chub', label: 'Chub', tier: 1, state: 'up', clientHosts: ['chub.ai'], capabilities: { search: true, query: true, urlImport: true, sorts: ['latest'], filters: [], paging: 'cursor' } },
                        { id: 'jannyai', label: 'JannyAI', tier: 1, state: 'up', clientHosts: ['jannyai.com'], capabilities: { search: true, query: true, urlImport: true, sorts: ['latest'], filters: [], paging: 'cursor' } },
                    ],
                },
            }));
            let searchPayload = {
                status: 200,
                json: {
                    items: [],
                    nextCursor: null,
                    partial: [
                        { source: 'chub', error: 'timeout' },
                        { source: 'jannyai', error: 'source_down' },
                    ],
                },
            };
            await page.route(`**${BOTSEARCHER_BASE}/search`, route => route.fulfill(searchPayload));
            await installHopperStoreMock(page);

            await openConfiguredPage(page, { language });

            // Point 7: Quick Reply Icon label
            await page.evaluate(async () => {
                const { QuickReply } = await import('/scripts/extensions/quick-reply/src/QuickReply.js');
                const qr = QuickReply.from({ id: 1, label: 'Test QR', message: 'Hi' });
                window.__qrEditInstance = qr;
                window.__qrEditPromise = qr.showEditor();
            });
            await expect(page.locator('#qr--modalEditor')).toBeVisible();
            await expect(page.locator('#qr--modalEditor .qr--fit .qr--labelText')).toHaveText(expectedIcon);
            await page.evaluate(async () => {
                await window.__qrEditInstance.editorPopup?.completeCancelled();
                await window.__qrEditPromise;
            });

            // Point 8: Meower Settings -> Generation prints no "null" on toggle and re-render
            await page.evaluate(async () => {
                await window.NeconyanShell.activateMode('roleplay');
                const { openFeed } = await import('/scripts/extensions/third-party/Neconyan-Hopper/src/ui.js');
                await openFeed();
            });
            await page.locator('.sbtw-nav-item[data-focus-key="nav:settings"]').click();
            await page.locator('.sbtw-settings-group summary', { hasText: generationLabel }).click();
            const genBody = page.locator('.sbtw-settings-group[open] .sbtw-settings-group-body');
            await expect(genBody).toBeVisible();
            await expect(genBody).not.toContainText('null');
            await genBody.locator('input[type="checkbox"]').first().click();
            await expect(genBody).not.toContainText('null');
            await page.evaluate(async () => {
                const { closeFeed } = await import('/scripts/extensions/third-party/Neconyan-Hopper/src/ui.js');
                await closeFeed();
            });

            // Point 10: BotSearcher All sources error paths (HTTP 200 all-members-failed & HTTP 503 source_down)
            await page.evaluate(async () => {
                const { openBrowser } = await import('/scripts/extensions/third-party/Neconyan-BotSearcher/client/browser.js');
                void openBrowser({ query: 'cat' });
            });
            await expect(page.locator('#sbbs_source')).toBeVisible();
            await page.locator('#sbbs_source').selectOption('__all__');
            await expect(page.locator('#sbbs_source')).toHaveValue('__all__');
            await expect(page.locator('#sbbs_state')).toHaveText(expectedUnreachable);
            await expect(page.locator('#sbbs_state')).not.toContainText('all sources is not responding.');
            await expect(page.locator('#sbbs_state')).not.toContainText('It is still in the list.');
            await expect(page.locator('#sbbs_reload')).toBeHidden();

            searchPayload = { status: 503, json: { error: { code: 'source_down' }, code: 'source_down' } };
            await page.locator('#sbbs_go').click();
            await expect(page.locator('#sbbs_state')).toHaveText(expectedUnreachable);
            await expect(page.locator('#sbbs_state')).not.toContainText('all sources is not responding.');
            await expect(page.locator('#sbbs_state')).not.toContainText('It is still in the list.');
            await expect(page.locator('#sbbs_reload')).toBeHidden();
        });
    }

    for (const language of ['de-de', 'ja-jp']) {
        test(`Point 6 & Point 9: TTS, Deep Swipe, BotSearcher, Quick Reply, Terminal UI, Dialogue Colors, and RAT in ${language}`, async ({ page }) => {
            const dict = await loadLocale(language);
            await page.route(`**${BOTSEARCHER_BASE}/healthz`, route => route.fulfill({
                json: {
                    protocol: PROTOCOL_VERSION,
                    sources: [
                        { id: 'chub', label: 'Chub', tier: 1, state: 'up', clientHosts: ['chub.ai'], capabilities: { search: true, query: true, urlImport: true, sorts: ['latest'], filters: [], paging: 'cursor' } },
                    ],
                },
            }));
            await page.route(`**${BOTSEARCHER_BASE}/search`, route => route.fulfill({
                json: { items: [], nextCursor: null, total: 0 },
            }));

            await openConfiguredPage(page, {
                language,
                settingsPatch: (settings) => {
                    settings.extension_settings['Neconyan-Terminal-UI'] = {
                        version: 4,
                        enabled: true,
                        palette: 'inherit',
                        crt: false,
                        minimal: false,
                        topbarVisible: null,
                        avatarVisible: true,
                        avatarTint: false,
                        chatTopbarVisible: null,
                        bottomBarVisible: null,
                        kittyless: null,
                    };
                },
            });

            // Point 9: TTS provider keeps Azure literal, translates System
            await page.waitForFunction(() => window._ttsExtensionInitialized && document.querySelectorAll('#tts_provider option').length > 0);
            await page.evaluate(() => window.NeconyanShell.openTab('right', 'extensions'));
            await page.getByRole('button', { name: dict['Built-in'], exact: true }).click();
            await page.evaluate(() => {
                const toggle = document.querySelector('#tts_settings .inline-drawer-toggle');
                const content = document.querySelector('#tts_settings .inline-drawer-content');
                if (toggle && content && getComputedStyle(content).display === 'none') toggle.click();
            });
            await expect(page.locator('#tts_provider')).toBeVisible();
            await expect(page.locator('#tts_provider option[value="Azure"]')).toHaveText('Azure');
            await expect(page.locator('#tts_provider option[value="Azure"]')).toHaveAttribute('data-i18n-ignore', '');
            await expect(page.locator('#tts_provider option[value="System"]')).toHaveText(dict.System);

            // Point 6: OpenAI & MiniMax TTS controls
            await page.locator('#tts_provider').selectOption('OpenAI');
            await expect(page.locator('#openai-tts-model optgroup').nth(0)).toHaveAttribute('label', dict.Latest);
            await expect(page.locator('#openai-tts-model optgroup').nth(1)).toHaveAttribute('label', dict.Snapshots);

            await page.locator('#tts_provider').selectOption('MiniMax');
            await expect(page.locator('#minimax_connect')).toHaveAttribute('value', dict.Connect);
            await expect(page.locator('#minimax_refresh')).toHaveAttribute('value', dict.Refresh);
            await expect(page.locator('#minimax_add_custom_voice')).toHaveAttribute('value', dict['Add Custom Voice']);
            await expect(page.locator('#minimax_add_custom_model')).toHaveAttribute('value', dict['Add Custom Model']);

            // Point 6: Quick Reply builder mode switch + Quick Reply test run label
            await page.evaluate(async () => {
                const { showQuickReplyBuilder } = await import('/scripts/extensions/quick-reply/src/ui/quick-reply-helpers.js');
                window.__qrBuilderPromise = showQuickReplyBuilder({ setNames: ['Default'], defaultSetName: 'Default', newSetName: 'New', onSubmit: () => {} });
            });
            const directRadio = page.locator('.qr--builder-modes input[type="radio"][value="direct"]');
            await expect(directRadio).toBeVisible();
            await directRadio.click();
            await expect(page.locator('.qr--builder-field:has(.qr--builder-text) > label')).toHaveText(dict['Note for the AI']);
            await page.locator('.popup .popup-button-cancel').click();
            await page.evaluate(() => window.__qrBuilderPromise);

            await page.evaluate(async () => {
                const { QuickReply } = await import('/scripts/extensions/quick-reply/src/QuickReply.js');
                const qr = QuickReply.from({ id: 2, label: 'Run QR', message: '/echo hi' });
                qr.onDebug = async () => 'ok';
                window.__qrRunInstance = qr;
                window.__qrRunPromise = qr.showEditor();
            });
            await expect(page.locator('#qr--modalEditor')).toBeVisible();
            const qrRunLabel = await page.evaluate(async () => {
                await window.__qrRunInstance.executeFromEditor();
                const label = document.querySelector('#qr--modalEditor label[for="qr--modal-message"]')?.textContent;
                await window.__qrRunInstance.editorPopup?.completeCancelled();
                await window.__qrRunPromise;
                return label;
            });
            expect(qrRunLabel).toBe(`${dict['Message / Command:']} `);

            // Point 6: Terminal UI aria-label (disconnected & connected)
            await expect(page.locator('#sbterm-status-details')).toHaveAttribute('aria-label', dict['Open API connection settings']);
            await page.evaluate(async () => {
                const { setOnlineStatus } = await import('/script.js');
                setOnlineStatus('fixture-model');
            });
            await expect(page.locator('#sbterm-status-details')).toHaveAttribute('aria-label', dict['Show full terminal status']);

            // Point 6: Dialogue Colors fullscreen aria-label, seed hint, and Built-in / Custom optgroup labels
            await page.evaluate(() => window.NeconyanShell.openIncludedTool('third-party/sillytavern-character-colors'));
            await expect(page.locator('#dc-gradient-master-seed')).toHaveValue(dict['Generated on first randomization']);
            await page.locator('#dc-fullscreen-toggle').click();
            await expect(page.locator('#dc-ext')).toHaveAttribute('aria-label', dict['Dialogue Colors settings']);
            await page.locator('#dc-fullscreen-toggle').click();

            await page.evaluate(async () => {
                const { saveCustomGradientPreset } = await import('/scripts/extensions/third-party/sillytavern-character-colors/src/storage.js');
                saveCustomGradientPreset(
                    'Fixture Custom Gradient',
                    {
                        baseColor: '#ff0000',
                        color: '#ff0000',
                        gradient: {
                            type: 'linear',
                            angle: 90,
                            primaryPosition: 0,
                            stops: [{ baseColor: '#0000ff', color: '#0000ff', position: 100 }],
                        },
                    },
                    { overwrite: true },
                );
            });
            await page.locator('#dc-add-name').fill('Fixture Color Char');
            await page.locator('#dc-add-btn').click();
            const dcMore = page.locator('#dc-char-list .dc-char .dc-more').first();
            await expect(dcMore).toBeVisible();
            await dcMore.click();
            const dcPresetPicker = page.locator('#dc-char-list .dc-gradient-preset-picker').first();
            await expect(dcPresetPicker.locator('optgroup[data-i18n="[label]Built-in"]')).toHaveAttribute('label', dict['Built-in']);
            await expect(dcPresetPicker.locator('optgroup[data-i18n="[label]Custom"]')).toHaveAttribute('label', dict.Custom);

            // Point 6: Deep Swipe titles (Previous swipe, Next swipe, Generate new swipe)
            const swipeTitles = await page.evaluate(async () => {
                const { addSwipeNavigationToMessage } = await import('/scripts/extensions/third-party/Neconyan-Deep-Swipe/ui.js');
                const chat = window.SillyTavern.getContext().chat;
                const prevLen = chat.length;
                const midId = prevLen;
                const endId = prevLen + 1;
                chat.push(
                    { mes: 'a', swipes: ['a', 'b'], swipe_id: 0, is_user: false },
                    { mes: 'b', swipes: ['a', 'b'], swipe_id: 1, is_user: false },
                    { mes: 'tail', swipes: ['tail'], swipe_id: 0, is_user: false },
                );
                const chatEl = document.getElementById('chat');
                const hostMid = document.createElement('div');
                hostMid.className = 'mes';
                hostMid.setAttribute('mesid', String(midId));
                const hostEnd = document.createElement('div');
                hostEnd.className = 'mes';
                hostEnd.setAttribute('mesid', String(endId));
                chatEl?.append(hostMid, hostEnd);
                addSwipeNavigationToMessage(midId);
                addSwipeNavigationToMessage(endId);
                const left = hostMid.querySelector('.deep-swipe-left')?.getAttribute('title') ?? null;
                const right = hostMid.querySelector('.deep-swipe-right')?.getAttribute('title') ?? null;
                const rightGenerate = hostEnd.querySelector('.deep-swipe-right')?.getAttribute('title') ?? null;
                hostMid.remove();
                hostEnd.remove();
                chat.length = prevLen;
                return { left, right, rightGenerate };
            });
            expect(swipeTitles.left).toBe(dict['Previous swipe']);
            expect(swipeTitles.right).toBe(dict['Next swipe']);
            expect(swipeTitles.rightGenerate).toBe(dict['Generate new swipe']);

            // Point 6: BotSearcher search/URL intent title & aria-label
            await page.evaluate(async () => {
                const { openBrowser } = await import('/scripts/extensions/third-party/Neconyan-BotSearcher/client/browser.js');
                void openBrowser({ query: 'cat' });
            });
            await expect(page.locator('#sbbs_go')).toHaveAttribute('title', dict.Search);
            await expect(page.locator('#sbbs_go')).toHaveAttribute('aria-label', dict.Search);
            await page.locator('#sbbs_query').fill('https://chub.ai/characters/creator/card');
            await expect(page.locator('#sbbs_go')).toHaveAttribute('title', dict['Review card URL']);
            await expect(page.locator('#sbbs_go')).toHaveAttribute('aria-label', dict['Review card URL']);
            await expect(page.locator('.popup:has(#sbbs_go) .popup-button-close')).toBeVisible();
            await page.locator('.popup:has(#sbbs_go) .popup-button-close').click();
            await expect(page.locator('#sbbs_go')).toBeHidden();
            await expect(page.locator('dialog[open]')).toHaveCount(0);

            // Point 6: Regex Agent Themes optgroup label and Apply/Restore confirm buttons
            await page.waitForFunction(() => Boolean(document.querySelector('#rat_drawer')));
            await page.evaluate(() => window.NeconyanShell.openIncludedTool('third-party/Neconyan-Regex-Agent-Themes'));
            await expect(page.locator('#rat_drawer optgroup[data-i18n="[label]Cute & Soft"]')).toHaveAttribute('label', dict['Cute & Soft']);

            const ratSetup = await page.evaluate(async () => {
                const { getAgents, loadAgents } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                const { getStock } = await import('/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/stock.js');
                const { THEMES } = await import('/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/themes/index.js');
                const { getSettings } = await import('/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/settings.js');
                const origAgents = getAgents() ?? [];
                const origSettings = getSettings();
                window.__ratOrigAgents = origAgents;
                window.__ratOrigSettings = {
                    theme: origSettings.theme,
                    overrides: { ...origSettings.overrides },
                };
                const theme = THEMES[0];
                const stockScript = getStock('tpl-scene-tracker', 'ad25f07e-e86c-480e-9a8f-ffe90ce33e85');
                const seededAgent = {
                    id: 'rat-fixture-scene',
                    name: 'Scene Tracker Fixture',
                    sourceTemplateId: 'tpl-scene-tracker',
                    regexScripts: [
                        {
                            id: 'ad25f07e-e86c-480e-9a8f-ffe90ce33e85',
                            scriptName: 'Replace Scene Tracker',
                            findRegex: stockScript.findRegex,
                            replaceString: '<div>hand edit</div>',
                            trimStrings: [],
                            placement: [2],
                            disabled: false,
                            markdownOnly: false,
                            promptOnly: false,
                            runOnEdit: false,
                            substituteRegex: 0,
                            minDepth: null,
                            maxDepth: null,
                        },
                    ],
                };
                loadAgents([...origAgents, seededAgent], { fromServer: false });
                return { themeSlug: theme.slug, themeName: theme.name };
            });

            await page.locator('#rat_theme').selectOption(ratSetup.themeSlug);
            await page.locator('#rat_toggle_scope').click();
            await expect(page.locator('#rat_section_scope')).toHaveAttribute('aria-hidden', 'false');
            const forceBtn = page.locator('#rat_drawer [data-focus-key="force-tpl-scene-tracker"]');
            await expect(forceBtn).toBeVisible();
            await forceBtn.click();
            await expect(page.locator('.popup .popup-button-ok')).toHaveText(dict['Apply ${0}'].replace('${0}', ratSetup.themeName));
            await page.locator('.popup .popup-button-cancel').click();

            const forceCount = await page.evaluate(async () => {
                const { getAgents } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                const { inspectAgent, themableAgents } = await import('/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/apply.js');
                const { getSettings } = await import('/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/settings.js');
                const settings = getSettings();
                return themableAgents(getAgents() ?? []).filter((agent) => {
                    const report = inspectAgent(agent, settings);
                    const unsafe = report.perScript.some(entry => ['foreign', 'upstream-changed'].includes(entry.status));
                    const recordMissing = !settings.applied[agent.id]
                        && ['pristine', 'outdated', 'foreign', 'upstream-changed'].includes(report.status);
                    return unsafe || recordMissing;
                }).length;
            });
            expect(forceCount).toBeGreaterThanOrEqual(1);

            await page.locator('#rat_toggle_maintenance').click();
            await expect(page.locator('#rat_section_maintenance')).toHaveAttribute('aria-hidden', 'false');
            const restoreAllBtn = page.locator('#rat_drawer [data-focus-key="restore-all"]');
            await expect(restoreAllBtn).toBeVisible();
            await restoreAllBtn.click();
            await expect(page.locator('.popup .popup-button-ok')).toHaveText(dict['Restore ${0} tracker(s)'].replace('${0}', String(forceCount)));
            await page.locator('.popup .popup-button-cancel').click();

            await page.evaluate(async () => {
                const { loadAgents } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                const { updateSettings } = await import('/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/settings.js');
                loadAgents(window.__ratOrigAgents, { fromServer: false });
                updateSettings(window.__ratOrigSettings);
            });
        });
    }
});

const QUEUED_AUTOSAVE_PATTERNS = {
    'de-de': /Einstellungsänderung vorgemerkt/,
    'ja-jp': /設定の変更は保存待ち/,
    en: /Settings change queued/i,
};

for (const [label, viewport, hasTouch] of [
    ['desktop', { width: 1280, height: 900 }, false],
    ['phone', { width: 393, height: 852 }, true],
]) {
    // eslint-disable-next-line playwright/valid-title
    test.describe(`layout checks (${label})`, () => {
        test.use({ viewport, hasTouch, serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });
        test.setTimeout(120000);

        for (const language of ['de-de', 'ja-jp', 'en']) {
            test(`Point 11 RAT maintenance buttons and Point 12 Prompt Tags fit in ${language}`, async ({ page }) => {
                await openConfiguredPage(page, {
                    language,
                    phone: hasTouch,
                    settingsPatch: (settings) => {
                        settings.oai_settings ||= {};
                        settings.oai_settings.scenario_format = 'Scenario: {{scenario}}';
                    },
                });

                // Point 11: Regex Agent Themes Maintenance buttons
                await page.waitForFunction(() => Boolean(document.querySelector('#rat_drawer')));
                await page.evaluate(() => window.NeconyanShell.openIncludedTool('third-party/Neconyan-Regex-Agent-Themes'));
                await expect(page.locator('#rat_toggle_maintenance')).toBeVisible();
                await page.locator('#rat_toggle_maintenance').click();
                await expect(page.locator('#rat_section_maintenance')).toHaveAttribute('aria-hidden', 'false');
                const ratButtons = page.locator('#rat_drawer .rat-maintenance-group > .menu_button, #rat_drawer .rat-danger-zone > .menu_button');
                await expect(ratButtons.first()).toBeVisible();
                let ratFits = [];
                await expect.poll(async () => {
                    ratFits = await ratButtons.evaluateAll(measureContentBoxes);
                    return ratFits.length;
                }).toBeGreaterThan(0);
                expect(ratFits.length).toBeGreaterThan(0);
                expect(ratFits.every(box => box.scrollWidth <= box.clientWidth + 1 && box.contentLeft >= box.boxLeft - 1 && box.contentRight <= box.boxRight + 1)).toBe(true);

                // Point 12: Prompt Tags active conflict, expanded group, and queued autosave
                await page.evaluate(() => window.NeconyanShell.openIncludedTool('third-party/Neconyan-PromptTags'));
                const conflict = page.locator('#promptTags-drawer .promptTags-conflict').first();
                await expect(conflict).toBeVisible();
                const secondGroup = page.locator('#promptTags-drawer .promptTags-group').nth(1);
                await secondGroup.locator('summary').click();
                await expect(secondGroup).toHaveAttribute('open', '');
                await expect(page.locator('#promptTags-drawer .promptTags-group[open] .promptTags-wrapper-toggle').first()).toBeVisible();
                const ruleInput = page.locator('#promptTags-drawer .promptTags-group[open] .promptTags-tag').first();
                await ruleInput.fill('custom_scene');
                await ruleInput.dispatchEvent('change');
                await expect(page.locator('#promptTags-drawer .promptTags-overview dd[aria-live="polite"]')).toHaveText(QUEUED_AUTOSAVE_PATTERNS[language]);
                await expect(page.locator('#promptTags-drawer .promptTags-section-heading .promptTags-note')).toBeVisible();

                const drawerRect = await page.locator('#promptTags-drawer').evaluate((el) => el.getBoundingClientRect());
                const conflictGeometry = await conflict.evaluate((row) => {
                    const body = row.querySelector('.promptTags-conflict-body').getBoundingClientRect();
                    const fix = row.querySelector('.promptTags-fix').getBoundingClientRect();
                    return {
                        body,
                        fix,
                        overlaps: body.left < fix.right - 0.5 && body.right > fix.left + 0.5 && body.top < fix.bottom - 0.5 && body.bottom > fix.top + 0.5,
                    };
                });
                expect(conflictGeometry.overlaps).toBe(false);
                expect(conflictGeometry.fix.right).toBeLessThanOrEqual(drawerRect.right + 1);

                const ptFits = await page.locator('#promptTags-drawer .promptTags-button-label, #promptTags-drawer .promptTags-section-heading .promptTags-note, #promptTags-drawer .promptTags-wrapper-toggle').evaluateAll(measureContentBoxes);
                expect(ptFits.length).toBeGreaterThan(0);
                expect(ptFits.filter(fit => !(fit.scrollWidth <= fit.clientWidth + 1 && fit.contentRight <= drawerRect.right + 1))).toEqual([]);

                const ptDisclosureFits = await page.locator('#promptTags-drawer .promptTags-disclosure').evaluateAll(measureContentBoxes);
                expect(ptDisclosureFits.length).toBeGreaterThan(0);
                expect(ptDisclosureFits.filter(fit => !(fit.contentRight <= fit.boxRight + 1 && fit.boxRight <= drawerRect.right + 1))).toEqual([]);
            });
        }
    });
}
