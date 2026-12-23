/* global document, window, innerWidth, getComputedStyle */
// Layout rules for the Story Studio header, side panes and passage tools on phones and desktops.
import { expect, test } from '@playwright/test';
import { acknowledgeSettingsSave, isScopedSettingsRead, openQuietChatForSmoke, waitForAnimationFrames } from './chat-scroll-regression-helpers.js';
import { finishStoryEntry, openConnection, openStoryManuscript } from './story-mode-e2e-helpers.js';

test.use({ serviceWorkers: 'block' });
test.setTimeout(120000);

const draft = 'Meet me at the harbour';
const passages = ['Mara waited by the rail.', 'Which boat is ours?', 'The one with the lantern.'];
const home = '#neconyan-home-host';
/** Opens a side pane unless it is open already. */
async function openPane(page, side) {
    const pane = page.locator(`#sbstory-${side}`);
    if (!await pane.isVisible()) await page.locator(`#sbstory-${side}-toggle`).click();
    await expect(pane).toBeVisible();
}

const studioRoots = '#sbstory-studio-header, #sbstory-binder, #sbstory-inspector, [data-sbstory-resize], #sbstory-scrim';

async function openNavigationChat(page) {
    await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));
    await openQuietChatForSmoke(page);
    await page.addStyleTag({ content: '#toast-container, #nn-update-toast { display: none !important; }' });
    await page.evaluate(async texts => {
        const getContext = window.SillyTavern.getContext;
        window.storySaves = { chat: 0, metadata: 0 };
        window.SillyTavern.getContext = () => ({
            ...getContext(),
            saveChat: async () => { window.storySaves.chat++; return true; },
            saveMetadata: async () => { window.storySaves.metadata++; return true; },
        });
        await window.NeconyanShell.activateMode('roleplay');
        const context = window.SillyTavern.getContext();
        context.chat.splice(0);
        document.querySelector('#chat').replaceChildren();
        for (const [index, mes] of texts.entries()) {
            context.chat.push({ name: index === 1 ? 'You' : 'Miso', is_user: index === 1,
                is_system: false, send_date: Date.now(), mes, extra: {} });
        }
        await context.printMessages();
    }, passages);
    await page.locator('#send_textarea').fill(draft);
}

async function settleNavigation(page) {
    await waitForAnimationFrames(page);
    await page.evaluate(async () => {
        const surfaces = document.querySelectorAll('#chat, #neconyan-home-host, #neconyan-workspace-rail, .sbstory-float');
        const animations = [...surfaces].flatMap(node => node.getAnimations())
            .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime));
        await Promise.allSettled(animations.map(animation => animation.finished));
    });
    await waitForAnimationFrames(page);
}

async function workspaceRail(page) {
    const rail = page.locator('#neconyan-workspace-rail');
    if (page.viewportSize().width < 769 && await rail.getAttribute('aria-hidden') !== 'false') {
        await page.locator('#sb-hamburger').tap();
        await expect(rail).toHaveAttribute('aria-hidden', 'false');
        await expect(rail).toHaveJSProperty('inert', false);
    }
    return rail;
}

async function navigateRail(page, destination) {
    const rail = await workspaceRail(page);
    if (destination === 'home') {
        await rail.locator('[data-neconyan-route="home"]').click();
        await expect(page.locator(home)).toBeVisible();
    } else {
        await rail.locator('[data-neconyan-chat-mode="' + destination + '"]').click();
        await expect(page.locator('body')).toHaveAttribute('data-neconyan-chat-mode', destination);
        await expect(page.locator(home)).toBeHidden();
        if (destination === 'story') {
            await finishStoryEntry(page);
        }
    }
    await settleNavigation(page);
}

async function expectHiddenStudio(page) {
    const roots = page.locator(studioRoots);
    await expect(roots).toHaveCount(6);
    expect(await roots.evaluateAll(nodes => nodes.filter(node => !node.hidden || node.getClientRects().length)
        .map(node => node.id || node.dataset.sbstoryResize))).toEqual([]);
}

async function boxes(page, selectors) {
    const result = {};
    for (const selector of selectors) {
        const box = await page.locator(selector).boundingBox();
        expect(box, selector).toBeTruthy();
        expect(box.width, selector).toBeGreaterThan(0);
        expect(box.height, selector).toBeGreaterThan(0);
        result[selector] = box;
    }
    return result;
}

function expectMatchingBoxes(actual, expected) {
    for (const [selector, box] of Object.entries(expected)) {
        for (const [axis, value] of Object.entries(box)) {
            expect(Math.abs(actual[selector][axis] - value), selector + ' ' + axis).toBeLessThanOrEqual(1);
        }
    }
}

// Twelve recent chats make List Home taller than the screen on a phone and a desktop, as on a long-lived account.
async function mockTwelveRecentChats(page) {
    const avatar = await page.evaluate(() => window.SillyTavern.getContext().characters.find(character =>
        /^miso-/.test(character?.data?.extensions?.neconyan_assistant?.id ?? ''))?.avatar);
    expect(avatar).toBeTruthy();
    const recents = Array.from({ length: 12 }, (_, index) => ({
        avatar, file_name: `Home scroll ${index + 1}.jsonl`, chat_items: 2, file_size: '1 KB', mes: 'Home scroll fixture',
        last_mes: new Date(Date.UTC(2026, 11, 11, 12, index)).toISOString(),
    }));
    await page.route('**/api/chats/recent', route => route.fulfill({ json: recents }));
}

const scrollTop = host => host.evaluate(node => node.scrollTop);
// Pressing a control the way the viewport allows. Playwright scrolls it into view first, as a reader would reach it.
const press = (phone, control) => phone ? control.tap() : control.click();

const layout = page => page.evaluate(() => window.localStorage.getItem('sbstory-studio-layout'));
const chatContents = page => page.evaluate(() => window.SillyTavern.getContext().chat.map(message => message.mes));
const alternateViewport = phone => phone ? { width: 1280, height: 900 } : { width: 850, height: 850 };

async function measureHome(page) {
    await expect(page.locator(home + ' [data-welcome-panel-mode-target="list"]')).toHaveAttribute('aria-pressed', 'true');
    const bounds = await boxes(page, ['#sheld', home, '#welcome-recent-chat-list', '.neconyan-home-layout-bar']);
    const paint = await page.locator('#sheld').evaluate(node => {
        const style = getComputedStyle(node);
        return [style.backgroundColor, style.backgroundImage];
    });
    expect(Math.abs(bounds[home].width - bounds['#sheld'].width)).toBeLessThanOrEqual(1);
    return { bounds, paint };
}

// Record target delivery and the final result after document-level key handlers have run.
async function sendFocusedKey(control, options) {
    await control.focus();
    await expect(control).toBeFocused();
    return control.evaluate((node, key) => {
        let delivered = false;
        const onKey = () => { delivered = true; };
        node.addEventListener('keydown', onKey);
        const event = new window.KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true });
        node.dispatchEvent(event);
        node.removeEventListener('keydown', onKey);
        return { delivered, prevented: event.defaultPrevented };
    }, options);
}

async function interceptRetry(page) {
    const retry = page.locator('#sbstory-retry');
    await retry.evaluate(button => {
        button.dataset.testClicks = '0';
        button.addEventListener('click', event => {
            event.stopImmediatePropagation();
            button.dataset.testClicks = String(Number(button.dataset.testClicks) + 1);
        }, { capture: true });
    });
    return retry;
}

// Listen at the actual target. An opening workspace may leave focus on the body.
async function pressAtFocus(page, key, code, control) {
    if (control) {
        await control.focus();
        await expect(control).toBeFocused();
    }
    const probe = await page.evaluateHandle(code => {
        const target = document.activeElement;
        let received;
        const record = event => { if (event.code === code && event.target === target) received = event; };
        target.addEventListener('keydown', record, true);
        return () => {
            target.removeEventListener('keydown', record, true);
            return { focus: target.id || target.tagName, delivered: Boolean(received), prevented: received?.defaultPrevented };
        };
    }, code);
    await page.keyboard.press(key);
    const result = await probe.evaluate(read => read());
    await probe.dispose();
    return result;
}

for (const width of [393, 1280]) {
    const phone = width === 393;
    test.describe(`Story Studio layout at ${width}px`, () => {
        test.use({ viewport: { width, height: phone ? 852 : 900 }, hasTouch: phone, isMobile: phone });

        test('hides Studio panes when returning to Roleplay', async ({ page }) => {
            await openNavigationChat(page);
            await settleNavigation(page);
            const viewport = page.viewportSize();
            const chatBoxes = ['#chat', '#send_textarea'];
            const normal = await boxes(page, chatBoxes);
            await navigateRail(page, 'story');
            const binder = page.locator('#sbstory-binder');
            const inspector = page.locator('#sbstory-inspector');
            const scrim = page.locator('#sbstory-scrim');
            const workshop = page.locator('#sbstory-tab-workshop');
            if (phone) {
                await page.locator('#sbstory-binder-toggle').tap();
                await expect(scrim).toBeVisible();
            } else {
                // On desktop both panes start open beside the manuscript.
                await expect(binder).toBeVisible();
                await expect(inspector).toBeVisible();
                await workshop.click();
                await expect(workshop).toHaveAttribute('aria-selected', 'true');
            }
            await expect(binder).toBeVisible();
            const savedLayout = await layout(page);
            await navigateRail(page, 'roleplay');

            const checkInactive = async () => {
                await expectHiddenStudio(page);
                await expect(page.locator('#sbstory-bar')).toBeHidden();
                await expect(page.locator('#sbstory-prewrite-tray')).toBeHidden();
                expect(await page.locator('body').evaluate(body => [
                    ...[...body.classList].filter(name => name.startsWith('sbstory')),
                    ...Object.keys(body.dataset).filter(name => name.startsWith('sbstory')),
                ])).toEqual([]);
                expect(await layout(page)).toBe(savedLayout);
            };
            await checkInactive();
            expectMatchingBoxes(await boxes(page, chatBoxes), normal);
            expect(await chatContents(page)).toEqual(passages);
            await expect(page.locator('#chat .mes_text')).toHaveText(passages);
            const composer = page.locator('#send_textarea');
            await expect(composer).toHaveValue(draft);
            if (phone) await composer.tap(); else await composer.click();
            await expect(composer).toBeFocused();
            await page.keyboard.press('End');
            await page.keyboard.type(' at noon');
            await expect(composer).toHaveValue(draft + ' at noon');

            for (const size of [alternateViewport(phone), viewport]) {
                await page.setViewportSize(size);
                await waitForAnimationFrames(page);
                await checkInactive();
            }
            await navigateRail(page, 'story');
            await expect(binder).toBeVisible();
            if (phone) {
                await expect(scrim).toBeVisible();
                const point = await scrim.evaluate(node => {
                    const box = node.getBoundingClientRect();
                    const headerBottom = document.querySelector('#sbstory-studio-header').getBoundingClientRect().bottom;
                    const binderTop = document.querySelector('#sbstory-binder').getBoundingClientRect().top;
                    const x = box.left + box.width / 2;
                    const y = (headerBottom + binderTop) / 2;
                    return { position: { x: x - box.left, y: y - box.top }, onScrim: document.elementFromPoint(x, y) === node };
                });
                expect(point.onScrim).toBe(true);
                await scrim.tap({ position: point.position });
                await expect(binder).toBeHidden();
                await expect(scrim).toBeHidden();
            } else {
                await expect(inspector).toBeVisible();
                await expect(workshop).toHaveAttribute('aria-selected', 'true');
            }
            const trigger = phone ? page.locator('#sbstory-more-button') : page.locator('.sbstory-route-trigger:visible').first();
            const picker = page.locator('.sbstory-route');
            await openConnection(page, phone);
            await expect(picker).toBeVisible();
            expect(await page.evaluate(() => window.NeconyanShell.activateMode('roleplay'))).toBe(true);
            await expect(picker).toBeHidden();
            await navigateRail(page, 'story');
            await expect(trigger).toHaveAttribute('aria-expanded', 'false');
            await openConnection(page, phone);
            await expect(picker).toBeVisible();
        });

        test('yields Story keys to foreground panels', async ({ page }) => {
            await openNavigationChat(page);
            await navigateRail(page, 'story');
            const composer = page.locator('#send_textarea');
            const body = page.locator('body');
            const retry = await interceptRetry(page);
            const submissions = [];
            page.on('request', request => {
                const path = new URL(request.url()).pathname;
                if (request.method() === 'POST' && /\/(?:generate|jobs\/submit|scratchpad\/send)$/.test(path)) submissions.push(path);
            });
            const checkRetry = async (label, expectedIncrement, control) => {
                const before = Number(await retry.getAttribute('data-test-clicks'));
                const key = await pressAtFocus(page, 'Alt+r', 'KeyR', control);
                const after = Number(await retry.getAttribute('data-test-clicks'));
                const detail = label + ' focused ' + key.focus + ', Retry count ' + before + ' → ' + after;
                test.info().annotations.push({ type: 'Keyboard focus', description: detail });
                expect(after - before, detail).toBe(expectedIncrement);
                if (!expectedIncrement) expect(key.delivered, detail).toBe(true);
                await expect(body).toHaveClass(/\bsbstory\b/);
            };
            const chooseRoute = async name => (await workspaceRail(page)).locator('[data-neconyan-route="' + name + '"]').click();
            const blurToBody = async control => {
                await control.blur();
                await expect(body).toBeFocused();
            };

            await expect(page.locator('.sbstory-float:not([hidden])')).toHaveCount(0);
            await checkRetry('Story composer', 1, composer);
            await blurToBody(composer);
            await checkRetry('Story body', 1);

            const settings = page.locator('#user-settings-block');
            const settingsTab = settings.locator('.sb-settings-tab-btn:visible').first();
            await chooseRoute('settings');
            await expect(settings).toHaveClass(/openDrawer/);
            await expect(settingsTab).toBeVisible();
            await checkRetry('Opening Settings', 0);
            await checkRetry('Settings tab', 0, settingsTab);
            await page.keyboard.press('Escape');
            await expect(settings).toBeHidden();

            const notes = page.locator('#neconyan-notes');
            const notesClose = notes.locator('.notes-close');
            const gate = Promise.withResolvers();
            const started = Promise.withResolvers();
            await page.route('**/api/notebooks/list', async route => {
                started.resolve();
                await gate.promise;
                await route.continue();
            }, { times: 1 });
            try {
                await chooseRoute('notes');
                await expect(notes).toBeVisible();
                await started.promise;
                expect(await notes.getAttribute('data-layout') || '').toBe('');
                await checkRetry('Opening Notebooks with list pending', 0);
            } finally {
                gate.resolve();
            }
            await expect(notes).toHaveAttribute('data-layout', phone ? 'phone' : 'full');
            await checkRetry('Notebooks control', 0, notesClose);
            await blurToBody(notesClose);
            await checkRetry('Full-width Notebooks with body focus', 0);
            await notesClose.click();
            await expect(notes).toBeHidden();

            const scratchpad = page.locator('#neconyan-scratchpad');
            const back = scratchpad.getByRole('button', { name: 'Back to chat', exact: true });
            await chooseRoute('scratchpad');
            await expect(back).toBeVisible();
            if (!phone && await scratchpad.getAttribute('data-layout') !== 'beside') {
                await scratchpad.locator('.scratchpad-layout-toggle').click();
            }
            await expect(scratchpad).toHaveAttribute('data-layout', phone ? 'phone' : 'beside');
            await checkRetry('Scratchpad control', 0, back);
            if (!phone) {
                await checkRetry('Story beside Scratchpad', 1, composer);
                await checkRetry('Back in Scratchpad', 0, back);
            }
            await back.click();
            await expect(scratchpad).toBeHidden();
            await checkRetry('Story after Back to chat', 1, composer);

            if (!phone) {
                const passage = page.locator('#chat > .mes').nth(1);
                await passage.hover();
                await passage.locator('.extraMesButtonsHint').click();
                const menu = passage.locator('.extraMesButtons');
                await expect(menu).toBeVisible();
                await checkRetry('Host message actions', 0, menu.locator('.mes_save_note'));
                await page.keyboard.press('Escape');
                await expect(menu).toBeHidden();
            }

            // Keep the drawer opener identical for the ordinary Escape and the one over Connection.
            const openSettings = async () => {
                await composer.focus();
                await page.evaluate(() => window.NeconyanShell.openTab('right', 'settings'));
                await expect(settingsTab).toBeVisible();
            };
            const closeSettings = async () => {
                const key = await pressAtFocus(page, 'Escape', 'Escape', settingsTab);
                expect(key.delivered, 'Escape reached the Settings control').toBe(true);
                await expect(settings).toBeHidden();
                await waitForAnimationFrames(page);
                const restored = await page.evaluate(() => document.activeElement.id || document.activeElement.tagName);
                return { key, restored };
            };
            await openSettings();
            const ordinaryEscape = await closeSettings();
            const connection = page.locator('.sbstory-route');
            await openConnection(page, phone);
            await expect(connection).toBeVisible();
            await openSettings();
            await expect(connection).toHaveJSProperty('hidden', false);
            expect(await closeSettings()).toEqual(ordinaryEscape);
            await expect(connection).toBeVisible();
            const connectionControl = connection.locator('button:visible:enabled, select:visible:enabled').first();
            await connectionControl.focus();
            await expect(connectionControl).toBeFocused();
            await page.keyboard.press('Escape');
            await expect(connection).toBeHidden();

            if (!phone) {
                await expect(settings).toBeHidden();
                const railSettings = (await workspaceRail(page)).locator('[data-neconyan-route="settings"]');
                for (const [trigger, tool] of [
                    ['.sbstory-route-trigger:visible', '.sbstory-route'],
                    ['#sbstory-paper-toggle', '#sbstory-paper-popover'],
                ]) {
                    await railSettings.focus();
                    await expect(railSettings).toBeFocused();
                    await page.locator(trigger).first().click();
                    const surface = page.locator(tool);
                    await expect(surface).toBeVisible();
                    const focus = await page.evaluate(() => {
                        const node = document.activeElement;
                        return node.id || node.dataset.neconyanRoute || node.getAttribute('aria-label') || node.className || node.tagName;
                    });
                    const detail = trigger + ' opened with focus on ' + focus;
                    test.info().annotations.push({ type: 'Keyboard focus', description: detail });
                    await page.keyboard.press('Escape');
                    await expect(surface, detail).toBeHidden();
                }
            }

            await expect(composer).toHaveValue(draft);
            expect(await chatContents(page)).toEqual(passages);
            expect(submissions).toEqual([]);
        });

        test('hides Studio panes on direct exits to Conversation and Meower', async ({ page }) => {
            await openNavigationChat(page);
            for (const [mode, surface] of [['conversation', '#sb_conversation_stage'], ['meower', '.sbtw-shell']]) {
                await navigateRail(page, 'story');
                const binder = page.locator('#sbstory-binder');
                await openPane(page, 'binder');
                await expect(binder).toBeVisible();
                await navigateRail(page, mode);
                await expect(page.locator(surface)).toBeVisible();
                await expect(page.locator('body')).not.toHaveClass(/\bsbstory\b/);
                await expectHiddenStudio(page);
            }
        });

        test('keeps Home full width over Story Mode', async ({ page }) => {
            await page.route('**/api/settings/get', async route => {
                if (isScopedSettingsRead(route.request())) return route.continue();
                const response = await route.fetch();
                const envelope = await response.json();
                if (typeof envelope.settings !== 'string') return route.fulfill({ response });
                const settings = JSON.parse(envelope.settings);
                settings.accountStorage = { ...settings.accountStorage, WelcomePage_PanelMode: 'list' };
                await route.fulfill({ response, json: { ...envelope, settings: JSON.stringify(settings) } });
            });
            await openNavigationChat(page);
            const viewport = page.viewportSize();
            const list = page.locator(home + ' [data-welcome-panel-mode-target="list"]');
            const full = page.locator(home + ' [data-welcome-panel-mode-target="full"]');
            const header = page.locator('#sbstory-studio-header');
            const escape = { key: 'Escape', code: 'Escape' };
            const retryKey = { key: 'r', code: 'KeyR', altKey: true };
            await navigateRail(page, 'home');
            const ordinary = await measureHome(page);
            const ordinaryEscape = await sendFocusedKey(list, escape);
            expect(ordinaryEscape.delivered).toBe(true);

            // Full Home has a distinct Resume button. List-only Home resumes via the active rail mode.
            if (phone) await full.tap(); else await full.click();
            await expect(full).toHaveAttribute('aria-pressed', 'true');
            await navigateRail(page, 'story');
            await navigateRail(page, 'home');
            const resume = page.getByRole('button', { name: 'Continue your chat' });
            if (phone) await resume.tap(); else await resume.click();
            await expect(header).toBeVisible();
            await navigateRail(page, 'home');
            if (phone) await list.tap(); else await list.click();
            await expect(list).toHaveAttribute('aria-pressed', 'true');
            await navigateRail(page, 'story');
            const binder = page.locator('#sbstory-binder');
            await openPane(page, 'binder');
            await expect(binder).toBeVisible();
            const savedLayout = await layout(page);
            const composer = page.locator('#send_textarea');
            const retry = await interceptRetry(page);
            await expect(page.locator('.sbstory-float:not([hidden])')).toHaveCount(0);
            await sendFocusedKey(page.locator('#sbstory-binder-toggle'), retryKey);
            await expect(retry).toHaveAttribute('data-test-clicks', '1');
            await retry.evaluate(button => { button.dataset.testClicks = '0'; });

            expect(await page.evaluate(async () => (await import('/script.js')).flushPendingChatSavesForNavigation())).toBe(true);
            const chatState = () => page.evaluate(() => {
                const { chatId, characterId, groupId, chatMetadata } = window.SillyTavern.getContext();
                return { chatId, characterId, groupId, chatMetadata, saves: window.storySaves };
            });
            const before = await chatState();
            expect(String(before.chatId ?? '').trim()).not.toBe('');
            expect(String(before.groupId ?? before.characterId ?? '').trim()).not.toBe('');
            const writes = [];
            const onRequest = request => {
                const path = new URL(request.url()).pathname;
                if (request.method() === 'POST' && /\/api\/(?:chats\/(?:group\/)?save|story-studio\/state\/(?:save|clone)|jobs\/submit|[^?]*\/generate|scratchpad\/send)$/.test(path)) writes.push(path);
            };
            page.on('request', onRequest);
            await navigateRail(page, 'home');
            const direct = await measureHome(page);
            expectMatchingBoxes(direct.bounds, ordinary.bounds);
            expect(direct.paint).toEqual(ordinary.paint);
            expect(await sendFocusedKey(list, retryKey)).toEqual({ delivered: true, prevented: false });
            await expect(retry).toHaveAttribute('data-test-clicks', '0');
            for (const size of [alternateViewport(phone), viewport]) {
                await page.setViewportSize(size);
                await waitForAnimationFrames(page);
                expect(await layout(page)).toBe(savedLayout);
            }
            await navigateRail(page, 'story');
            await expect(header).toBeVisible();
            await expect(binder).toBeVisible();
            expect(await chatState()).toEqual(before);
            if (phone) await page.locator('#sbstory-binder-toggle').tap();

            // No outside pointer press between opening Connection and sending Escape to Home.
            await openConnection(page, phone);
            await expect(page.locator('.sbstory-route')).toBeVisible();
            await page.evaluate(() => window.NeconyanShell.showHome());
            await expect(list).toBeVisible();
            await settleNavigation(page);
            expect(await sendFocusedKey(list, escape)).toEqual(ordinaryEscape);
            await expect(page.locator('.sbstory-float:visible')).toHaveCount(0);
            expect(await page.locator('.sbstory-float :is(button, input, select, textarea, a[href], [tabindex])').evaluateAll(nodes => {
                for (const node of nodes) {
                    node.focus({ preventScroll: true });
                    if (document.activeElement === node) return false;
                }
                return true;
            })).toBe(true);
            await navigateRail(page, 'story');
            await expect(header).toBeVisible();
            await expect(composer).toHaveValue(draft);
            expect(await chatContents(page)).toEqual(passages);
            expect(await chatState()).toEqual(before);
            expect(writes).toEqual([]);
            page.off('request', onRequest);

            await navigateRail(page, 'roleplay');
            await navigateRail(page, 'home');
            const viaRoleplay = await measureHome(page);
            expectMatchingBoxes(viaRoleplay.bounds, ordinary.bounds);
            expect(viaRoleplay.paint).toEqual(ordinary.paint);
        });

        test('starts List Home at its top after leaving Full Home', async ({ page }) => {
            await openNavigationChat(page);
            await mockTwelveRecentChats(page);
            const host = page.locator(home);
            const list = page.locator(home + ' [data-welcome-panel-mode-target="list"]');
            const full = page.locator(home + ' [data-welcome-panel-mode-target="full"]');
            const bar = page.locator(home + ' .neconyan-home-layout-bar');
            await navigateRail(page, 'home');
            // Conversation Mode chats left by earlier suites on the shared account also list here.
            await expect(page.locator('#welcome-recent-chat-list .recentChat[data-file^="Home scroll "]')).toHaveCount(12);
            if (await full.getAttribute('aria-pressed') !== 'true') await press(phone, full);
            await expect(full).toHaveAttribute('aria-pressed', 'true');

            // Full Home keeps its layout bar below the hero, so reaching the bar scrolls the hero out of view.
            await bar.scrollIntoViewIfNeeded();
            expect(await scrollTop(host), 'Full Home is scrolled to its layout bar').toBeGreaterThan(0);
            await press(phone, list);
            await expect(list).toHaveAttribute('aria-pressed', 'true');
            expect(await scrollTop(host), 'List Home starts at its top').toBe(0);
            const recentBox = await page.locator('#welcome-recent-chat-list').boundingBox();
            expect(recentBox.y, 'the recent chats are not scrolled out of view').toBeGreaterThanOrEqual((await host.boundingBox()).y - 1);
        });

        test('keeps tools in reach without covering the title, the panes or the prose', async ({ page }) => {
            await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));
            await openQuietChatForSmoke(page);
            const skip = page.locator('[data-tour-coach-skip]');
            if (await skip.isVisible()) await skip.click();
            await page.evaluate(async () => {
                const getContext = window.SillyTavern.getContext;
                window.SillyTavern.getContext = () => ({ ...getContext(), saveMetadata: async () => true });
                await window.NeconyanShell.activateMode('roleplay');
                const context = window.SillyTavern.getContext();
                context.chat.splice(0);
                document.querySelector('#chat').replaceChildren();
                const paragraphs = [
                    'The lamp was still turning when the boat came in. Mara waited by the rail and counted the gulls.',
                    'She climbed the steps and knocked.',
                    'There was no answer, so she knocked again and listened to the echo inside the house.',
                    'Above her, someone began to wind the lamp.',
                ];
                for (const [index, mes] of paragraphs.entries()) {
                    context.chat.push({ name: index % 2 ? 'You' : 'Miso', is_user: index % 2 === 1,
                        is_system: false, send_date: Date.now(), mes, extra: {} });
                }
                await context.printMessages();
            });
            await openStoryManuscript(page, { timeout: 30000 });
            await expect(page.locator('body')).toHaveClass(/sbstory/);
            const rows = page.locator('#chat > .mes');
            await expect(rows).toHaveCount(4);

            // The header shows only what fits: every chip is a 44px target and the title keeps its width.
            const header = await page.evaluate(() => {
                const box = n => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right }; };
                const chips = [...document.querySelectorAll('.sbstory-header button')].filter(n => n.getBoundingClientRect().width > 0);
                const title = document.querySelector('.sbstory-title');
                const centre = document.querySelector('.sbstory-header-center');
                return {
                    centre: box(centre).width,
                    chips: chips.map(n => ({ id: n.id, ...box(n), name: n.getAttribute('aria-label') || n.title })),
                    title: { ...box(title), clipped: title.scrollWidth > title.clientWidth + 1 },
                    width: innerWidth,
                };
            });
            for (const chip of header.chips) {
                if (phone) {
                    expect(chip.height, `${chip.name} is tall enough to tap`).toBeGreaterThanOrEqual(44);
                    expect(chip.width, `${chip.name} is wide enough to tap`).toBeGreaterThanOrEqual(44);
                }
                expect(chip.x).toBeGreaterThanOrEqual(0);
                expect(chip.right).toBeLessThanOrEqual(header.width + 1);
            }
            expect(header.title.clipped, 'the character name is not cut short').toBe(false);
            const ids = header.chips.map(chip => chip.id);
            // Phones keep one pane toggle on each side and More; Connection and Paper & Type join them where there is room.
            if (phone) expect(ids).toEqual(['sbstory-binder-toggle', 'sbstory-inspector-toggle', 'sbstory-more-button']);
            else expect(ids).toEqual(expect.arrayContaining(['sbstory-binder-toggle', 'sbstory-paper-toggle', 'sbstory-inspector-toggle', 'sbstory-more-button']));
            for (const id of ['sbstory-prompts-button', 'sbstory-wizard-button', 'sbstory-export-button', 'sbstory-zen-toggle']) {
                expect(ids).not.toContain(id);
            }
            if (phone) expect(header.centre, 'the title keeps its room').toBeGreaterThanOrEqual(140);

            // The word count sits beside the title, not in the Story bar, and Export left the bar.
            const words = page.locator('#sbstory-studio-header #sbstory-words');
            await expect(words).toBeVisible();
            await expect(words.locator('.sbstory-words-num')).toHaveText(/^[1-9]\d*$/);
            await expect(page.locator('#sbstory-bar #sbstory-words, #sbstory-bar #sbstory-export')).toHaveCount(0);

            // The More menu stays inside the screen, with full-size rows on phones.
            const more = page.locator('#sbstory-more-button');
            await expect(more).toHaveAttribute('aria-expanded', 'false');
            if (phone) await more.tap();
            else await more.click();
            const menu = page.locator('#sbstory-studio-menu');
            await expect(menu).toBeVisible();
            await expect(more).toHaveAttribute('aria-expanded', 'true');
            const items = menu.locator('button');
            await expect(items).toHaveText([
                ...(phone ? ['Connection', 'Paper & Type'] : []),
                'Prompt Blocks', 'Story Wizard', 'Export', 'Clarify & Brief', 'Directions', 'Show chat tools', 'Zen Focus Mode', 'Settings',
            ]);
            const box = await menu.boundingBox();
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.y).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
            expect(box.y + box.height).toBeLessThanOrEqual(phone ? 852 : 900);
            if (phone) {
                for (const item of await items.all()) {
                    const itemBox = await item.boundingBox();
                    expect(itemBox.height).toBeGreaterThanOrEqual(44);
                }
            }
            await page.keyboard.press('Escape');
            await expect(menu).toBeHidden();
            await expect(more).toHaveAttribute('aria-expanded', 'false');

            // A closed prewrite tray takes no room above the text box.
            const tray = page.locator('#sbstory-prewrite-tray');
            await expect(tray).toBeHidden();
            if (phone) {
                // Paper & Type hangs from More, whose menu opened it, and hands the focus back there.
                await more.tap();
                await menu.locator('button', { hasText: 'Paper & Type' }).tap();
                const paper = page.locator('#sbstory-paper-popover');
                await expect(paper).toBeVisible();
                const paperBox = await paper.boundingBox();
                expect(paperBox.x).toBeGreaterThanOrEqual(0);
                expect(paperBox.x + paperBox.width).toBeLessThanOrEqual(width + 1);
                await page.keyboard.press('Escape');
                await expect(paper).toBeHidden();
                await expect(more).toBeFocused();

                const bar = page.locator('#sbstory-bar');
                const gap = await page.evaluate(() => {
                    const tray = document.querySelector('#sbstory-prewrite-tray');
                    const bar = document.querySelector('#sbstory-bar');
                    const above = bar.getBoundingClientRect().top - tray.getBoundingClientRect().bottom;
                    return { above, trayHeight: tray.getBoundingClientRect().height };
                });
                expect(gap.trayHeight).toBe(0);

                // The menu opens the tray with the Clarify & Brief section, and the tray keeps 44px toggles.
                await more.tap();
                await menu.locator('button', { hasText: 'Clarify & Brief' }).tap();
                await expect(menu).toBeHidden();
                await expect(tray).toBeVisible();
                await expect(tray).toHaveAttribute('data-sbstory-prewrite-open', '');
                for (const toggle of await tray.locator('.sbstory-prewrite-toggle').all()) {
                    expect((await toggle.boundingBox()).height).toBeGreaterThanOrEqual(44);
                }
                await tray.locator('.sbstory-prewrite-toggle[aria-expanded="true"]').tap();
                await expect(tray).toBeHidden();
                await expect(bar).toBeInViewport();
            } else {
                // Clarify & Brief opens the tray from the menu here too.
                await more.click();
                await menu.locator('button', { hasText: 'Clarify & Brief' }).click();
                await expect(tray).toBeVisible();
                await tray.locator('.sbstory-prewrite-toggle[aria-expanded="true"]').click();
                await expect(tray).toBeHidden();

                await openPane(page, 'binder');
                await openPane(page, 'inspector');
                // Binder views and Inspector tabs each sit on one line without clipping.
                const rowsOnOneLine = await page.evaluate(() => {
                    const read = selector => [...document.querySelectorAll(selector)].map(n => {
                        const r = n.getBoundingClientRect();
                        return { label: n.textContent.trim(), top: Math.round(r.top), bottom: Math.round(r.bottom), right: r.right, clipped: n.scrollWidth > n.clientWidth + 1 };
                    });
                    return { views: read('.sbstory-binder-view'), tabs: read('.sbstory-tab') };
                });
                // Wider panes must not squeeze the manuscript the writer is working in.
                const manuscriptWidth = await page.evaluate(() => Math.round(document.querySelector('#chat').getBoundingClientRect().width));
                expect(manuscriptWidth, 'the manuscript keeps its room').toBeGreaterThanOrEqual(480);
                expect(rowsOnOneLine.views.map(view => view.label)).toEqual(['Outline', 'Timelines', expect.stringContaining('Archive')]);
                expect(rowsOnOneLine.tabs.map(tab => tab.label)).toEqual(['Codex', 'Ideas', 'Workshop', 'Librarian', 'Prompts & Debug']);
                for (const group of Object.values(rowsOnOneLine)) {
                    expect(new Set(group.map(item => item.top)).size, 'every item shares one row').toBe(1);
                    for (const item of group) {
                        expect(item.clipped, `${item.label} is not cut short`).toBe(false);
                    }
                }
            }

            // Passage tools never sit on top of prose: they rest below the last line on hover and on tap.
            const passage = rows.nth(1);
            const text = passage.locator('.mes_text');
            await passage.scrollIntoViewIfNeeded();
            const before = await passage.evaluate(node => Math.round(node.getBoundingClientRect().height));
            const textBox = await text.boundingBox();
            if (phone) {
                // A tap opens the passage editor, and closing it brings the tools back.
                await page.touchscreen.tap(textBox.x + 20, textBox.y + 8);
                await expect(passage.locator('.edit_textarea')).toBeVisible();
                await passage.locator('.mes_edit_cancel').tap();
                await expect(passage.locator('.edit_textarea')).toHaveCount(0);
            } else await passage.hover();
            const bar = passage.locator('.sbstory-passage-bar');
            await expect(bar).toBeVisible();
            await expect.poll(() => bar.evaluate(node => getComputedStyle(node).opacity)).toBe('1');
            const covered = await passage.evaluate(node => {
                const range = document.createRange();
                range.selectNodeContents(node.querySelector('.mes_text'));
                const lines = [...range.getClientRects()].filter(r => r.width > 1 && r.height > 1);
                const bar = node.querySelector('.sbstory-passage-bar').getBoundingClientRect();
                const hits = lines.filter(line => document.elementFromPoint(line.right - 2, line.bottom - 3));
                return {
                    overlaps: lines.filter(line => line.x < bar.right && bar.x < line.right && line.y < bar.bottom && bar.y < line.bottom).length,
                    coveredEnds: hits.filter(hit => hit?.closest?.('.sbstory-passage-bar')).length,
                    below: bar.top >= lines.at(-1).bottom,
                    height: Math.round(node.getBoundingClientRect().height),
                };
            });
            expect(covered.overlaps, 'the bar crosses no text line').toBe(0);
            expect(covered.coveredEnds, 'the end of every line stays readable').toBe(0);
            expect(covered.below, 'the bar rests below the last line').toBe(true);
            if (phone) {
                // Phones have no hover, so the tapped passage gains the bar in flow below its text.
                await expect(bar).toHaveCSS('position', 'static');
                expect(covered.height).toBeGreaterThan(before);
            } else {
                // Desktops reserve the strip in advance, so hovering moves nothing.
                await expect(bar).toHaveCSS('position', 'absolute');
                expect(covered.height, 'showing the bar moves nothing').toBe(before);

                // The host's More / Delete / Copy panel shares that strip with the bar and covers neither.
                const controls = passage.locator('.mes_buttons');
                await expect.poll(() => controls.evaluate(node => getComputedStyle(node).opacity)).toBe('1');
                const strip = await passage.evaluate(node => {
                    const range = document.createRange();
                    range.selectNodeContents(node.querySelector('.mes_text'));
                    const lines = [...range.getClientRects()].filter(r => r.width > 1 && r.height > 1);
                    const panel = node.querySelector('.mes_buttons').getBoundingClientRect();
                    const bar = node.querySelector('.sbstory-passage-bar').getBoundingClientRect();
                    const meets = (a, b) => a.x < b.right && b.x < a.right && a.y < b.bottom && b.y < a.bottom;
                    return { overText: lines.filter(line => meets(line, panel)).length, overBar: meets(panel, bar), below: panel.top >= lines.at(-1).bottom };
                });
                expect(strip.overText, 'message controls cross no text line').toBe(0);
                expect(strip.overBar, 'message controls sit beside the passage bar').toBe(false);
                expect(strip.below, 'message controls rest below the last line').toBe(true);

                // More opens its list over the passages below, painted above their text.
                await passage.locator('.extraMesButtonsHint').click();
                const list = passage.locator('.extraMesButtons');
                await expect(list).toBeVisible();
                const listTop = await list.evaluate(node => {
                    const box = node.getBoundingClientRect();
                    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + Math.min(box.height - 4, 60));
                    return { onTop: node.contains(hit), opensDown: box.top >= node.closest('.mes').querySelector('.mes_buttons').getBoundingClientRect().bottom };
                });
                expect(listTop.onTop, 'the More list paints above the next passage').toBe(true);
                expect(listTop.opensDown, 'the More list opens downwards').toBe(true);
                await page.keyboard.press('Escape');
            }
        });

        test('keeps + Beat clear of the swipe arrows on short and long passages', async ({ page }) => {
            await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));
            await openQuietChatForSmoke(page);
            const skip = page.locator('[data-tour-coach-skip]');
            if (await skip.isVisible()) await skip.click();
            await page.addStyleTag({ content: '#toast-container, #nn-update-toast { display: none !important; }' });
            const long = Array.from({ length: 4 }, (_, index) => `Paragraph ${index + 1}. The tide pulled at the pier while the lamp turned overhead, and every gull on the rail seemed to wait for the same thing she was.`).join('\n\n');
            // Chat Styles place the swipe arrows differently. Messenger and Tide pin them beside the
            // last line, where they used to sit on '+ Beat' on phones.
            const chatStyles = [[0, 'flatchat'], [8, 'nnchat-messenger'], [7, 'tidestyle']];
            for (const [style, styleClass] of chatStyles) {
                await page.locator('#chat_display').selectOption(String(style), { force: true });
                await expect(page.locator('body')).toHaveClass(new RegExp(`\\b${styleClass}\\b`));
                for (const [kind, last] of [['short', 'Above her, someone began to wind the lamp.'], ['long', long]]) {
                    await page.evaluate(async last => {
                        const getContext = window.SillyTavern.getContext;
                        window.SillyTavern.getContext = () => ({ ...getContext(), saveMetadata: async () => true });
                        await window.NeconyanShell.activateMode('roleplay');
                        const context = window.SillyTavern.getContext();
                        context.chat.splice(0);
                        document.querySelector('#chat').replaceChildren();
                        context.chat.push({ name: 'Miso', is_user: false, is_system: false, send_date: Date.now(), mes: 'The lamp was still turning when the boat came in.', extra: {} });
                        context.chat.push({ name: 'You', is_user: true, is_system: false, send_date: Date.now(), mes: 'She climbed the steps and knocked.', extra: {} });
                        context.chat.push({ name: 'Miso', is_user: false, is_system: false, send_date: Date.now(), mes: last, extra: {},
                            swipe_id: 1, swipes: ['An earlier take.', last], swipe_info: [{}, {}] });
                        await context.printMessages();
                    }, last);
                    await openStoryManuscript(page, { timeout: 30000 });
                    const message = page.locator('#chat .last_mes');
                    const add = message.locator(':scope > .sbstory-beat-add');
                    await expect(add).toBeVisible();
                    await expect(message.locator('.swipe_left')).toBeVisible();
                    await expect(message.locator('.swipe_right')).toBeVisible();
                    await message.scrollIntoViewIfNeeded();
                    // Tide bubbles make a long passage taller than the chat, so bring the button itself into view.
                    await add.scrollIntoViewIfNeeded();

                    const layout = await message.evaluate(node => {
                        const box = element => element.getBoundingClientRect();
                        const add = box(node.querySelector(':scope > .sbstory-beat-add'));
                        const gap = (a, b) => Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);
                        const centre = document.elementFromPoint(add.left + add.width / 2, add.top + add.height / 2);
                        return {
                            height: add.height,
                            tappable: Boolean(centre?.closest('.sbstory-beat-add')),
                            arrows: ['.swipe_left', '.swipe_right', '.swipeRightBlock', '.swipes-counter'].map(selector => ({ selector, clearance: gap(add, box(node.querySelector(selector))) })),
                        };
                    });
                    const detail = `Chat Style ${style}, ${kind} passage`;
                    for (const arrow of layout.arrows) {
                        expect(arrow.clearance, `${detail}: + Beat stays clear of ${arrow.selector}`).toBeGreaterThanOrEqual(8);
                    }
                    expect(layout.tappable, `${detail}: + Beat is not covered by a swipe arrow`).toBe(true);
                    if (phone) expect(layout.height, `${detail}: + Beat is tall enough to tap`).toBeGreaterThanOrEqual(44);
                    if (kind === 'long' && process.env.STORY_STUDIO_SCREENSHOT_DIR) {
                        await page.screenshot({ path: `${process.env.STORY_STUDIO_SCREENSHOT_DIR}/beat-swipe-fix-${style}-${phone ? 'phone' : 'desktop'}.png` });
                    }
                }
            }
            // This page acknowledges settings saves without writing them, so the styles above stay local.
            await page.locator('#chat_display').selectOption('0', { force: true });
        });

        test('keeps desktop panes open by default and separates phone sheets', async ({ page }) => {
            await openNavigationChat(page);
            await page.evaluate(() => window.localStorage.removeItem('sbstory-studio-layout'));
            await openStoryManuscript(page);

            const binder = page.locator('#sbstory-binder');
            const inspector = page.locator('#sbstory-inspector');
            const binderToggle = page.locator('#sbstory-binder-toggle');
            const inspectorToggle = page.locator('#sbstory-inspector-toggle');
            const readLayout = () => page.evaluate(() => JSON.parse(window.localStorage.getItem('sbstory-studio-layout') || '{}'));

            if (phone) {
                await expect(binder).toBeHidden();
                await expect(inspector).toBeHidden();
                await expect(binderToggle).toHaveAttribute('aria-expanded', 'false');
                await expect(inspectorToggle).toHaveAttribute('aria-expanded', 'false');

                await inspectorToggle.click();
                await expect(inspector).toBeVisible();
                await page.locator('[data-sbstory-close="inspector"]').click();
                await expect(inspector).toBeHidden();
                expect((await readLayout()).inspector ?? null).toBeNull();

                // Widening after closing a phone sheet must not hide the desktop pane.
                await page.setViewportSize({ width: 1280, height: 900 });
                await expect(binder).toBeVisible();
                await expect(inspector).toBeVisible();
                await expect(binderToggle).toHaveAttribute('aria-expanded', 'true');
                await expect(inspectorToggle).toHaveAttribute('aria-expanded', 'true');

                // Narrowing back never opens a sheet over the prose by itself.
                await page.setViewportSize({ width: 393, height: 852 });
                await expect(binder).toBeHidden();
                await expect(inspector).toBeHidden();
                expect((await readLayout()).binder ?? null).toBeNull();
                expect((await readLayout()).inspector ?? null).toBeNull();
                return;
            }

            // Fresh desktop view starts with both panes open without writing defaults.
            await expect(binder).toBeVisible();
            await expect(inspector).toBeVisible();
            await expect(binderToggle).toHaveAttribute('aria-expanded', 'true');
            await expect(inspectorToggle).toHaveAttribute('aria-expanded', 'true');
            expect((await readLayout()).binder ?? null).toBeNull();
            expect((await readLayout()).inspector ?? null).toBeNull();

            // Check no horizontal page overflow at 1280, 1150, and 1100 with both panes open.
            for (const narrow of [1280, 1150, 1100]) {
                await page.setViewportSize({ width: narrow, height: 900 });
                await expect(binder).toBeVisible();
                await expect(inspector).toBeVisible();
                const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
                expect(overflow, `page overflow at ${narrow}px`).toBeLessThanOrEqual(0);
            }
            await page.setViewportSize({ width: 1280, height: 900 });

            // Closing Outline with X hides only Outline and remembers that choice.
            await page.locator('[data-sbstory-close="binder"]').click();
            await expect(binder).toBeHidden();
            await expect(inspector).toBeVisible();
            await expect(binderToggle).toHaveAttribute('aria-expanded', 'false');
            await expect(inspectorToggle).toHaveAttribute('aria-expanded', 'true');
            expect((await readLayout()).binder).toBe('closed');
            expect((await readLayout()).inspector ?? null).toBeNull();

            // Switching modes and returning keeps the explicit choice.
            await navigateRail(page, 'roleplay');
            await navigateRail(page, 'story');
            await expect(binder).toBeHidden();
            await expect(inspector).toBeVisible();

            // Reloading keeps the explicit choice.
            await page.reload();
            await openNavigationChat(page);
            await openStoryManuscript(page);
            await expect(binder).toBeHidden();
            await expect(inspector).toBeVisible();

            // Reopening via the header toggle updates and saves the choice.
            await binderToggle.click();
            await expect(binder).toBeVisible();
            expect((await readLayout()).binder).toBe('open');

            // A saved 'closed' choice is still respected when the page loads narrow and then widens.
            await page.locator('[data-sbstory-close="inspector"]').click();
            await expect(inspector).toBeHidden();
            expect((await readLayout()).inspector).toBe('closed');
            await page.setViewportSize({ width: 393, height: 852 });
            await page.reload();
            await openNavigationChat(page);
            await openStoryManuscript(page);
            await expect(binder).toBeHidden();
            await expect(inspector).toBeHidden();
            await page.setViewportSize({ width: 1280, height: 900 });
            await expect(binder).toBeVisible();
            await expect(inspector).toBeHidden();

            // Zen hides both panes and restores the previous desktop choices on exit.
            await page.locator('#sbstory-more-button').click();
            await page.locator('[data-sbstory-menu-zen]').click();
            await expect(binder).toBeHidden();
            await expect(inspector).toBeHidden();
            await page.locator('#sbstory-more-button').click();
            await page.locator('[data-sbstory-menu-zen]').click();
            await expect(binder).toBeVisible();
            await expect(inspector).toBeHidden();

            // Narrowing from desktop never auto-opens a sheet over the prose.
            await page.setViewportSize({ width: 1099, height: 900 });
            await expect(binder).toBeHidden();
            await expect(inspector).toBeHidden();
        });
    });
}
