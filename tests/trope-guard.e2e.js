/* global document, getComputedStyle, window */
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
const SLIPPED_NOTE = '**Verdict:** Slipped\n**Caught:** Possessive growling\n**At risk:** Pinning someone against a wall\n**Fresh pivots:** Give Mira a playful line instead.';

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
            composerScroll: root.scrollWidth,
            composerClient: root.clientWidth,
            scrollerScroll: scroller.scrollWidth,
            scrollerClient: scroller.clientWidth,
            presets: heights('.ica--trope-preset'),
            targets: heights('.ica--trope-target'),
            removes: heights('.ica--trope-chip-remove'),
            auto: heights('.ica--trope-auto'),
            labels: heights('.ica--trope-layer > label'),
            fields: heights('[data-role="trope-guard-tropes"]'),
            save: heights('.ica--plot-objective-save'),
            clippedPresets: [...root.querySelectorAll('.ica--trope-preset')]
                .filter(element => element.scrollWidth > element.clientWidth + 1 || rect(element).right > rect(root).right + 1)
                .map(element => element.textContent.trim()),
        };
    });
}

function expectComposerFits(layout, phone) {
    expect(layout.document).toBeLessThanOrEqual(layout.viewport + 1);
    expect(layout.composerScroll).toBeLessThanOrEqual(layout.composerClient + 1);
    expect(layout.scrollerScroll).toBeLessThanOrEqual(layout.scrollerClient + 1);
    expect(layout.composerRight).toBeLessThanOrEqual(layout.viewport + 1);
    expect(layout.presets.length).toBeGreaterThanOrEqual(10);
    expect(layout.clippedPresets, 'presets wrap inside the composer').toEqual([]);
    if (!phone) return;
    for (const group of ['presets', 'targets', 'removes', 'auto', 'labels', 'fields', 'save']) {
        for (const box of layout[group]) expect(box.height, `${group} touch height`).toBeGreaterThanOrEqual(44);
    }
    for (const box of layout.removes) expect(box.width, 'remove touch width').toBeGreaterThanOrEqual(44);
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
        await expect(field('global')).toBeVisible();
        await page.evaluate(() => window.toastr?.remove());
        await page.locator('[data-crash-action="dismiss"]').evaluateAll(buttons => buttons.forEach(button => button.click()));
        await panel.evaluate(root => Promise.all(root.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => undefined))));

        // Saved text shows as a chip, and the matching preset is pressed.
        await expect(chips('global')).toHaveCount(1);
        await expect(chips('global').first()).toContainText('Speaking or acting for {{user}}');
        await expect(target('global')).toHaveAttribute('aria-pressed', 'true');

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
        await field('character').fill('Mira calling {{user}} little one');
        await expect(chips('character')).toHaveCount(1);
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
        await expect(notice).toContainText('Possessive growling', { timeout: 30000 });
        await expect.poll(() => page.evaluate(async () => !(await import('/script.js')).is_send_press), { timeout: 30000 }).toBe(true);
        await notice.scrollIntoViewIfNeeded();
        await panel.evaluate(root => Promise.all(root.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => undefined))));
        const noticeShot = await shot(page, `trope-guard-panel-rewrite-${viewport}-after`);

        // Accent-aware states keep readable labels on default, pale and dark accents.
        const contrast = [];
        const defaultAccent = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--SmartThemeQuoteColor').trim());
        for (const accent of ACCENTS) {
            await applyAccent(page, accent);
            await composer.evaluate(root => Promise.all(root.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => undefined))));
            const row = {
                save: await contrastOf(save),
                pressedPreset: await contrastOf(preset('Possessive smirking or growling')),
                pressedTarget: await contrastOf(section.locator('.ica--trope-target[aria-pressed="true"]')),
                idlePreset: await contrastOf(preset('Sudden convenient amnesia')),
                chip: await contrastOf(chips('global').first()),
                notice: await contrastOf(notice),
            };
            contrast.push({ accent: accent.name, ...row });
            expectReadable(accent, row);
            await accentShot(page, accent, viewport);
        }
        // Later screenshots use the default Calico accent.
        await applyAccent(page, { name: 'default', rgba: defaultAccent });

        // Agent editor shares the same controls.
        await section.locator('[data-action="panel-edit"]').click();
        const editor = page.locator('#ica--editor');
        await expect(editor).toBeVisible();
        await editor.locator('[data-editor-tab="companion"]').click();
        const editorComposer = editor.locator('#ica--trope-guard-row .ica--trope-guard-composer');
        await expect(editorComposer).toBeVisible();
        await expect(editor.locator('[data-role="trope-guard-tropes"][data-plot-scope="chat"]')).toHaveValue('Pinning someone against a wall');
        await editor.locator('#ica--trope-guard-row').scrollIntoViewIfNeeded();
        const editorLayout = await measureComposer(editorComposer);
        expectComposerFits(editorLayout, phone);
        const editorShot = await shot(page, `trope-guard-editor-${viewport}-after`);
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
        expectComposerFits(cardLayout, phone);
        const cardShot = await shot(page, `trope-guard-card-${viewport}-after`);
        await cardComposer.locator('.ica--trope-presets').scrollIntoViewIfNeeded();
        const cardControlsShot = await shot(page, `trope-guard-card-controls-${viewport}-after`);

        console.log(JSON.stringify({ viewport, panelLayout, editorLayout, cardLayout, contrast,
            screenshots: [panelShot, noticeShot, editorShot, cardShot, cardControlsShot] }));
    });
}
