/* global ClipboardEvent, DataTransfer, document, getComputedStyle, window */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { expect } from '@playwright/test';
import { test, acknowledgeActiveSettings } from './neconyan-conversation-durable-fixture.js';
import { startNativeReply } from './native-roleplay-helpers.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';

test.setTimeout(300000);

const SLIPPED_REPLY = 'Mira growls possessively and pins you against the wall.';
const REWRITTEN_REPLY = 'Mira laughs, steps aside and offers you the lantern.';
const CLEAR_NOTE = '**Verdict:** Clear\n**Caught:** None\n**At risk:** Possessive growling\n**Fresh pivots:** Let Mira tease with a joke instead.';
const SLIPPED_NOTE = '**Verdict:** Slipped\n**Caught:** Possessive growling \u2014 Mira answers with a threat instead of a joke: "growls possessively"; pins the traveller by the lantern (with no way past); and blocks the path.\n**At risk:** Pinning someone against a wall\n**Fresh pivots:** Give Mira a playful line instead.';

function providerReply(body) {
    const prompt = JSON.stringify(body.messages ?? []);
    let content = SLIPPED_REPLY;
    if (prompt.includes('You revise one roleplay reply')) content = REWRITTEN_REPLY;
    else if (prompt.includes('[Trope Guard List]')) content = prompt.includes('growls possessively') ? SLIPPED_NOTE : CLEAR_NOTE;
    return { choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] };
}

async function shot(page, name) {
    await fs.mkdir(new URL('../screenshots/', import.meta.url), { recursive: true });
    const path = new URL(`../screenshots/${name}.png`, import.meta.url).pathname;
    await page.evaluate(() => window.toastr?.remove());
    await page.screenshot({ path, scale: 'css' });
    return path;
}

async function pasteInto(locator, text) {
    await locator.evaluate((element, value) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', value);
        element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
    }, text);
}

async function measureComposer(composer) {
    return composer.evaluate(root => {
        const rect = element => element.getBoundingClientRect();
        const heights = selector => [...root.querySelectorAll(selector)].map(element => {
            const { width, height } = rect(element);
            return { width, height };
        });
        const scroller = root.closest('#ica--tracker-panel, #ica--editor, .ica--companion-card') ?? root;
        return {
            viewport: window.innerWidth,
            document: document.documentElement.scrollWidth,
            composerRight: rect(root).right,
            composerHeight: rect(root).height,
            composerScroll: root.scrollWidth,
            composerClient: root.clientWidth,
            scrollerScroll: scroller.scrollWidth,
            scrollerClient: scroller.clientWidth,
            presets: heights('.ica--trope-preset'),
            targets: heights('.ica--trope-target'),
            removes: heights('.ica--trope-chip-remove'),
            auto: heights('.ica--trope-auto'),
            labels: heights('.ica--trope-layer > label'),
            addInputs: heights('.ica--trope-add-input'),
            addButtons: heights('.ica--trope-add'),
            toggles: heights('.ica--trope-quick-toggle'),
            save: heights('.ica--plot-objective-save'),
            clippedPresets: [...root.querySelectorAll('.ica--trope-preset')]
                .filter(element => element.scrollWidth > element.clientWidth + 1 || rect(element).right > rect(root).right + 1)
                .map(element => element.textContent.trim()),
        };
    });
}

function expectComposerFits(layout, phone, { expanded = true } = {}) {
    expect(layout.document).toBeLessThanOrEqual(layout.viewport + 1);
    expect(layout.composerScroll).toBeLessThanOrEqual(layout.composerClient + 1);
    expect(layout.scrollerScroll).toBeLessThanOrEqual(layout.scrollerClient + 1);
    expect(layout.composerRight).toBeLessThanOrEqual(layout.viewport + 1);
    expect(layout.addInputs, 'one add field per list').toHaveLength(3);
    expect(layout.addButtons, 'one Add button per list').toHaveLength(3);
    expect(layout.toggles, 'one Quick add disclosure').toHaveLength(1);
    if (expanded) {
        expect(layout.presets.length).toBeGreaterThanOrEqual(10);
        expect(layout.clippedPresets, 'presets wrap inside the composer').toEqual([]);
    }
    if (!phone) return;
    for (const group of ['presets', 'targets', 'removes', 'auto', 'labels', 'addInputs', 'addButtons', 'toggles', 'save']) {
        for (const box of layout[group]) expect(box.height, `${group} touch height`).toBeGreaterThanOrEqual(44);
    }
    for (const box of layout.removes) expect(box.width, 'remove touch width').toBeGreaterThanOrEqual(44);
    for (const box of layout.addButtons) expect(box.width, 'Add touch width').toBeGreaterThanOrEqual(44);
}

// The open common tropes add hundreds of pixels; the collapsed box stays well under that.
function panelOpenHeight(phone) {
    return phone ? 1100 : 700;
}

async function contrastOf(locator) {
    return locator.evaluate(async element => {
        const { contrastRatio } = await import('/scripts/theme-contrast.js');
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        const rgb = colour => {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = getComputedStyle(document.body).backgroundColor || '#fff';
            context.fillRect(0, 0, 1, 1);
            context.fillStyle = colour;
            context.fillRect(0, 0, 1, 1);
            return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const style = getComputedStyle(element);
        let background = style.backgroundColor;
        for (let node = element; node && /rgba\(0, 0, 0, 0\)|transparent/.test(background); node = node.parentElement) {
            background = getComputedStyle(node).backgroundColor;
        }
        return contrastRatio(rgb(style.color), rgb(background));
    });
}

const ACCENTS = [
    { name: 'default' },
    { name: 'Pearl', profile: 'Pearl' },
    { name: 'Midnight Ink', profile: 'Midnight Ink' },
    { name: 'Mint Glass', rgba: 'rgba(110,231,183,1)', shot: 'mint-glass' },
    { name: 'Plum Wine', rgba: 'rgba(126,34,206,1)', shot: 'plum-wine' },
];

const accentColour = page => page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--neco-ginger').trim());

async function setAccentColour(page, rgba) {
    await page.evaluate(value => document.querySelector('#sb-accent-primary-picker')
        ?.dispatchEvent(new CustomEvent('change', { detail: { rgba: value } })), rgba);
}

async function applyAccent(page, accent) {
    const before = await accentColour(page);
    if (accent.profile) await page.locator(`.sb-accent-profile-apply[aria-label="Apply ${accent.profile} accent profile"]`).evaluate(button => button.click());
    if (accent.rgba) await setAccentColour(page, accent.rgba);
    if (accent.profile || accent.rgba) await expect.poll(() => accentColour(page)).not.toBe(before);
    await settleCssTransitions(page);
}

function expectReadable(accent, row) {
    for (const [key, value] of Object.entries(row)) expect(value, `${accent.name} ${key} contrast`).toBeGreaterThanOrEqual(4.5);
}

async function accentShot(page, accent, viewport) {
    return accent.shot ? shot(page, `trope-guard-panel-${viewport}-${accent.shot}`) : null;
}

for (const { phone, viewport } of [{ phone: true, viewport: 'phone' }, { phone: false, viewport: 'desktop' }]) {
    test(`Trope Guard guards a reply on ${viewport}`, async ({ app }) => {
        const account = await app.account({ phone, activeConnection: true, configureSettings(saved) {
            saved.accountStorage = { ...saved.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanTutorialHidden.v1': 'true' };
            saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, connectionProfile: 'durable', trackerCompanionAutoLoopVersion: 4 } };
        } });
        app.provider.mode.reply = providerReply;
        const created = await account.context.request.post('/api/characters/create', { headers: account.headers, data: {
            ch_name: 'Mira', description: 'A lantern keeper with a quick wit.', first_mes: '',
        } });
        expect(created.ok()).toBe(true);
        const avatar = await created.text();
        const chatName = 'Trope Guard chat';
        const request = { avatar_url: avatar, file_name: chatName };
        const vacant = await account.context.request.post('/api/chats/get', { headers: account.headers, data: { ...request, allow_create: true } });
        expect(vacant.ok()).toBe(true);
        const vacancy = JSON.parse(vacant.headers()['x-neconyan-roleplay']);
        await account.post('/api/chats/save', { ...request, chat: [{ chat_metadata: {} }],
            roleplay: { account: vacancy.account, vacancy: vacancy.vacancy, operationKey: randomUUID() } });
        const page = await account.open({ workspace: false });
        const opened = await page.evaluate(async ({ avatar, chatName }) => {
            const context = window.SillyTavern.getContext();
            await context.getCharacters();
            await context.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
            const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
            const template = await (await fetch('/scripts/extensions/in-chat-agents/templates/trope-guard-companion.json')).json();
            await store.saveAgent({ ...template, id: 'trope-fixture', sourceTemplateId: template.id, enabled: true,
                settings: { tropeGuardTropes: 'Speaking or acting for {{user}}' },
                connectionProfile: 'durable', companion: { ...template.companion, trigger: 'auto', displayMode: 'panel' } });
            const openedChat = await (await import('/script.js')).openSavedCharacterChat(avatar, chatName);
            (await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js')).openCompanionPanel();
            return { openedChat, chatId: context.getCurrentChatId() };
        }, { avatar, chatName });
        await acknowledgeActiveSettings(page);
        expect(opened).toEqual({ openedChat: true, chatId: chatName });

        const panel = page.locator('#ica--tracker-panel');
        const section = panel.locator('[data-agent-id="trope-fixture"]');
        const composer = section.locator('.ica--trope-guard-composer');
        const field = scope => section.locator(`[data-role="trope-guard-tropes"][data-plot-scope="${scope}"]`);
        const chips = scope => section.locator(`[data-trope-chips="${scope}"] .ica--trope-chip`);
        const preset = tag => section.locator('.ica--trope-preset').filter({ hasText: tag });
        const target = scope => section.locator(`.ica--trope-target[data-trope-scope="${scope}"]`);
        const save = section.locator('[data-action="panel-trope-guard-save"]');
        const addInput = scope => section.locator(`[data-role="trope-guard-add"][data-plot-scope="${scope}"]`);
        const addButton = scope => section.locator(`.ica--trope-add[data-trope-scope="${scope}"]`);
        const quick = composer.locator('.ica--trope-quick');
        const toggle = composer.locator('.ica--trope-quick-toggle');
        await expect(addInput('global')).toBeVisible();
        await page.evaluate(() => window.toastr?.remove());
        await page.locator('[data-crash-action="dismiss"]').evaluateAll(buttons => buttons.forEach(button => button.click()));
        await panel.evaluate(root => Promise.all(root.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => undefined))));

        // Saved text shows as a chip, and the matching preset is pressed.
        await expect(chips('global')).toHaveCount(1);
        await expect(chips('global').first()).toContainText('Speaking or acting for {{user}}');
        await expect(target('global')).toHaveAttribute('aria-pressed', 'true');

        // Quick add starts collapsed, fits without it, and opens from the keyboard.
        await expect(quick).toHaveJSProperty('open', false);
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(preset('Sudden convenient amnesia')).toBeHidden();
        const collapsedLayout = await measureComposer(composer);
        expectComposerFits(collapsedLayout, phone, { expanded: false });
        expect(collapsedLayout.composerHeight).toBeLessThan(panelOpenHeight(phone));
        await toggle.scrollIntoViewIfNeeded();
        const collapsedShot = await shot(page, `trope-guard-panel-${viewport}-collapsed`);
        await toggle.focus();
        await page.keyboard.press('Enter');
        await expect(quick).toHaveJSProperty('open', true);
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
        await expect(preset('Sudden convenient amnesia')).toBeVisible();
        await page.keyboard.press('Space');
        await expect(quick).toHaveJSProperty('open', false);
        await toggle.click();
        await expect(quick).toHaveJSProperty('open', true);
        const expandedPanelInitial = await measureComposer(composer);
        expect(collapsedLayout.composerHeight).toBeLessThan(expandedPanelInitial.composerHeight);

        // The moving controls animate only while motion is allowed, by the system setting or the app's own.
        // Wait for power-user.js's matchMedia listener to finish updating #reduced_motion after each emulateMedia call
        // so its async 'change' event cannot strip or re-add body.reduced-motion mid-assertion.
        const moving = ['.ica--trope-quick-chevron', '.ica--trope-quick-toggle', '.ica--trope-add'];
        const motion = () => composer.evaluate((root, selectors) => selectors.map(selector => getComputedStyle(root.querySelector(selector)).transitionDuration), moving);
        const reducedMotionInput = page.locator('#reduced_motion');
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await expect(reducedMotionInput).toBeEnabled();
        await expect(page.locator('body')).not.toHaveClass(/reduced-motion/);
        const motionOn = await motion();
        expect(motionOn, 'controls animate with motion on').toHaveLength(moving.length);
        for (const duration of motionOn) {
            expect(duration).not.toBe('0s');
        }
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await expect(reducedMotionInput).toBeDisabled();
        await expect(page.locator('body')).toHaveClass(/reduced-motion/);
        await page.evaluate(() => document.body.classList.remove('reduced-motion'));
        expect(await motion(), 'system reduced motion').toEqual(moving.map(() => '0s'));
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await expect(reducedMotionInput).toBeEnabled();
        await expect(page.locator('body')).not.toHaveClass(/reduced-motion/);
        await page.evaluate(() => document.body.classList.add('reduced-motion'));
        expect(await motion(), 'app reduced motion setting').toEqual(moving.map(() => '0s'));
        await page.evaluate(() => document.body.classList.remove('reduced-motion'));
        expect(await motion(), 'controls animate again').toEqual(motionOn);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await expect(reducedMotionInput).toBeDisabled();

        // Quick add goes to the chosen layer and a second tap takes it out again.
        await preset('Possessive smirking or growling').click();
        await expect(field('global')).toHaveValue('Speaking or acting for {{user}}\nPossessive smirking or growling');
        await expect(preset('Possessive smirking or growling')).toHaveAttribute('aria-pressed', 'true');
        await preset('Pinning someone against a wall').click();
        await preset('Pinning someone against a wall').click();
        await expect(preset('Pinning someone against a wall')).toHaveAttribute('aria-pressed', 'false');
        await target('chat').click();
        await expect(target('chat')).toHaveAttribute('aria-pressed', 'true');
        await preset('Pinning someone against a wall').click();
        await expect(field('chat')).toHaveValue('Pinning someone against a wall');
        // A typed trope joins its list from Enter or Add, duplicates and pasted lines behave, and
        // the field is left empty. Enter in the field does not save or run anything.
        await addInput('character').fill('Mira calling {{user}} little one');
        await addInput('character').press('Enter');
        await expect(field('character')).toHaveValue('Mira calling {{user}} little one');
        await expect(addInput('character')).toHaveValue('');
        await expect(chips('character')).toHaveCount(1);
        await expect(save).toBeEnabled();
        await expect(section).not.toContainText('Before the conversation');
        await addInput('character').fill('Pinning someone against a wall; Mira whispering a threat; Pinning someone against a wall');
        await addButton('character').click();
        await expect(field('character')).toHaveValue('Mira calling {{user}} little one\nPinning someone against a wall\nMira whispering a threat');
        await expect(addInput('character')).toHaveValue('');
        await expect(chips('character')).toHaveCount(3);
        await pasteInto(addInput('character'), 'A long brooding silence\r\nLost your temper\r\nLost your temper');
        await expect(field('character')).toHaveValue('Mira calling {{user}} little one\nPinning someone against a wall\nMira whispering a threat\nA long brooding silence\nLost your temper');
        await expect(addInput('character')).toHaveValue('');
        await expect(chips('character')).toHaveCount(5);
        await addInput('global').fill('Possessive smirking or growling');
        await addInput('global').press('Enter');
        await expect(chips('global')).toHaveCount(2);
        await expect(addInput('global')).toHaveValue('');
        await chips('global').first().locator('.ica--trope-chip-remove').click();
        await expect(field('global')).toHaveValue('Possessive smirking or growling');
        await expect(section.locator('[data-role="trope-guard-auto-rewrite"]')).toBeChecked();

        const panelLayout = await measureComposer(composer);
        expectComposerFits(panelLayout, phone);
        const panelShot = await shot(page, `trope-guard-panel-${viewport}-after`);

        // Save and run before turn 1 writes a Clear opening note.
        await save.click();
        await expect(section).toContainText('Before the conversation', { timeout: 30000 });
        await expect(save).toBeEnabled();
        const guardCall = app.provider.calls.findLast(call => JSON.stringify(call.messages).includes('[Trope Guard List]'));
        const guardPrompt = JSON.stringify(guardCall.messages);
        expect(guardPrompt).toContain('Possessive smirking or growling');
        expect(guardPrompt).toContain('Pinning someone against a wall');
        expect(guardPrompt).toContain('calling');
        expect(guardPrompt).not.toContain('Speaking or acting for');

        // A native reply carries the ban list, slips, and is rewritten once on the server.
        const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/workflow/submit') && response.status() !== 409);
        await page.locator('#send_textarea').fill('I walk up to the lantern.');
        await startNativeReply(page);
        const { jobId } = await (await submitted).json();
        await account.settled(jobId);
        const mainCall = app.provider.calls.find(call => {
            const text = JSON.stringify(call.messages);
            return text.includes('I walk up to the lantern.') && !text.includes('[Trope Guard List]') && !text.includes('You revise one roleplay reply');
        });
        expect(JSON.stringify(mainCall.messages)).toContain('[Trope Guard - tropes to avoid]');
        expect(JSON.stringify(mainCall.messages)).toContain('Possessive smirking or growling');
        expect(app.provider.calls.filter(call => JSON.stringify(call.messages).includes('You revise one roleplay reply'))).toHaveLength(1);
        await expect.poll(async () => {
            const savedChat = await account.post('/api/chats/get', request);
            return savedChat.at(-1)?.mes;
        }, { timeout: 30000 }).toBe(REWRITTEN_REPLY);
        await expect(page.locator('#chat .mes').last().locator('.mes_text')).toContainText(REWRITTEN_REPLY, { timeout: 30000 });
        const notice = section.locator('.ica--trope-rewrite-notice[data-status="rewritten"]');
        await expect(notice).toHaveText('Caught and rewritten: Possessive growling', { timeout: 30000 });
        await expect.poll(() => page.evaluate(async () => !(await import('/script.js')).is_send_press), { timeout: 30000 }).toBe(true);
        await notice.scrollIntoViewIfNeeded();
        await panel.evaluate(root => Promise.all(root.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => undefined))));
        const noticeShot = await shot(page, `trope-guard-panel-rewrite-${viewport}-after`);

        // Accent-aware states keep readable labels on default, pale and dark accents.
        const contrast = [];
        const defaultAccent = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--SmartThemeQuoteColor').trim());
        for (const accent of ACCENTS) {
            await applyAccent(page, accent);
            // The pointer stays where the last press left it, so park it before reading resting states.
            await page.mouse.move(1, 1);
            await composer.evaluate(root => Promise.all(root.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => undefined))));
            const row = {
                save: await contrastOf(save),
                pressedPreset: await contrastOf(preset('Possessive smirking or growling')),
                pressedTarget: await contrastOf(section.locator('.ica--trope-target[aria-pressed="true"]')),
                idlePreset: await contrastOf(preset('Sudden convenient amnesia')),
                chip: await contrastOf(chips('global').first()),
                notice: await contrastOf(notice),
                addButton: await contrastOf(addButton('character')),
                toggle: await contrastOf(toggle),
            };
            // A hovered solid accent button keeps its fill, so its label reads as well as at rest.
            await addButton('character').hover();
            row.addHover = await contrastOf(addButton('character'));
            await page.mouse.move(1, 1);
            contrast.push({ accent: accent.name, ...row });
            expectReadable(accent, row);
            await composer.scrollIntoViewIfNeeded();
            await composer.evaluate(root => Promise.all(root.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => undefined))));
            await accentShot(page, accent, viewport);
        }
        // Later screenshots use the default Calico accent.
        await applyAccent(page, { name: 'default', rgba: defaultAccent });

        // Agent editor shares the same controls and Quick add is still open from the panel.
        await section.locator('[data-action="panel-edit"]').click();
        const editor = page.locator('#ica--editor');
        await expect(editor).toBeVisible();
        await editor.locator('[data-editor-tab="companion"]').click();
        const editorComposer = editor.locator('#ica--trope-guard-row .ica--trope-guard-composer');
        await expect(editorComposer).toBeVisible();
        await expect(editor.locator('[data-role="trope-guard-tropes"][data-plot-scope="chat"]')).toHaveValue('Pinning someone against a wall');
        await expect(editorComposer.locator('.ica--trope-quick')).toHaveJSProperty('open', true);
        await editor.locator('#ica--trope-guard-row').scrollIntoViewIfNeeded();
        const editorLayout = await measureComposer(editorComposer);
        expectComposerFits(editorLayout, phone);
        const editorShot = await shot(page, `trope-guard-editor-${viewport}-after`);
        // Closing it here is remembered by the note card later.
        await editorComposer.locator('.ica--trope-quick-toggle').click();
        await expect(editorComposer.locator('.ica--trope-quick')).toHaveJSProperty('open', false);
        const editorLayoutCollapsed = await measureComposer(editorComposer);
        expectComposerFits(editorLayoutCollapsed, phone, { expanded: false });
        expect(editorLayoutCollapsed.composerHeight).toBeLessThan(editorLayout.composerHeight);
        const editorCollapsedShot = await shot(page, `trope-guard-editor-${viewport}-collapsed`);
        await page.locator('dialog.popup:visible .popup-button-cancel, dialog.popup:visible .popup-button-ok').first().click();
        await expect(editor).toBeHidden();

        // The note card under the reply carries the controls, the scene watch card and the rewrite notice.
        await page.evaluate(async () => {
            const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
            const agent = store.getAgentById('trope-fixture');
            await store.saveAgent({ ...agent, companion: { ...agent.companion, displayMode: 'card' } });
            (await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js')).closeCompanionPanel();
            (await import('/scripts/extensions/in-chat-agents/companion/companion-ui.js')).refreshCompanionCards();
        });
        const card = page.locator('#chat .ica--companion-card[data-agent-id="trope-fixture"]').last();
        await card.evaluate(element => { element.open = true; });
        await expect(card.locator('.ica--trope-rewrite-notice[data-status="rewritten"]')).toBeVisible();
        await expect(card.locator('[data-tg-card="1"]')).toBeVisible();
        await expect(card.locator('.custom-tg-ver[data-tg-v="Slipped"]')).toBeVisible();
        const cardComposer = card.locator('.ica--trope-guard-composer');
        await expect(cardComposer).toBeVisible();
        await card.scrollIntoViewIfNeeded();
        const cardLayout = await measureComposer(cardComposer);
        expectComposerFits(cardLayout, phone, { expanded: false });
        await expect(cardComposer.locator('.ica--trope-quick')).toHaveJSProperty('open', false);
        const cardShot = await shot(page, `trope-guard-card-${viewport}-after`);
        await cardComposer.locator('.ica--trope-quick-toggle').click();
        await expect(cardComposer.locator('.ica--trope-quick')).toHaveJSProperty('open', true);
        const cardExpandedLayout = await measureComposer(cardComposer);
        expectComposerFits(cardExpandedLayout, phone);
        expect(cardLayout.composerHeight).toBeLessThan(cardExpandedLayout.composerHeight);
        await cardComposer.locator('[data-role="trope-guard-add"][data-plot-scope="chat"]').fill('A long brooding silence');
        await cardComposer.locator('[data-role="trope-guard-add"][data-plot-scope="chat"]').press('Enter');
        await expect(card.locator('[data-trope-chips="chat"] .ica--trope-chip')).toHaveCount(2);
        await expect(page.locator('#ica--editor')).toBeHidden();
        await cardComposer.locator('.ica--trope-presets').scrollIntoViewIfNeeded();
        const cardControlsShot = await shot(page, `trope-guard-card-controls-${viewport}-after`);

        console.log(JSON.stringify({ viewport, collapsedLayout, panelLayout, editorLayout, editorLayoutCollapsed, cardLayout, cardExpandedLayout, contrast,
            screenshots: [collapsedShot, panelShot, noticeShot, editorShot, editorCollapsedShot, cardShot, cardControlsShot] }));
    });
}
