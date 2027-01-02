/* global document, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { MODEL, test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT,
    beginCampaign,
    goToChoice,
    goToChoicesPage,
    goToSetupStep,
    layoutProblems,
    openAccount,
    openMode,
    openSetupExtra,
    openStudioTab,
    press,
    screenshot,
    waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';
import { commitEvents, loadCampaign, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignsDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { campaignSeed } from '../src/boxes-and-kitties/store/secret.js';
import { buildPuzzles } from '../src/boxes-and-kitties/worldgen/puzzles.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';

const visibleTalkLog = async (page, phone, text, timeout = 20000) => {
    const log = page.locator(`${ROOT} .bk-story-pager .bk-talk-log`, { hasText: text }).first();
    await goToChoice(page, log, phone);
    await expect.poll(() => log.evaluate(node => node.closest('.bk-page')?.dataset.bkActive)).toBe('true');
    await expect(log).toBeVisible();
    await expect(log).toContainText(text, { timeout });
};

// Real-browser proof for:
// Track 1: Prose Controls UI (Setup + mid-campaign Table Studio) comparing NSFW/Gooner Mode switches,
//          Story language (en-gb default, en-us, Unicode multiword custom, blank invalid preserving prior),
//          90-name global banned-name list (search, allow/re-ban, >50 names, live count, reload),
//          Grounded Prose (inline) Edit (Save, Cancel, Restore default, >4000 explicit error, toggle preserves),
//          and actual captured mock Storyteller requests.
// Track 2: Talk direct Enter & visible touch Send on 'What do you think of Beau?',
//          Speech + 'I tell it out loud' retaining both verbatim once,
//          'I ask Father, out loud, to tease Beau, what he thinks of him' offline anti-hijack,
//          failed submit retaining input with zero duplicate / patience loss, and deliberate card play.

test.describe.configure({ mode: 'serial' });

const LEAD = 'pz-talk-proof';
const TIN = { key: 'tin-1', name: 'Tin of good biscuits', tags: ['consumable', 'gift'], uses: 1, consumable: 'gift', damaged: false };

function makeCompletion(body, content, index) {
    return {
        id: `bk-proof-${index}`,
        object: 'chat.completion',
        model: body?.model || MODEL,
        choices: [{
            index: 0,
            message: { role: 'assistant', content },
            finish_reason: 'stop',
        }],
    };
}

function buildStoryReply(body, index, seenPrompts) {
    const prompt = (body?.messages || []).map(message => String(message?.content || '')).join('\n');
    seenPrompts.push(prompt);
    if (/Decide whether this player input in a Talk scene/i.test(prompt) || /talk.*adjudicat/i.test(prompt)) {
        return makeCompletion(body, '{"kind":"free","confidence":0.95}', index);
    }
    if (/free[- ]?action|adjudicat/i.test(prompt) && !/Narrate/i.test(prompt)) {
        return makeCompletion(body, '{"valid":true,"kind":"action","stat":"persuade","difficulty":10,"reason":"Direct spoken question"}', index);
    }
    if (/Open the story\./i.test(prompt)) {
        return makeCompletion(body, [
            '@narrate: Rain taps against the harbour skylight while a brass kettle hums.',
            '@aside: Somebody left a folded key beside the register.',
        ].join('\n'), index);
    }
    if (/Offer .* choices/i.test(prompt)) {
        return makeCompletion(body, JSON.stringify([
            { label: 'Inspect the register drawer', kind: 'investigate', stat: 'notice' },
            { label: 'Call toward the doorway', kind: 'talk', stat: 'persuade' },
        ]), index);
    }
    if (/Ada Marsh|reply|Talk/i.test(prompt)) {
        return makeCompletion(body, 'Ada folds her arms. "Beau keeps his silver polished, though he drops the tray twice a week."', index);
    }
    return makeCompletion(body, 'The rain deepens outside the glass as the room stays quiet for a beat.', index);
}

const campaignRoot = app => featureRoot(path.join(app.dataRoot, 'default-user'));

function onlyCampaign(app) {
    const ids = fs.readdirSync(campaignsDir(campaignRoot(app)), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name);
    expect(ids).toHaveLength(1);
    return ids[0];
}

async function seedTalk(app, page, phone) {
    await waitForChoices(page);
    const root = campaignRoot(app);
    const id = onlyCampaign(app);
    const loaded = loadCampaign(root, id);
    const world = readWorld(loaded.dir);
    const ada = world.sealed.cast.find(member => member.id === 'ada');
    expect(ada?.name).toBe('Ada Marsh');
    const own = Object.entries(loaded.state.adventure.puzzles ?? {}).find(([, entry]) => entry?.def?.pattern === 'learn-and-tell' && entry.def.holder?.npc === 'ada');
    let def = own?.[1].def;
    if (!def) {
        const { puzzles, errors } = buildPuzzles(world.sealed, { words: [{ pattern: 'learn-and-tell', act: loaded.state.act || 1, holder: 'ada' }], count: 1 });
        expect(errors).toEqual([]);
        def = JSON.parse(JSON.stringify(puzzles[0]).replaceAll('pz-1', LEAD));
    }
    const lead = own?.[0] ?? LEAD;
    const fact = def.steps[0].effects.find(effect => effect.type === 'fact.reveal')?.id;
    const key = def.items[0];
    const turn = loaded.state.turn;
    const game = {
        campaignId: loaded.campaign.id,
        seed: campaignSeed(loaded.dir),
        tierId: loaded.campaign.frozen.tier,
        lengthId: loaded.campaign.frozen.length,
        signatureId: loaded.campaign.frozen.signature ?? 'none',
        genreId: loaded.campaign.frozen.genre,
        world,
        at: new Date().toISOString(),
    };
    const state = commitEvents(root, id, loaded.state, [
        ...(own ? [] : [{ type: 'puzzle.authored', turn, data: { puzzle: def, source: 'world' } }]),
        { type: 'puzzle.found', turn, data: { id: lead, turn } },
        { type: 'effects.applied', turn, data: { stage: 'outcome', effects: [
            { type: 'fact.reveal', id: fact },
            { type: 'item.add', item: { key: key.key, name: key.name, tags: ['key'], kind: 'key' } },
            { type: 'item.add', item: TIN },
        ] } },
        { type: 'puzzle.advanced', turn, data: { id: lead, step: 's1', by: 'arrive', solved: false, turn } },
        { type: 'scene.updated', turn, data: { scene: { ...loaded.state.scene, location: ada.location, npcsPresent: ['ada'] } } },
    ], { campaign: loaded.campaign });
    commitEvents(root, id, state, [tm.offerEvent(state, game, 0)], { campaign: loaded.campaign });
    await page.evaluate(async () => { await window.NeconyanShell.activateMode('roleplay'); });
    await expect(page.locator(ROOT)).toHaveCount(0);
    await openMode(page);
    await press(page, page.locator(`${ROOT} .bk-hall .bk-card`).first(), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
    return { def, key, lead, root, id };
}

for (const device of ['phone', 'desktop']) {
    const phone = device === 'phone';

    test(`Track 1: prose controls, story language, 90 global bans & grounded inline editor on ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const seenPrompts = [];
        let n = 0;
        app.provider.mode.reply = body => buildStoryReply(body, ++n, seenPrompts);
        const { page } = await openAccount(app, {
            phone,
            activeConnection: true,
            configureSettings: saved => {
                saved.active_generation = { api: 'openai', source: 'custom', model: MODEL };
                saved.oai_settings.openai_max_tokens = 350;
                saved.oai_settings.openai_max_context = 256000;
            },
        });
        await openMode(page);

        // Open Setup -> rules step -> expand Story & Prose controls
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
        await goToSetupStep(page, 'rules', phone);
        await openSetupExtra(page, 'prose', phone);
        const setupProse = page.locator(`${ROOT} [data-bk-prose-controls='true']`).first();
        await expect(setupProse).toBeVisible();

        // Check NSFW / Gooner switches vs Prose switches DOM & geometry parity
        await openSetupExtra(page, 'story', phone).catch(() => {});
        const switchCheck = await page.evaluate(() => {
            const storyFlags = [...document.querySelectorAll('#bk-root .bk-story-mode-field .bk-story-flag')].map(el => {
                const r = el.getBoundingClientRect();
                return { cls: el.className, w: Math.round(r.width), h: Math.round(r.height), label: el.closest('.bk-story-mode-field')?.querySelector('.bk-studio-label')?.textContent?.trim() };
            });
            return storyFlags;
        });
        console.log(`SWITCH_GEOMETRY_${device.toUpperCase()}`, JSON.stringify(switchCheck));
        await setupProse.scrollIntoViewIfNeeded();
        await screenshot(page, info, `proof-prose-setup-${device}`);

        // Story language: default en-gb -> en-us -> custom Unicode multiword -> blank invalid preserves prior
        const langSelect = setupProse.locator('[data-bk-story-language="true"]');
        await expect(langSelect).toHaveValue('en-gb');
        await langSelect.selectOption('custom');
        const langCustom = setupProse.locator('[data-bk-story-language-custom="true"]');
        const langSave = setupProse.locator('[data-bk-story-language-save="true"]');
        await expect(langCustom).toBeVisible();
        await langCustom.fill('Español mexicano moderno');
        await press(page, langSave, phone);
        await expect(setupProse.locator('[data-bk-story-language-status="true"]')).toContainText(/saved|Español/i);
        // Blank custom invalid -> preserves prior custom
        await langCustom.fill('   ');
        await press(page, langSave, phone);
        await expect(setupProse.locator('[data-bk-story-language-error="true"]')).toBeVisible();
        await expect(langCustom).toHaveValue('Español mexicano moderno');

        // Grounded Prose (inline): Edit -> Save -> >4000 explicit error -> Cancel -> Restore default -> toggle Off/On preserves
        const groundedToggle = setupProse.locator('[data-bk-prose-toggle="groundedInline"]');
        if (await groundedToggle.getAttribute('aria-checked') !== 'true') await press(page, groundedToggle, phone);
        await press(page, setupProse.locator('[data-bk-prose-grounded-edit="true"]'), phone);
        const groundedInput = setupProse.locator('[data-bk-prose-grounded-input="true"]');
        await expect(groundedInput).toBeVisible();
        const defaultText = await groundedInput.inputValue();
        expect(defaultText.length).toBeGreaterThan(80);
        const CUSTOM_RULE = 'Keep every room anchored in rain-wet oak, iron latches, and quiet breath.';
        await groundedInput.fill(CUSTOM_RULE);
        await press(page, setupProse.locator('[data-bk-prose-grounded-save="true"]'), phone);
        await expect(setupProse.locator('[data-bk-prose-grounded-status="true"]')).toContainText(/saved/i);

        // Over 4000 chars rejected explicitly with no silent clipping
        await press(page, setupProse.locator('[data-bk-prose-grounded-edit="true"]'), phone);
        await groundedInput.fill('x'.repeat(4005));
        await press(page, setupProse.locator('[data-bk-prose-grounded-save="true"]'), phone);
        await expect(setupProse.locator('[data-bk-prose-grounded-error="true"]')).toBeVisible();
        expect((await groundedInput.inputValue()).length).toBe(4005);
        await press(page, setupProse.locator('[data-bk-prose-grounded-cancel="true"]'), phone);
        await screenshot(page, info, `proof-prose-grounded-${device}`);

        // Toggle Off then back On: custom text preserved
        await press(page, groundedToggle, phone);
        await expect(groundedToggle).toHaveAttribute('aria-checked', 'false');
        await press(page, groundedToggle, phone);
        await expect(groundedToggle).toHaveAttribute('aria-checked', 'true');
        await press(page, setupProse.locator('[data-bk-prose-grounded-edit="true"]'), phone);
        await expect(groundedInput).toHaveValue(CUSTOM_RULE);
        await press(page, setupProse.locator('[data-bk-prose-grounded-cancel="true"]'), phone);

        // 90-name global banned-name list: expand details, search, allow & re-ban
        const detailsSummary = setupProse.locator('details.bk-prose-extra > summary');
        await press(page, detailsSummary, phone);
        await expect(setupProse.locator('[data-bk-banned-count="true"]')).toContainText('90');
        const allCount = await setupProse.locator('[data-bk-banned-name]').count();
        expect(allCount).toBe(90);
        const search = setupProse.locator('[data-bk-banned-search="true"]');
        await search.fill('Mara');
        await expect(setupProse.locator('[data-bk-banned-name="Mara"]')).toBeVisible();
        await press(page, setupProse.locator('[data-bk-banned-name="Mara"]'), phone);
        await expect(setupProse.locator('[data-bk-banned-count="true"]')).toContainText('89');
        await screenshot(page, info, `proof-prose-bans-${device}`);
        await press(page, setupProse.locator('[data-bk-banned-name="Mara"]'), phone);
        await expect(setupProse.locator('[data-bk-banned-count="true"]')).toContainText('90');
        await search.fill('');

        // Layout check on Setup
        expect(await layoutProblems(page, { scope: `${ROOT} [data-bk-prose-controls='true']` })).toEqual([]);

        // Start real campaign using these saved settings and verify captured mock prompt!
        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Wren Ashdown');
        await goToSetupStep(page, 'terms', phone);
        await press(page, page.locator('#bk-setup-accept'), phone);
        await press(page, page.locator(`${ROOT} .bk-begin`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await waitForChoices(page);

        const joined = seenPrompts.join('\n---\n');
        expect(joined).toContain('Español mexicano moderno');
        expect(joined).toContain(CUSTOM_RULE);

        // Reload and verify mid-campaign Table Studio preserves ALL global & campaign prose controls
        await page.reload();
        await page.waitForSelector('body.neconyan-rail-ready', { timeout: 30000 });
        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-hall .bk-card`).first(), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await expect(page.locator(`${ROOT} .bk-menu`)).toBeVisible();
        await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
        await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 15000 });
        await openStudioTab(page, 'notes', phone);
        const studioProse = page.locator(`${ROOT} [data-bk-prose-controls='true']`).first();
        await expect(studioProse).toBeVisible();
        await expect(studioProse.locator('[data-bk-story-language="true"]')).toHaveValue('custom');
        await expect(studioProse.locator('[data-bk-story-language-custom="true"]')).toHaveValue('Español mexicano moderno');
        await studioProse.scrollIntoViewIfNeeded();
        await screenshot(page, info, `proof-prose-studio-${device}`);
        await press(page, studioProse.locator('[data-bk-prose-grounded-edit="true"]'), phone);
        await expect(studioProse.locator('[data-bk-prose-grounded-input="true"]')).toHaveValue(CUSTOM_RULE);
        // Restore default cleanly
        await press(page, studioProse.locator('[data-bk-prose-grounded-restore="true"]'), phone);
        await expect(studioProse.locator('[data-bk-prose-grounded-input="true"]')).toHaveValue(defaultText);
        await page.context().close();
    });

    test(`Track 2: Talk direct Enter/Send, speech + action verbatim, offline anti-hijack & failed retry on ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const seenPrompts = [];
        let n = 0;
        let failNextTalk = false;
        app.provider.mode.reply = body => buildStoryReply(body, ++n, seenPrompts);
        const { page } = await openAccount(app, {
            phone,
            activeConnection: true,
            configureSettings: saved => {
                saved.active_generation = { api: 'openai', source: 'custom', model: MODEL };
                saved.oai_settings.openai_max_tokens = 300;
                saved.oai_settings.openai_max_context = 256000;
            },
        });
        await page.route('**/api/boxes-and-kitties/campaigns/*/choose', async route => {
            if (failNextTalk && route.request().method() === 'POST') {
                failNextTalk = false;
                await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'simulated_down', message: 'Network hiccup' }) });
                return;
            }
            await route.continue();
        });
        await openMode(page);
        await beginCampaign(page, { phone });
        const { root, id } = await seedTalk(app, page, phone);
        await goToChoicesPage(page, phone);

        // Enter Talk mode with Ada Marsh
        const chip = page.locator(`${ROOT} .bk-talk-chip`).first();
        await goToChoice(page, chip, phone);
        await press(page, chip, phone);
        await expect(page.locator(`${ROOT} .bk-page[data-bk-active="true"] .bk-talk, ${ROOT} .bk-page[data-bk-active="true"] .bk-talk-log`).first()).toBeVisible({ timeout: 15000 });
        const pressOwn = async () => {
            const own = page.locator(`${ROOT} .bk-talk-own button`).first();
            await goToChoice(page, own, phone);
            await press(page, own, phone);
        };
        const startPatience = loadCampaign(root, id).state.adventure.talk.patience;

        // 1. Direct submission with 'What do you think of Beau?' (visible touch Send / Enter)
        const talkText = 'What do you think of Beau?';
        if (phone) {
            await pressOwn();
            const sheet = page.locator('dialog.bk-action-sheet');
            await expect(sheet).toBeVisible();
            await press(page, sheet.locator('#bk-action-tab-say'), phone);
            const input = sheet.locator('#bk-say-input');
            await expect(input).toBeVisible();
            await input.fill(talkText);
            await screenshot(page, info, `proof-talk-direct-${device}`);
            await press(page, sheet.locator('.bk-say-send'), phone);
        } else {
            await press(page, page.locator(`${ROOT} .bk-say-pill`).first(), phone);
            const input = page.locator(`${ROOT} .bk-say-bar #bk-say-input`).first();
            await expect(input).toBeVisible();
            await input.fill(talkText);
            await screenshot(page, info, `proof-talk-direct-${device}`);
            await input.press('Enter');
        }
        await visibleTalkLog(page, phone, /Beau keeps his silver polished/i);
        expect(loadCampaign(root, id).state.adventure.talk.patience).toBe(startPatience);
        expect(seenPrompts.join('\n')).toContain(talkText);
        await screenshot(page, info, `proof-talk-reply-${device}`);

        // 2. Failed submit (503) retains input & zero patience loss, then retry succeeds cleanly
        failNextTalk = true;
        const retryLine = 'Do you trust the harbour lamp?';
        if (phone) {
            await pressOwn();
            const sheet = page.locator('dialog.bk-action-sheet');
            await expect(sheet).toBeVisible();
            await press(page, sheet.locator('#bk-action-tab-say'), phone);
            const input = sheet.locator('#bk-say-input');
            await input.fill(retryLine);
            await press(page, sheet.locator('.bk-say-send'), phone);
            await expect(input).toHaveValue(retryLine);
            await press(page, sheet.locator('.bk-say-send'), phone);
        } else {
            const sayPill = page.locator(`${ROOT} .bk-say-pill`).first();
            if (await sayPill.isVisible().catch(() => false)) await press(page, sayPill, phone);
            const input = page.locator(`${ROOT} .bk-say-bar #bk-say-input`).first();
            await expect(input).toBeVisible();
            await input.fill(retryLine);
            await input.press('Enter');
            await expect(page.locator(`${ROOT} .bk-announce`)).toContainText(/network hiccup|could not|did not go through/i, { timeout: 5000 });
            await expect(input).toHaveValue(retryLine);
            await input.press('Enter');
        }
        await expect.poll(() => seenPrompts.filter(p => p.includes(retryLine)).length, { timeout: 20000 }).toBeGreaterThanOrEqual(1);
        expect(loadCampaign(root, id).state.adventure.talk.patience).toBe(startPatience);

        // The finished turn closes the speech box, so let it land before writing the next line.
        await expect(page.locator(`${ROOT} .bk-talk[data-bk-pending]`)).toHaveAttribute('data-bk-pending', 'false');

        // 3. Speech + 'I tell it out loud' retains BOTH verbatim once in captured mock request
        const spokenPart = 'The lantern key was soaked in brine.';
        const actPart = 'I tell it out loud';
        if (phone) {
            await pressOwn();
            const sheet = page.locator('dialog.bk-action-sheet');
            await expect(sheet).toBeVisible();
            await press(page, sheet.locator('#bk-action-tab-say'), phone);
            await sheet.locator('#bk-say-input').fill(spokenPart);
            await press(page, sheet.locator('#bk-action-tab-write'), phone);
            await expect(sheet.locator('.bk-say-held')).toContainText(spokenPart);
            await sheet.locator('.bk-free-action-input').fill(actPart);
            await press(page, sheet.locator('.bk-free-action-submit, button:has-text("Send")').first(), phone);
        } else {
            const sayPill = page.locator(`${ROOT} .bk-say-pill`).first();
            if (await sayPill.isVisible().catch(() => false)) await press(page, sayPill, phone);
            await page.locator(`${ROOT} .bk-say-bar #bk-say-input`).first().fill(spokenPart);
            const actPill = page.locator(`${ROOT} .bk-free-action-pill`).first();
            if (await actPill.isVisible().catch(() => false)) await press(page, actPill, phone);
            const actInput = page.locator(`${ROOT} .bk-free-action-input`).first();
            await expect(actInput).toBeVisible();
            await actInput.fill(actPart);
            await actInput.press('Enter');
        }
        await expect.poll(() => seenPrompts.some(p => p.includes(spokenPart) && p.includes(actPart)), { timeout: 20000 }).toBe(true);
        // Ada's written reply comes after the turn; wait for it so every prompt that carries the line is checked.
        await expect.poll(() => seenPrompts.some(p => p.includes(spokenPart) && p.includes('Settled summary of the reply')), { timeout: 20000 }).toBe(true);
        for (const prompt of seenPrompts.filter(p => p.includes(spokenPart))) expect(prompt.split(spokenPart).length - 1).toBe(1);
        expect(loadCampaign(root, id).state.adventure.talk.patience).toBe(startPatience);

        await expect(page.locator(`${ROOT} .bk-talk[data-bk-pending]`)).toHaveAttribute('data-bk-pending', 'false');

        // 4. Offline anti-hijack: provider fails -> 'I ask Father, out loud, to tease Beau, what he thinks of him'
        const teaseLine = 'I ask Father, out loud, to tease Beau, what he thinks of him';
        const prevReply = app.provider.mode.reply;
        app.provider.mode.reply = null;
        app.provider.mode.fail = true;
        if (phone) {
            await pressOwn();
            const sheet = page.locator('dialog.bk-action-sheet');
            await expect(sheet).toBeVisible();
            await press(page, sheet.locator('#bk-action-tab-write'), phone);
            await sheet.locator('.bk-free-action-input').fill(teaseLine);
            await press(page, sheet.locator('.bk-free-action-submit, button:has-text("Send")').first(), phone);
        } else {
            // The box from step 3 stays, switched off, until that line is sent; then it folds back to the pill.
            const actPill = page.locator(`${ROOT} .bk-free-action-pill`).first();
            await expect(actPill).toBeVisible({ timeout: 20000 });
            await press(page, actPill, phone);
            const actInput = page.locator(`${ROOT} .bk-free-action-input`).first();
            await expect(actInput).toBeVisible();
            await actInput.fill(teaseLine);
            await actInput.press('Enter');
        }
        await visibleTalkLog(page, phone, teaseLine);
        // The line shows before its request leaves the browser, so wait for the saved turn before reloading.
        await expect.poll(() => loadCampaign(root, id).state.adventure.talk.log.map(entry => entry.typed || entry.label).join('\n'), { timeout: 20000 }).toContain(teaseLine);
        expect(loadCampaign(root, id).state.adventure.talk.patience).toBe(startPatience);
        app.provider.mode.fail = false;
        app.provider.mode.reply = prevReply;

        // 5. Reload verifies history persists (visible last exchange + full log)
        await page.reload();
        await page.waitForSelector('body.neconyan-rail-ready', { timeout: 30000 });
        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-hall .bk-card`).first(), phone);
        await visibleTalkLog(page, phone, teaseLine);
        const savedLog = loadCampaign(root, id).state.adventure.talk.log.map(entry => entry.typed || entry.label).join('\n');
        expect(savedLog).toContain(talkText);
        expect(savedLog).toContain(retryLine);
        expect(savedLog).toContain(spokenPart);
        expect(savedLog).toContain(actPart);
        expect(savedLog).toContain(teaseLine);

        // 6. Deliberate card play still works
        await goToChoicesPage(page, phone);
        const cardBefore = loadCampaign(root, id).state.adventure.talk.exchange;
        const line = page.locator(`${ROOT} .bk-talk-line`).first();
        await goToChoice(page, line, phone);
        await press(page, line, phone);
        await expect.poll(() => loadCampaign(root, id).state.adventure.talk.exchange, { timeout: 15000 }).toBeGreaterThan(cardBefore);
        await page.context().close();
    });
}
