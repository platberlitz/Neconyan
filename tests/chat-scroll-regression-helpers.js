/* global document, HTMLElement, requestAnimationFrame, window, WheelEvent, CSSTransition */
import { expect } from '@playwright/test';
import { createMockRoleplayStore } from './roleplay-browser-fixture.js';

export const APP_URL = process.env.NECONYAN_TEST_BASE_URL || '/';

/** Acknowledge a layout-only settings save using the current browser/server contract. */
export function acknowledgeSettingsSave(route, version = Date.now()) {
    const settings = route.request().postDataJSON();
    return route.fulfill({ status: 200, json: {
        result: 'ok',
        version: Math.max(version, (settings._version || 0) + 1),
        settingsRevision: (settings._settingsRevision || 0) + 1,
    } });
}

/**
 * Whether a `POST /api/settings/get` asks for part of the settings only: the
 * saved blocks of named extensions, or named sections that leave out the
 * settings document. The server answers such a read without `settings`, so a
 * route mock that edits the settings document has nothing to change on it and
 * sends it on without `route.fetch()`. A mock that fetches every read can be
 * still waiting on one when the test ends, and the handler then fails during
 * teardown with "Response has been disposed" after every assertion passed.
 */
export function isScopedSettingsRead(request) {
    let body;
    try {
        body = request.postDataJSON();
    } catch {
        // A body that is not JSON names no section, so the server sends the full document.
        return false;
    }
    if (!body || typeof body !== 'object') return false;
    if (Array.isArray(body.extensionSettings)) return true;
    if (body.settingsOnly === true) return false;
    return Array.isArray(body.sections) && !body.sections.includes('settings');
}

const noEnvelopeEdits = () => {};

/**
 * Keep this page's settings writes in memory. Parallel tests share the preview
 * account, so real saves from two pages trip the "Settings changed on another
 * device" prompt and block clicks. Reloads in the same page read back what the
 * page saved. `prepare` edits the settings of every full settings load and
 * `prepareEnvelope` edits every settings/get response body.
 */
export async function isolateSettingsSaves(page, prepare = () => {}, prepareEnvelope = noEnvelopeEdits) {
    let saved = null;
    await page.route('**/api/settings/save', route => {
        const settings = route.request().postDataJSON();
        const version = Math.max(Date.now(), (settings._version || 0) + 1);
        const settingsRevision = (settings._settingsRevision || 0) + 1;
        saved = { ...settings, _version: version, _settingsRevision: settingsRevision };
        return route.fulfill({ status: 200, json: { result: 'ok', version, settingsRevision } });
    });
    await page.route('**/api/settings/get', async route => {
        const names = route.request().postDataJSON()?.extensionSettings;
        if (saved && Array.isArray(names)) {
            const source = saved.extension_settings || {};
            return route.fulfill({ json: { extension_settings: Object.fromEntries(names.filter(name => Object.hasOwn(source, name)).map(name => [name, source[name]])) } });
        }
        // Before the first save the server still holds what the page loaded, and a
        // section or extension read carries no settings document to isolate. A
        // caller that edits response bodies still sees every read it used to.
        if (prepareEnvelope === noEnvelopeEdits && isScopedSettingsRead(route.request())) return route.continue();
        const response = await route.fetch({ maxRetries: 2 });
        const data = await response.json();
        await prepareEnvelope(data);
        if (typeof data.settings !== 'string') return route.fulfill({ response, json: data });
        const settings = saved ? structuredClone(saved) : JSON.parse(data.settings);
        settings.extension_settings ??= {};
        settings.extension_settings.disabledExtensions = [...new Set([...(settings.extension_settings.disabledExtensions || []), 'third-party/Neconyan-Time-Machine'])];
        await prepare(settings);
        return route.fulfill({ response, json: { ...data, settings: JSON.stringify(settings) } });
    });
}

export async function openPersonaEditor(page, section = 'prompt') {
    const edit = page.locator('#persona_workspace_tab_edit:visible');
    const sections = page.getByRole('combobox', { name: 'Persona section', exact: true });
    const tab = page.locator(`#persona_editor_tab_${section}:visible`);
    // The drawer activates Persona after opening and holds it until its CSS loads.
    // Do not choose the desktop fallback while the entire phone editor is still hidden.
    await expect(edit.or(sections).or(tab).first()).toBeVisible();
    if (await edit.isVisible()) await edit.click();
    await expect(sections.or(tab).first()).toBeVisible();
    if (await sections.isVisible()) {
        await sections.selectOption(section);
    } else {
        await tab.click();
    }
}

export async function dismissOnboardingIfPresent(page) {
    const openDialog = page.locator('dialog[open]').first();

    await openDialog.waitFor({ state: 'visible', timeout: 2000 }).catch(() => {});

    if (!(await openDialog.isVisible().catch(() => false))) {
        return;
    }

    const dialogText = await openDialog.textContent({ timeout: 1000 }).catch(() => '');
    const onboardingInput = openDialog.locator('textarea.popup-input, input.popup-input, input[type="text"], textarea').first();
    const hasOnboardingInput = await onboardingInput.isVisible().catch(() => false);
    const isWelcomeDialog = /Welcome to Neconyan/i.test(dialogText ?? '');

    if (!isWelcomeDialog && !hasOnboardingInput) {
        return;
    }

    if (hasOnboardingInput) {
        await onboardingInput.fill('Scroll Tester', { timeout: 1000 }).catch(() => {});
    }

    const okControl = openDialog.locator('.popup-button-ok, [data-result="1"]').first();

    if (await okControl.isVisible().catch(() => false)) {
        await okControl.click({ timeout: 1000 }).catch(() => {});
    } else {
        await page.evaluate(() => {
            document.querySelectorAll('dialog[open]').forEach(dialog => {
                dialog.close();
                dialog.remove();
            });
        });
    }

    await page.locator('dialog[open]').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
}

export async function dismissOpenDialogIfPresent(page) {
    const openDialog = page.locator('dialog[open]').first();

    await openDialog.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
    await page.evaluate(() => {
        document.querySelectorAll('dialog[open]').forEach(dialog => {
            dialog.close();
            dialog.remove();
        });
    });
    await page.waitForFunction(() => document.querySelectorAll('dialog[open]').length === 0, { timeout: 5000 }).catch(() => {});
}

export async function selectSampleCharacter(page) {
    const didSelectCharacter = await page.evaluate(async () => {
        const context = window.SillyTavern.getContext();

        const isMiso = character => /^miso-/.test(character?.data?.extensions?.neconyan_assistant?.id ?? '');

        if (!context.characters.length) {
            await context.getCharacters();
        }

        // Miso ships with Neconyan, so install her card when this profile does not have one yet.
        if (!context.characters.some(isMiso)) {
            const response = await fetch('/api/characters/assistants/install', {
                method: 'POST',
                headers: { ...context.getRequestHeaders(), 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: 'miso-female' }),
            });
            if (!response.ok) {
                return false;
            }
            await context.getCharacters();
        }

        const characterId = context.characters.findIndex(isMiso);
        if (characterId < 0) {
            return false;
        }

        return context.selectCharacterById(characterId, { switchMenu: false });
    });

    if (!didSelectCharacter) {
        throw new Error('Could not open Miso for scroll regression setup.');
    }

    const optionalLorebookDecline = page.locator('.popup-button-cancel:visible').first();
    if (await optionalLorebookDecline.isVisible().catch(() => false)) {
        await optionalLorebookDecline.click();
        await page.locator('dialog[open]').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
    }

    await page.locator('#send_textarea').waitFor({ state: 'visible', timeout: 10000 });
}

async function waitForChatRenderIdle(page, { idleMs = 750, timeoutMs = 30000, waitForImages = true } = {}) {
    await page.waitForFunction(() => {
        return typeof window.SillyTavern?.getContext === 'function'
            && document.querySelector('#chat') instanceof HTMLElement;
    }, undefined, { timeout: 10000 });

    await page.evaluate(async ({ idleMs: stableIdleMs, timeoutMs: stableTimeoutMs, waitForImages: shouldWaitForImages }) => {
        await new Promise((resolve, reject) => {
            let previousState = '';
            let stableSince = performance.now();
            let settled = false;
            const timeoutId = window.setTimeout(() => {
                settled = true;
                reject(new Error('Chat render did not settle before timeout.'));
            }, stableTimeoutMs);

            const readState = () => {
                const context = window.SillyTavern.getContext();
                const chat = document.querySelector('#chat');
                const messages = Array.from(chat.querySelectorAll('.mes[mesid]'));
                const lastMessage = messages.at(-1);
                const lastMessageRect = lastMessage?.getBoundingClientRect();
                const streamingProcessor = context.streamingProcessor;
                const isStreamActive = Boolean(streamingProcessor && streamingProcessor.isFinished !== true);
                const isGenerationActive = document.body.dataset.generating === 'true';
                const chatRect = chat.getBoundingClientRect();
                // Lazy images outside the chat viewport are never fetched, so they never complete.
                const isOffscreenLazyImage = image => {
                    if (image.loading !== 'lazy') {
                        return false;
                    }
                    const rect = image.getBoundingClientRect();
                    return rect.bottom < chatRect.top || rect.top > chatRect.bottom;
                };
                const pendingImageCount = shouldWaitForImages
                    ? Array.from(chat.querySelectorAll('img'))
                        .filter(image => !image.complete && !isOffscreenLazyImage(image))
                        .length
                    : 0;

                return JSON.stringify({
                    chatLength: context.chat.length,
                    messageCount: messages.length,
                    firstMesId: messages.at(0)?.getAttribute('mesid') ?? null,
                    lastMesId: messages.at(-1)?.getAttribute('mesid') ?? null,
                    lastMessageTextLength: lastMessage?.textContent?.length ?? 0,
                    lastMessageHeight: lastMessageRect ? Math.round(lastMessageRect.height) : null,
                    chatScrollHeight: chat.scrollHeight,
                    chatClientHeight: chat.clientHeight,
                    isStreamActive,
                    isGenerationActive,
                    pendingImageCount,
                    busyShowMore: chat.querySelector('#show_more_messages[aria-busy="true"]') !== null,
                });
            };

            const checkNextFrame = () => {
                if (settled) {
                    return;
                }

                const now = performance.now();
                const nextState = readState();
                const state = JSON.parse(nextState);

                if (nextState !== previousState
                    || state.isStreamActive
                    || state.isGenerationActive
                    || state.pendingImageCount > 0
                    || state.busyShowMore) {
                    stableSince = now;
                }

                previousState = nextState;

                if (now - stableSince >= stableIdleMs) {
                    settled = true;
                    window.clearTimeout(timeoutId);
                    resolve();
                    return;
                }

                requestAnimationFrame(checkNextFrame);
            };

            checkNextFrame();
        });
    }, { idleMs, timeoutMs, waitForImages });
}

export async function openReadyChat(page, { chatSaveDelayMs = 0, selectCharacter = true } = {}) {
    const storage = createMockRoleplayStore(() => null, { realReads: true });
    await page.route('**/api/chats/save', async route => {
        if (chatSaveDelayMs > 0) {
            await new Promise(resolve => setTimeout(resolve, chatSaveDelayMs));
        }

        await storage.save(route);
    });

    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction('document.getElementById("preloader") === null', undefined, { timeout: 60000 });
    await dismissOnboardingIfPresent(page);
    await dismissOpenDialogIfPresent(page);
    if (selectCharacter) {
        await selectSampleCharacter(page);
    }
    await dismissOpenDialogIfPresent(page);
    await waitForChatRenderIdle(page);
    const skipTour = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
    if (await skipTour.isVisible()) await skipTour.click();
}

async function quietChatForSmoke(page) {
    await page.evaluate(async () => {
        const context = window.SillyTavern.getContext();

        context.stopGeneration?.();

        try {
            const agentRunner = await import('/scripts/extensions/in-chat-agents/agent-runner.js');

            agentRunner.cancelAgentGeneration?.();
        } catch {
            // In-chat agents are optional in smoke profiles.
        }

        const textarea = document.getElementById('send_textarea');
        if (textarea instanceof HTMLElement) {
            textarea.value = '';
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
        }
    });
}

const pagesSkippingTour = new WeakSet();
const ASSISTANT_SEED_KEY = 'NeconyanAssistantSeed.v1';
const ASSISTANT_INSTALL = '/api/characters/assistants/install';
const FIRST_RUN_REQUESTS = new Set([
    ASSISTANT_INSTALL,
    '/api/characters/all',
    '/api/characters/get',
    '/api/files/upload',
    '/api/groups/all',
    '/api/settings/save',
]);

/**
 * Skipping the Home tour on a new account installs Miso, Taro and Nori, reads the characters again
 * and saves settings a second later. Watch that one-time work, so setup can finish what it started
 * and none of it lands in the test that follows.
 */
function watchFirstRunWork(page) {
    const running = new Set();
    let installing = false;
    let lastChange = Date.now();
    const pathOf = request => new URL(request.url()).pathname;
    const started = request => {
        if (!FIRST_RUN_REQUESTS.has(pathOf(request))) return;
        installing ||= pathOf(request) === ASSISTANT_INSTALL;
        running.add(request);
        lastChange = Date.now();
    };
    const ended = request => {
        if (running.delete(request)) lastChange = Date.now();
    };
    page.on('request', started);
    page.on('requestfinished', ended);
    page.on('requestfailed', ended);
    return {
        installing: () => installing,
        stop() {
            page.off('request', started);
            page.off('requestfinished', ended);
            page.off('requestfailed', ended);
        },
        async finish() {
            await page.waitForFunction(key => window.SillyTavern.getContext().accountStorage.getItem(key) !== 'ask', ASSISTANT_SEED_KEY);
            // Settings wait a second for more changes before they save, so quiet has to outlast that.
            await expect.poll(() => running.size === 0 && Date.now() - lastChange > 2500, { timeout: 30000 }).toBe(true);
        },
    };
}

export async function openQuietChatForSmoke(page, options = {}) {
    const { chatSaveDelayMs = 0, selectCharacter = true, realChatSaves = false, url = APP_URL } = options;
    if (!realChatSaves) {
        const storage = createMockRoleplayStore(() => null, { realReads: true });
        await page.route('**/api/chats/save', async route => {
            if (chatSaveDelayMs > 0) await new Promise(resolve => setTimeout(resolve, chatSaveDelayMs));
            await storage.save(route);
        });
    }

    const firstRunWork = watchFirstRunWork(page);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction('document.getElementById("preloader") === null', undefined, { timeout: 60000 });
    const firstRun = await page.evaluate(key => window.SillyTavern.getContext().accountStorage?.getItem(key) === 'ask', ASSISTANT_SEED_KEY);
    await quietChatForSmoke(page);
    await dismissOnboardingIfPresent(page);
    await dismissOpenDialogIfPresent(page);
    if (selectCharacter) {
        await selectSampleCharacter(page);
    }
    await dismissOpenDialogIfPresent(page);
    await quietChatForSmoke(page);
    await waitForChatRenderIdle(page, { idleMs: 500, timeoutMs: 10000, waitForImages: false });
    // A fresh account opens the first-use tour, which covers menus and panels on phones.
    // Earlier tests on a shared server usually finish it, so skip it here too.
    const skipTour = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
    const dismissTour = async () => {
        await skipTour.click();
        await skipTour.waitFor({ state: 'hidden' });
    };
    const skipsTour = await skipTour.isVisible();
    if (skipsTour) await dismissTour();
    if (firstRun && (skipsTour || firstRunWork.installing())) await firstRunWork.finish();
    firstRunWork.stop();
    if (!pagesSkippingTour.has(page)) {
        pagesSkippingTour.add(page);
        await page.addLocatorHandler(skipTour, dismissTour);
    }
}

export async function waitForAnimationFrames(page, frameCount = 2) {
    await page.evaluate(async (count) => {
        for (let index = 0; index < count; index++) {
            await new Promise(resolve => requestAnimationFrame(resolve));
        }
    }, frameCount);
}

/**
 * Wait for colour transitions to finish before sampling computed styles. A theme, accent or
 * pressed-state change can animate a fill while the label switches immediately, so a sample
 * taken in the same frame pairs the new ink with the previous fill.
 */
export async function settleCssTransitions(page) {
    await page.evaluate(async () => {
        // Chromium holds back `finished` for transitions in a subtree hidden
        // with content-visibility (the chat behind an open drawer), so also
        // stop waiting once the transition no longer reports itself running.
        const settled = animation => new Promise(resolve => {
            animation.finished.then(resolve, resolve);
            const poll = () => {
                if (animation.playState === 'running') requestAnimationFrame(poll);
                else resolve();
            };
            requestAnimationFrame(poll);
        });
        await Promise.all(document.getAnimations()
            .filter(animation => animation instanceof CSSTransition)
            .map(settled));
    });
    await waitForAnimationFrames(page);
}

const syntheticChatSettingsByPage = new WeakMap();

/**
 * The synthetic chat sets its render window on the live settings, which the next settings save
 * would keep for the shared preview account (as a deliberate low-memory choice, too). Saves from
 * this page send the account's own values instead while the synthetic window is still set.
 */
async function keepSyntheticChatSettingsLocal(page, visibleCount) {
    const known = syntheticChatSettingsByPage.get(page);
    if (known) {
        known.visibleCount = visibleCount;
        return;
    }
    const base = await page.evaluate(() => {
        const settings = window.SillyTavern.getContext().powerUserSettings;
        return {
            chatTruncation: settings.chat_truncation,
            autoScroll: settings.auto_scroll_chat_to_bottom,
            truncationExplicit: settings.low_memory_preferences?.explicit?.chat_truncation === true,
        };
    });
    const state = { base, visibleCount };
    syntheticChatSettingsByPage.set(page, state);
    await page.route('**/api/settings/save', route => {
        const request = route.request();
        if (request.method() !== 'POST' || request.headers()['content-encoding']) return route.fallback();
        const settings = request.postDataJSON();
        const powerUser = settings?.power_user;
        if (!powerUser || powerUser.chat_truncation !== state.visibleCount) return route.fallback();
        powerUser.chat_truncation = state.base.chatTruncation;
        powerUser.auto_scroll_chat_to_bottom = state.base.autoScroll;
        const explicit = powerUser.low_memory_preferences?.explicit;
        if (explicit && !state.base.truncationExplicit) delete explicit.chat_truncation;
        return route.fallback({ postData: JSON.stringify(settings) });
    });
}

async function renderSyntheticLongChat(page, { messageCount, visibleCount }) {
    await keepSyntheticChatSettingsLocal(page, visibleCount);
    await page.evaluate(async ({ messageCount: syntheticMessageCount, visibleCount: syntheticVisibleCount }) => {
        const context = window.SillyTavern.getContext();
        const chatElement = document.querySelector('#chat');

        context.powerUserSettings.auto_scroll_chat_to_bottom = true;
        context.powerUserSettings.chat_truncation = syntheticVisibleCount;
        context.chat.length = 0;
        chatElement.replaceChildren();

        for (let index = 0; index < syntheticMessageCount; index++) {
            const isUser = index % 2 === 0;
            const baseText = `issue 167 synthetic message ${index}`;
            context.chat.push({
                name: isUser ? 'Scroll Tester' : 'Miso',
                is_user: isUser,
                is_system: false,
                send_date: new Date(Date.UTC(2024, 0, 1, 0, index)).toISOString(),
                mes: `${baseText}\n${'long chat filler '.repeat(36)}`,
                extra: {},
            });
        }

        await context.printMessages();
    }, { messageCount, visibleCount });
}

function getExpectedSyntheticWindow({ messageCount, visibleCount }) {
    return {
        expectedCount: messageCount,
        expectedVisibleCount: visibleCount,
        expectedFirstMesId: String(Math.max(0, messageCount - visibleCount)),
        expectedLastMesId: String(messageCount - 1),
        expectedRenderedCount: Math.min(messageCount, visibleCount),
    };
}

async function hasSyntheticLongChat(page, expectedWindow) {
    return page.evaluate(({ expectedCount, expectedRenderedCount, expectedFirstMesId, expectedLastMesId }) => {
        const context = window.SillyTavern.getContext();
        const messages = Array.from(document.querySelectorAll('#chat .mes[mesid]'));

        return context.chat.length === expectedCount
            && messages.length === expectedRenderedCount
            && messages.at(0)?.getAttribute('mesid') === expectedFirstMesId
            && messages.at(-1)?.getAttribute('mesid') === expectedLastMesId;
    }, expectedWindow);
}

async function waitForSyntheticLongChat(page, expectedWindow, timeout = 3000) {
    return page.waitForFunction(({ expectedCount, expectedRenderedCount, expectedFirstMesId, expectedLastMesId }) => {
        const context = window.SillyTavern.getContext();
        const messages = Array.from(document.querySelectorAll('#chat .mes[mesid]'));

        return context.chat.length === expectedCount
            && messages.length === expectedRenderedCount
            && messages.at(0)?.getAttribute('mesid') === expectedFirstMesId
            && messages.at(-1)?.getAttribute('mesid') === expectedLastMesId;
    }, expectedWindow, { timeout }).then(() => true).catch(() => false);
}

export async function installSyntheticLongChat(page, { messageCount = 72, visibleCount = messageCount } = {}) {
    const expectedWindow = getExpectedSyntheticWindow({ messageCount, visibleCount });

    for (let attempt = 0; attempt < 3; attempt++) {
        await renderSyntheticLongChat(page, { messageCount, visibleCount });

        if (!(await waitForSyntheticLongChat(page, expectedWindow))) {
            continue;
        }

        await waitForAnimationFrames(page, 6);

        if (await hasSyntheticLongChat(page, expectedWindow)) {
            return;
        }
    }

    throw new Error(`Synthetic long chat did not stabilize at ${messageCount} messages.`);
}

export async function installSwipeCandidate(page, messageId) {
    await page.evaluate((targetMessageId) => {
        const context = window.SillyTavern.getContext();
        const message = context.chat[targetMessageId];

        message.is_user = false;
        message.name = 'Miso';
        message.swipe_id = 0;
        message.swipes = [
            `issue 167 original swipe ${targetMessageId} ${'anchor filler '.repeat(20)}`,
            `issue 167 replacement swipe ${targetMessageId} ${'replacement filler '.repeat(20)}`,
        ];
        message.swipe_info = message.swipes.map((text, index) => ({
            send_date: new Date(Date.UTC(2024, 0, 1, 1, index)).toISOString(),
            gen_started: null,
            gen_finished: null,
            extra: {},
        }));
        message.mes = message.swipes[0];
        context.addOneMessage(message, { type: 'swipe', forceId: targetMessageId, scroll: false });
    }, messageId);
    await waitForAnimationFrames(page, 2);
}

export async function getChatScrollSnapshot(page) {
    return page.evaluate(() => {
        const chat = document.querySelector('#chat');
        const chatRect = chat.getBoundingClientRect();
        const messages = Array.from(chat.querySelectorAll('.mes[mesid]'));
        const firstVisible = messages.find(message => {
            const rect = message.getBoundingClientRect();
            return rect.bottom > chatRect.top + 1 && rect.top < chatRect.bottom - 1;
        });
        const lastVisible = [...messages].reverse().find(message => {
            const rect = message.getBoundingClientRect();
            return rect.bottom > chatRect.top + 1 && rect.top < chatRect.bottom - 1;
        });
        const lastMessage = messages.at(-1);
        const firstRect = firstVisible?.getBoundingClientRect();
        const lastRect = lastMessage?.getBoundingClientRect();

        return {
            scrollTop: chat.scrollTop,
            scrollHeight: chat.scrollHeight,
            clientHeight: chat.clientHeight,
            bottomDelta: chat.scrollHeight - chat.clientHeight - chat.scrollTop,
            firstVisibleMesId: firstVisible?.getAttribute('mesid') ?? null,
            firstVisibleOffsetTop: firstRect ? firstRect.top - chatRect.top : null,
            lastVisibleMesId: lastVisible?.getAttribute('mesid') ?? null,
            lastMesId: lastMessage?.getAttribute('mesid') ?? null,
            lastMessageBottomDelta: lastRect ? chatRect.bottom - lastRect.bottom : null,
            visibleText: firstVisible?.textContent ?? '',
        };
    });
}

export async function getRenderedMessageIds(page) {
    return page.evaluate(() => Array.from(document.querySelectorAll('#chat .mes[mesid]'))
        .map(message => message.getAttribute('mesid'))
        .filter(Boolean));
}

export async function markFirstRenderedMessageEditing(page) {
    const firstEditButton = page.locator('#chat .mes[mesid] .mes_edit').first();

    await firstEditButton.waitFor({ state: 'visible', timeout: 5000 });
    await firstEditButton.click();
    await page.locator('#chat .mes[mesid] .mes_edit_buttons:visible').first().waitFor({ state: 'visible', timeout: 5000 });
    await waitForAnimationFrames(page, 2);
}

export async function getRedisplayCompatibilitySnapshot(page) {
    return page.evaluate(() => {
        const chat = document.querySelector('#chat');
        const messages = Array.from(chat.querySelectorAll('.mes[mesid]'));
        const firstMessage = messages.at(0);
        const lastMessage = messages.at(-1);

        return {
            renderedMessageIds: messages.map(message => message.getAttribute('mesid')),
            lastMessageId: lastMessage?.getAttribute('mesid') ?? null,
            lastMessageClassCount: chat.querySelectorAll('.mes.last_mes').length,
            fadeClassCount: chat.querySelectorAll('.mes.fade').length,
            stylePinsCount: chat.querySelectorAll(':scope > .style-pins').length,
            firstEditUpDisabled: firstMessage?.querySelector('.mes_edit_up')?.classList.contains('disabled') ?? false,
            firstEditDownDisabled: firstMessage?.querySelector('.mes_edit_down')?.classList.contains('disabled') ?? false,
        };
    });
}

export async function scrollMessageNearTop(page, messageId, offsetTop = 24) {
    await page.waitForFunction((targetMessageId) => {
        return document.querySelector(`#chat .mes[mesid="${targetMessageId}"]`) !== null;
    }, String(messageId), { timeout: 5000 });

    await page.evaluate(({ targetMessageId, targetOffsetTop }) => {
        const chat = document.querySelector('#chat');
        const message = chat.querySelector(`.mes[mesid="${targetMessageId}"]`);
        const chatRect = chat.getBoundingClientRect();
        const messageRect = message.getBoundingClientRect();

        chat.scrollTop += messageRect.top - chatRect.top - targetOffsetTop;
        chat.dispatchEvent(new Event('scroll', { bubbles: true }));
    }, { targetMessageId: String(messageId), targetOffsetTop: offsetTop });
    await waitForAnimationFrames(page, 2);
}

export async function markManualMobileScroll(page, scrollTop) {
    await page.evaluate((nextScrollTop) => {
        const chat = document.querySelector('#chat');

        chat.scrollTop = nextScrollTop;
        chat.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -320 }));
        chat.dispatchEvent(new Event('scroll', { bubbles: true }));
    }, scrollTop);
    await waitForAnimationFrames(page, 2);
}

/**
 * Scrolls the chat by one wheel notch at the current mouse position. Mobile
 * WebKit has no mouse wheel in Playwright, so there the same wheel event and
 * scroll are dispatched in the page.
 * @param {import('@playwright/test').Page} page
 * @param {number} deltaY
 */
export async function wheelChat(page, deltaY) {
    try {
        await page.mouse.wheel(0, deltaY);
    } catch (error) {
        if (!/not supported in mobile WebKit/i.test(String(error?.message))) throw error;
        await page.evaluate((delta) => {
            const chat = document.querySelector('#chat');
            chat.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: delta }));
            const before = chat.scrollTop;
            chat.scrollTop += delta;
            // Slow WebKit runners paint several notches in one frame; let frame samplers allow for them.
            window.chatWheelTravel = (window.chatWheelTravel || 0) + Math.abs(chat.scrollTop - before);
        }, deltaY);
    }
}

/**
 * Line movement on each frame beyond the wheel scrolling dispatched during
 * that frame, so a slow runner that paints many notches at once does not
 * read as a leap.
 * @param {number[]} frames Line position on each frame
 * @param {number[]} travel Wheel travel recorded on the same frames
 * @returns {number[]}
 */
export function frameStepsBeyondWheel(frames, travel) {
    return frames.slice(1).map((top, index) => {
        const wheel = Math.max(0, (travel[index + 1] ?? 0) - (travel[index] ?? 0));
        const move = top - frames[index];
        return move > 0 ? Math.max(0, move - wheel) : move;
    });
}

export async function growMessageBlockAboveViewport(page, messageId, { height = 420 } = {}) {
    await page.evaluate(({ targetMessageId, nextHeight }) => {
        const chat = document.querySelector('#chat');
        const message = chat.querySelector(`.mes[mesid="${targetMessageId}"]`);
        const messageText = message?.querySelector('.mes_text');

        if (!(messageText instanceof HTMLElement)) {
            throw new Error(`Could not find message text for message ${targetMessageId}.`);
        }

        const lateMedia = document.createElement('div');
        lateMedia.className = 'issue-167-late-media';
        lateMedia.style.height = `${nextHeight}px`;
        lateMedia.style.margin = '8px 0';
        lateMedia.style.width = '100%';

        messageText.prepend(lateMedia);
    }, { targetMessageId: String(messageId), nextHeight: height });
    await waitForAnimationFrames(page, 10);
}
/** WebKit reports caught fetch cancellations as page errors during navigation. */
export function trackNavigationErrors(page) {
    const errors = [];
    let navigating = false;
    page.on('pageerror', error => {
        const message = error.stack || error.message;
        const cancelledHistoryFetch = /Fetch API cannot load .* due to access control checks\./.test(message)
            && /Neconyan-Time-Machine\/src\/(?:store|api)\.js/.test(message);
        const cancelledChatListFetch = /Fetch API cannot load .*\/api\/characters\/chats due to access control checks\./.test(message)
            && /fetchCharacterChatFiles.*neconyan-tabs\.js/.test(message);
        const cancelledVoicesFetch = /Fetch API cannot load .*\/api\/boxes-and-kitties\/voices\?campaign=\w+ due to access control checks\./.test(message)
            && /call.*boxes-and-kitties\/audio\/voice\.js/.test(message);
        if (!navigating || !(cancelledHistoryFetch || cancelledChatListFetch || cancelledVoicesFetch)) errors.push(message);
    });
    return {
        errors,
        async navigate(action) {
            navigating = true;
            try { return await action(); } finally { navigating = false; }
        },
    };
}
