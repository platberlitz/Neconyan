/* global document, getComputedStyle */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { MODEL, test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, chooseBest, goToSetupStep, layoutProblems, openAccount, openMode, press, screenshot, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

// Proves both Boxes & Kitties upgrades end-to-end:
// (a) Real-time VN streaming renders live .bk-bubble nodes and updates stage actor sprites
//     BEFORE the LLM SSE response closes, even when Proofreader is active, then reconciles
//     smoothly into the sealed turn without jumping or flickering.
// (b) NPC asides (@aside <npcId> (<expr>):) render under the NPC's nameplate, portrait,
//     expression, and subtle Aside chip (not Beau, and with no Beau kaomoji) in both
//     Table and sealed Chronicle views.

test.describe.configure({ mode: 'serial' });

// Use a real bundled transparent WebP sprite so upload validation succeeds and screenshots show a crisp actor.
const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const NPC_SPRITE_DATA_URL = `data:image/webp;base64,${fs.readFileSync(
    path.resolve(TEST_DIR, '../public/img/boxes-and-kitties/core/gm-bella-neutral.webp'),
).toString('base64')}`;

async function startCrownCampaign(page, { phone, name = 'Pippa Briar' }) {
    await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
    const crownPick = page.locator(`${ROOT} .bk-scn-gallery .bk-scn-card[data-scenario-id='crown-of-thistles'] .bk-scn-pick`);
    await crownPick.scrollIntoViewIfNeeded();
    await press(page, crownPick, phone);
    await expect(crownPick).toHaveAttribute('aria-checked', 'true');
    await goToSetupStep(page, 'gm', phone);
    const beau = page.locator(`${ROOT} .bk-gm-card[data-bk-gm='beau']`);
    if (await beau.count()) {
        await press(page, beau, phone);
        await expect(beau).toHaveAttribute('aria-checked', 'true');
    }
    await goToSetupStep(page, 'character', phone);
    await page.locator('#bk-setup-name').fill(name);
    await goToSetupStep(page, 'rules', phone);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='alley-cat']`), phone);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), phone);
    await goToSetupStep(page, 'terms', phone);
    await press(page, page.locator('#bk-setup-accept'), phone);
    const begin = page.locator(`${ROOT} .bk-begin`);
    await expect(begin).toBeEnabled();
    await press(page, begin, phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
    await settleCssTransitions(page);
}

for (const device of ['phone', 'desktop']) {
    test(`live VN bubble + stage sprite mid-stream and NPC aside on ${device}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const phone = device === 'phone';
        let activeNpc = { id: 'wil-harrow', name: 'Wil Harrow' };
        let streamHeld = false;
        let sawProofreader = false;
        let finishNarrationStream = null;

        app.provider.mode.streamReply = body => {
            const prompt = (body.messages || []).map(message => String(message?.content || '')).join('\n');
            if (/Narrate this turn:/i.test(prompt)) {
                streamHeld = true;
                return {
                    first: `@say ${activeNpc.id} (grim): The moonlit hedge-gate groans as the brass latch catches in the rain.`,
                    rest: `\n@narrate: Cold rain sweeps across the lantern stones while the iron gate shifts on its hinges.\n@aside ${activeNpc.id} (smug): Still thinks the rusted bolt will hold.\n@aside: Beau watches the rain pool along the flagstones with polite alarm (´・ω・\`)`,
                };
            }
            if (/Open the story\./i.test(prompt)) {
                return {
                    first: '@narrate: Rain taps against the lanterns outside Saint Ailsa.',
                    rest: '\n@aside: Ready at the gate whenever you are (´・ω・`)',
                };
            }
            return { first: '@narrate: The lantern steadies.', rest: '' };
        };

        app.provider.mode.reply = body => {
            const prompt = (body.messages || []).map(message => String(message?.content || '')).join('\n');
            let content = '{}';
            if (/prose editor for a tabletop visual novel|proofread|copy-edit|copy editor/i.test(prompt)) {
                sawProofreader = true;
                content = [
                    `@say ${activeNpc.id} (grim): The moonlit hedge-gate creaks as the wet brass latch bites in the rain.`,
                    '@narrate: Cold rain sweeps across the lantern stones while the iron gate shifts on its hinges.',
                    `@aside ${activeNpc.id} (smug): Still thinks the rusted bolt will hold.`,
                    '@aside: Beau watches the rain pool along the flagstones with polite alarm (´・ω・`)',
                ].join('\n');
            } else if (/Open the story\./i.test(prompt)) {
                content = '@narrate: Rain taps against the lanterns outside Saint Ailsa.\n@aside: Ready at the gate whenever you are (´・ω・`)';
            } else if (/epilogue|final/i.test(prompt)) {
                content = '@narrate: The lamps dim across the courtyard as the chronicle closes.';
            } else if (/scene plan|beat/i.test(prompt) && /bullet/i.test(prompt)) {
                content = '- The hedge-gate catches in the rain.\n- Wil Harrow mutters under his breath.\n- Beau observes from the flagstones.';
            }
            return {
                id: 'bk-live-reply',
                object: 'chat.completion',
                model: body.model || MODEL,
                choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
            };
        };

        const { page } = await openAccount(app, {
            phone,
            activeConnection: true,
            configureSettings: saved => {
                saved.main_api = 'openai';
                saved.oai_settings = {
                    ...saved.oai_settings,
                    chat_completion_source: 'custom',
                    custom_url: app.provider.url,
                    custom_model: MODEL,
                    stream_openai: true,
                };
            },
        });
        await openMode(page);

        // Enable live streaming and Proofreader in B&K settings to verify Proofreader no longer blocks live streaming.
        await page.evaluate(async () => {
            const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
            const api = createApi();
            const current = await api.settings();
            await api.putSettings(current.revision, {
                streamStory: true,
                prose: { polishMode: 'proofreader' },
            });
        });

        // Release opening stream automatically when it arrives.
        const openingPoll = (async () => {
            for (let i = 0; i < 120; i += 1) {
                if (typeof app.provider.mode.finishStream === 'function' && !streamHeld) {
                    const release = app.provider.mode.finishStream;
                    app.provider.mode.finishStream = null;
                    release();
                    break;
                }
                await delay(100);
            }
        })();

        await startCrownCampaign(page, { phone });
        await openingPoll;

        // Inspect the active campaign's real NPC id and upload a stage sprite so stage actor updates visibly.
        const campaignMeta = await page.evaluate(async spriteData => {
            const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
            const api = createApi();
            const overview = await api.overview();
            const campaign = overview.active?.[0];
            if (!campaign?.id) throw new Error('Expected active campaign');
            const view = await api.campaign(campaign.id);
            const npc = (view.state?.npcs || []).find(entry => entry?.id) || { id: 'wil-harrow', name: 'Wil Harrow' };
            await api.uploadCampaignAsset(campaign.id, {
                kind: 'sprite',
                slot: `cast:${npc.id}`,
                data: spriteData,
                mime: 'image/webp',
                label: `${npc.name || npc.id} sprite`,
            });
            return { campaignId: campaign.id, npcId: npc.id, npcName: npc.name || 'Wil Harrow' };
        }, NPC_SPRITE_DATA_URL);
        activeNpc = { id: campaignMeta.npcId, name: campaignMeta.npcName };

        // Return to Hall and re-enter the campaign so the uploaded cast sprite is present in view.art.actorSprites before streaming starts.
        await press(page, page.locator(`${ROOT} .bk-back`), phone);
        const campaignCard = page.locator(`${ROOT} [data-campaign-id='${campaignMeta.campaignId}']`).first();
        await expect(campaignCard).toBeVisible({ timeout: 15000 });
        await press(page, campaignCard, phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await waitForChoices(page);

        // Start a turn: streamReply will send beat 0 and PAUSE before [DONE].
        app.provider.mode.finishStream = null;
        streamHeld = false;
        await chooseBest(page, phone);

        // Wait until the provider has flushed beat 0 and is paused mid-stream.
        await expect.poll(() => Boolean(streamHeld && typeof app.provider.mode.finishStream === 'function'), {
            timeout: 20000,
            message: 'provider paused mid-stream after beat 0',
        }).toBe(true);
        finishNarrationStream = app.provider.mode.finishStream;
        app.provider.mode.finishStream = null;

        // (a) Mid-stream assertions BEFORE SSE closes:
        // Real .bk-bubble is visible on screen with the NPC's speaker key, expression, text, and streaming caret.
        const liveBubble = page.locator(`${ROOT} .bk-bubble[data-bk-live='true'][data-bk-speaker='${activeNpc.id}']`);
        await expect(liveBubble).toBeVisible({ timeout: 15000 });
        await expect(liveBubble.locator('.bk-bubble-name')).toHaveText(activeNpc.name);
        await expect(liveBubble.locator('.bk-bubble-expr')).toHaveText('Grim');
        await expect(liveBubble.locator('.bk-bubble-body')).toContainText('brass latch catches in the rain');
        await expect(liveBubble).toHaveAttribute('data-bk-speaker-key', /^npc:/);
        await expect(liveBubble.locator('.bk-live-caret')).toBeVisible();

        // Compact status dock is visible without yanking into a prose-free full working page.
        await expect(page.locator(`${ROOT} .bk-working[data-bk-compact='true']`)).toBeVisible();

        // Stage actor sprite updates in real time to the speaking NPC BEFORE the turn seals!
        const stageActor = page.locator(`${ROOT} .bk-stage-actors [data-bk-speaker='${activeNpc.id}']`);
        await expect(stageActor).toBeVisible({ timeout: 10000 });
        await expect(stageActor).toHaveAttribute('data-bk-role', 'npc');
        await expect(page.locator(`${ROOT} .bk-stage`)).toHaveAttribute('data-bk-actor-role', 'npc');

        // Confirm the provider stream is STILL open while we captured all live assertions.
        expect(typeof finishNarrationStream).toBe('function');
        await screenshot(page, info, `live-stream-midstream-${device}`);

        // Release the SSE response -> Proofreader runs -> surgical beat-replace -> turn seals.
        app.provider.mode.streamReply = null;
        finishNarrationStream();
        await waitForChoices(page);
        await settleCssTransitions(page);
        expect(sawProofreader).toBe(true);

        // Live -> sealed reconciliation: page 0 shows the Proofreader-polished beat 0 cleanly (no caret left behind).
        const sealedSay = page.locator(`${ROOT} .bk-bubble[data-bk-tag='say'][data-bk-speaker='${activeNpc.id}']`).first();
        await expect(sealedSay).toBeVisible({ timeout: 15000 });
        await expect(sealedSay.locator('.bk-bubble-body')).toContainText('wet brass latch bites in the rain');
        await expect(sealedSay.locator('.bk-live-caret')).toHaveCount(0);

        // (b) Step through the story pages to find the NPC aside bubble and verify it renders under the NPC, NOT Beau.
        const nextBtn = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
        for (let step = 0; step < 6; step += 1) {
            const visibleAside = await page.locator(`${ROOT} .bk-page[data-bk-active='true'] .bk-bubble[data-bk-tag='aside'][data-bk-speaker='${activeNpc.id}']`).count();
            if (visibleAside) break;
            if (await nextBtn.isVisible() && await nextBtn.isEnabled()) {
                await press(page, nextBtn, phone);
            } else {
                break;
            }
        }
        const npcAside = page.locator(`${ROOT} .bk-bubble[data-bk-tag='aside'][data-bk-speaker='${activeNpc.id}']`).first();
        await expect(npcAside).toBeVisible({ timeout: 10000 });
        await expect(npcAside).toHaveAttribute('data-bk-role', 'npc');
        await expect(npcAside.locator('.bk-bubble-name')).toHaveText(activeNpc.name);
        await expect(npcAside.locator('.bk-bubble-expr')).toHaveText('Smug');
        await expect(npcAside.locator('.bk-bubble-badge[data-bk-badge="aside"]')).toHaveText('Aside');
        const npcAsideText = await npcAside.locator('.bk-bubble-body').textContent();
        expect(npcAsideText).toContain('Still thinks the rusted bolt will hold.');
        expect(npcAsideText).not.toMatch(/[´ω✧]/);
        // Wave 2: the aside sits in its own Aside box, with the interrupted line faded beneath it and no overlap.
        const asideBox = page.locator(`${ROOT} .bk-page[data-bk-active='true'] .bk-aside-box`).first();
        await expect(asideBox).toBeVisible();
        await expect(asideBox).toHaveAttribute('role', 'note');
        await expect(asideBox).toHaveAttribute('aria-label', `Aside from ${activeNpc.name}`);
        await expect(asideBox.locator(`.bk-bubble[data-bk-speaker='${activeNpc.id}']`)).toHaveCount(1);
        await page.waitForTimeout(450);
        const asideGeometry = await page.evaluate((root) => {
            const page = document.querySelector(`${root} .bk-page[data-bk-active='true']`);
            const box = page?.querySelector('.bk-aside-box')?.getBoundingClientRect();
            const contextEl = page?.querySelector('.bk-bubble--context');
            const context = contextEl?.getBoundingClientRect();
            const pageRect = page?.getBoundingClientRect();
            const overlap = box && context ? Math.max(0, Math.min(box.bottom, context.bottom) - Math.max(box.top, context.top)) * Math.max(0, Math.min(box.right, context.right) - Math.max(box.left, context.left)) : 0;
            return {
                hasContext: Boolean(contextEl),
                contextHidden: contextEl?.getAttribute('aria-hidden') || '',
                contextOpacity: contextEl ? Number.parseFloat(getComputedStyle(contextEl).opacity) : 1,
                overlap,
                inside: box && pageRect ? box.left >= pageRect.left - 1 && box.right <= pageRect.right + 1 : false,
                width: box?.width || 0,
            };
        }, ROOT);
        expect(asideGeometry.hasContext).toBe(true);
        expect(asideGeometry.contextHidden).toBe('true');
        expect(asideGeometry.contextOpacity).toBeLessThan(0.8);
        expect(asideGeometry.overlap).toBe(0);
        expect(asideGeometry.inside).toBe(true);
        expect(asideGeometry.width).toBeGreaterThan(160);
        await screenshot(page, info, `npc-aside-table-${device}`);

        // Verify Beau's own GM aside still renders separately under Beau without an Aside character badge.
        for (let step = 0; step < 4; step += 1) {
            const visibleGmAside = await page.locator(`${ROOT} .bk-page[data-bk-active='true'] .bk-bubble[data-bk-tag='aside'][data-bk-role='gm']`).count();
            if (visibleGmAside) break;
            if (await nextBtn.isVisible() && await nextBtn.isEnabled()) {
                await press(page, nextBtn, phone);
            } else {
                break;
            }
        }
        const gmAside = page.locator(`${ROOT} .bk-bubble[data-bk-tag='aside'][data-bk-role='gm']`).first();
        await expect(gmAside).toBeVisible({ timeout: 10000 });
        await expect(gmAside.locator('.bk-bubble-badge[data-bk-badge="aside"]')).toHaveCount(0);
        expect(await layoutProblems(page)).toEqual([]);

        // Seal the campaign and verify the NPC aside renders cleanly inside the Chronicle via the bubble path.
        app.provider.mode.streamReply = null;
        await page.evaluate(async id => {
            const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
            const api = createApi();
            const view = await api.campaign(id);
            await api.forfeit(id, { seq: view.state.seq, confirm: 'forfeit' });
        }, campaignMeta.campaignId);

        // Wait until the campaign is sealed into the archive (forfeit runs epilogue + seal).
        await expect.poll(() => page.evaluate(async id => {
            const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
            const api = createApi();
            const archive = await api.archive();
            return (archive?.items || []).some(item => item?.id === id);
        }, campaignMeta.campaignId), {
            timeout: 30000,
            message: 'forfeited campaign sealed into archive',
        }).toBe(true);

        // Open Chronicle view from Hall (or Ending screen) and check Turn 1's NPC aside bubble.
        const readChronicleBtn = page.locator(`${ROOT} button:has-text("Read the Chronicle"), ${ROOT} button:has-text("Read Chronicle")`).first();
        if (await readChronicleBtn.isVisible().catch(() => false)) {
            await press(page, readChronicleBtn, phone);
        } else {
            await press(page, page.locator(`${ROOT} .bk-back`).first(), phone);
            const archiveCard = page.locator(`${ROOT} [data-chronicle-id='${campaignMeta.campaignId}']`).first();
            await expect(archiveCard).toBeVisible({ timeout: 15000 });
            await press(page, archiveCard, phone);
        }
        await expect(page.locator(`${ROOT} .bk-chronicle`)).toBeVisible({ timeout: 15000 });

        const chronNext = page.locator(`${ROOT} .bk-chronicle-pager .bk-pager-next`);
        for (let step = 0; step < 8; step += 1) {
            if (await page.locator(`${ROOT} .bk-chronicle .bk-page[data-bk-active='true'] .bk-bubble[data-bk-tag='aside'][data-bk-speaker='${activeNpc.id}']`).count()) break;
            if (await chronNext.isVisible() && await chronNext.isEnabled()) {
                await press(page, chronNext, phone);
            } else {
                break;
            }
        }
        const chronAside = page.locator(`${ROOT} .bk-chronicle .bk-page[data-bk-active='true'] .bk-bubble[data-bk-tag='aside'][data-bk-speaker='${activeNpc.id}']`).first();
        await expect(chronAside).toBeVisible({ timeout: 10000 });
        await expect(chronAside).toHaveAttribute('data-bk-role', 'npc');
        await expect(page.locator(`${ROOT} .bk-chronicle .bk-page[data-bk-active='true'] .bk-aside-box[role='note'] .bk-bubble[data-bk-speaker='${activeNpc.id}']`).first()).toBeVisible();
        await expect(chronAside.locator('.bk-bubble-name')).toHaveText(activeNpc.name);
        await expect(chronAside.locator('.bk-bubble-badge[data-bk-badge="aside"]')).toHaveText('Aside');
        await expect(chronAside.locator('.bk-bubble-body')).toContainText('Still thinks the rusted bolt will hold.');
        await chronAside.scrollIntoViewIfNeeded();
        await settleCssTransitions(page);
        await screenshot(page, info, `npc-aside-chronicle-${device}`);
    });
}
