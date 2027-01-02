/* global window */
import fs from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, chooseBest, currentTurnNumber, goToChoice, goToChoicesPage, goToSetupStep, layoutProblems, openAccount, openMode, press, screenshot, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';
import { enableBkLiveChoices } from './boxes-and-kitties-live-choices-e2e-adapter.js';
import { commitEvents, loadCampaign, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignsDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { campaignSeed } from '../src/boxes-and-kitties/store/secret.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';

// Optional AI-written Story so far: automatic summary stays the default with zero
// extra model calls; opening Story so far offers an explicit Write with AI control
// with model/cost clarity, review, discard/accept, persistence across reload and
// continuation into later turns on phone and desktop.

test.describe.configure({ mode: 'serial' });

const OPENING_LINE = 'Rain drums across the harbour stones as the lantern clerk unlatches the iron gate.';
const TURN_LINE = 'Pip steps onto the slick jetty and counts the moorings one by one under the fog.';
const FIRST_AI_SUMMARY = 'Pip reached the harbour gate in the rain and walked the slick jetty, counting the moorings beneath the fog.\n\nThe lantern clerk kept watch from the quay while Pip marked the loose chain beside the third piling.';
const SECOND_AI_SUMMARY = 'Pip entered the rain-swept harbour and walked the slick jetty, counting every mooring in the fog.\n\nNo oath was forgotten at the quay, and the third piling held the loose iron chain.';

function createSummaryMockReply(seenRequests, state) {
    return body => {
        const prompt = (body.messages || []).map(message => String(message?.content || '')).join('\n');
        const isSummary = /Rewrite the story played so far as the Story so far/.test(prompt);
        seenRequests.push({
            kind: isSummary ? 'summary' : 'other',
            max_tokens: body.max_tokens,
            prompt,
        });
        let visible;
        if (isSummary) {
            state.summaryCount += 1;
            visible = state.summaryCount === 1 ? FIRST_AI_SUMMARY : SECOND_AI_SUMMARY;
        } else if (/Open the story\./.test(prompt)) {
            visible = `${OPENING_LINE} The harbour bell tolls once behind Pip as the fog rolls in.`;
        } else if (/Narrate this turn:/.test(prompt)) {
            visible = `${TURN_LINE} A brass ring glints on the third piling where a moored skiff rocks in the swell.`;
        } else if (/scene plan|beat/i.test(prompt) && /bullet/i.test(prompt)) {
            visible = '- The harbour fog settles around the quay.\n- Pip inspects the third piling.\n- Another clue waits by the skiff.';
        } else {
            visible = '{}';
        }
        return {
            id: `bk-summary-${seenRequests.length}`,
            object: 'chat.completion',
            model: body.model || 'mewmory-writer',
            choices: [{
                index: 0,
                message: { role: 'assistant', content: visible },
                finish_reason: 'stop',
            }],
        };
    };
}

for (const device of ['phone', 'desktop']) {
    test(`player can draft, discard, accept, reload and continue with an AI Story so far on ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const phone = device === 'phone';
        const seenRequests = [];
        const replyState = { summaryCount: 0 };
        app.provider.mode.reply = createSummaryMockReply(seenRequests, replyState);

        try {
            enableBkLiveChoices(app.provider);
            const account = await app.account({
                phone,
                seedConversation: false,
                activeConnection: true,
                configureSettings: saved => {
                    saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
                    saved.oai_settings.openai_max_tokens = 300;
                    saved.oai_settings.openai_max_context = 256000;
                },
            });
            const page = await account.open({ workspace: false, timeout: 30000 });
            await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
            await openMode(page);
            await beginCampaign(page, { phone, name: 'Pip Harbor', tier: 'alley-cat', length: 'short' });

            // Play one turn; automatic Story so far must not trigger any AI summary call.
            const beforeTurn = await currentTurnNumber(page);
            await chooseBest(page, phone);
            await expect.poll(() => currentTurnNumber(page), { timeout: 30000 }).toBeGreaterThan(beforeTurn);
            await waitForChoices(page);
            await settleCssTransitions(page);
            expect(seenRequests.filter(req => req.kind === 'summary')).toHaveLength(0);

            // Open Story so far and verify the explicit Write with AI control + cost disclosure.
            const relogButton = page.locator(`${ROOT} button[aria-label='Read the story so far']`);
            await press(page, relogButton, phone);
            const dialog = page.locator(`${ROOT} dialog.popup.bk-relog`);
            await expect(dialog).toBeVisible();
            const history = dialog.locator('.bk-relog-body');
            const latest = history.locator('.bk-entry').last();
            await expect(latest).toHaveAttribute('data-turn', String(await currentTurnNumber(page)));
            await expect(latest.locator('.bk-bubble').last()).toBeInViewport();
            expect(await history.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(1);
            const summarySection = dialog.locator('.bk-relog-summary');
            await expect(summarySection).toBeVisible();
            await expect(summarySection).toContainText('Automatic summary is on. No extra model calls are made unless you ask.');
            await expect(summarySection).toContainText('Your model provider may charge for this call.');
            const writeButton = summarySection.locator('.bk-relog-ai-btn');
            await expect(writeButton).toBeEnabled();
            await expect(writeButton).toHaveText('Write with AI');
            expect((await writeButton.boundingBox()).height).toBeGreaterThanOrEqual(44);
            expect(await layoutProblems(page)).toEqual([]);
            await screenshot(page, info, `story-summary-default-${device}`);

            // Draft first AI summary, review it, then Discard - automatic summary stays intact.
            await press(page, writeButton, phone);
            const draftBox = summarySection.locator('.bk-relog-summary-draft');
            await expect(draftBox).toBeVisible({ timeout: 30000 });
            await expect(draftBox).toContainText('loose chain beside the third piling');
            const acceptButton = summarySection.locator('.bk-relog-ai-accept');
            const discardButton = summarySection.locator('.bk-relog-ai-discard');
            await expect(acceptButton).toBeVisible();
            await expect(discardButton).toBeVisible();
            const acceptBox = await acceptButton.boundingBox();
            const discardBox = await discardButton.boundingBox();
            expect(Math.abs(acceptBox.width - discardBox.width)).toBeLessThanOrEqual(2);
            expect(await layoutProblems(page)).toEqual([]);
            await screenshot(page, info, `story-summary-review-${device}`);

            await press(page, discardButton, phone);
            await expect(draftBox).toHaveCount(0);
            await expect(summarySection).toContainText('Draft discarded. Your Story so far is unchanged.');
            await expect(summarySection).toContainText('Automatic summary is on. No extra model calls are made unless you ask.');

            // Draft again and Accept; check output floor on the captured summary request.
            await press(page, writeButton, phone);
            await expect(draftBox).toBeVisible({ timeout: 30000 });
            await expect(draftBox).toContainText('No oath was forgotten at the quay');
            await press(page, acceptButton, phone);
            await expect(summarySection.locator('.bk-relog-summary-text')).toContainText('No oath was forgotten at the quay');
            await expect(summarySection).toContainText('Through turn 1');
            await expect(summarySection.locator('.bk-relog-ai-btn')).toHaveText('Rewrite with AI');
            expect(await layoutProblems(page)).toEqual([]);
            await screenshot(page, info, `story-summary-accepted-${device}`);

            const summaryReqs = seenRequests.filter(req => req.kind === 'summary');
            expect(summaryReqs).toHaveLength(2);
            for (const req of summaryReqs) {
                expect(req.max_tokens).toBeGreaterThanOrEqual(16384);
                expect(req.prompt).toContain(TURN_LINE);
            }

            // Close, reload the page, re-open the campaign and verify the accepted summary persisted.
            await press(page, dialog.locator('.bk-relog-close'), phone);
            await expect(dialog).toHaveCount(0);
            await page.reload({ waitUntil: 'domcontentloaded' });
            await expect(page.locator('body.neconyan-rail-ready')).toHaveCount(1, { timeout: 60000 });
            await page.waitForFunction('Boolean(window.NeconyanShell && window.NeconyanShell.activateMode)', undefined, { timeout: 60000 });
            await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
            await openMode(page);
            await press(page, page.locator(`${ROOT} .bk-cards .bk-card`).first(), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
            await waitForChoices(page);
            await press(page, page.locator(`${ROOT} button[aria-label='Read the story so far']`), phone);
            await expect(page.locator(`${ROOT} dialog.popup.bk-relog .bk-relog-summary-text`)).toContainText('No oath was forgotten at the quay');
            await press(page, page.locator(`${ROOT} dialog.popup.bk-relog .bk-relog-close`), phone);

            // Play the next turn and confirm the accepted AI summary reaches the outgoing model prompt.
            const beforeNext = seenRequests.length;
            const turnBeforeNext = await currentTurnNumber(page);
            await chooseBest(page, phone);
            await expect.poll(() => currentTurnNumber(page), { timeout: 30000 }).toBeGreaterThan(turnBeforeNext);
            await waitForChoices(page);
            const nextTurnReqs = seenRequests.slice(beforeNext).filter(req => req.kind === 'other');
            expect(nextTurnReqs.some(req => req.prompt.includes('No oath was forgotten at the quay'))).toBe(true);
        } finally {
            app.provider.mode.reply = null;
        }
    });
}

test('Story so far disables Write with AI cleanly when no Storyteller model is connected', async ({ app }) => {
    test.setTimeout(180000);
    const { page } = await openAccount(app, {
        phone: false,
        configureSettings: saved => {
            saved.main_api = 'openai';
            saved.extension_settings = {
                ...saved.extension_settings,
                connectionManager: { profiles: [], selectedProfile: '' },
            };
            saved.oai_settings = {
                ...saved.oai_settings,
                chat_completion_source: 'custom',
                custom_url: '',
                custom_model: '',
            };
        },
    });
    await openMode(page);
    await beginCampaign(page, { phone: false, name: 'No Model', tier: 'alley-cat', length: 'short' });
    const beforeTurn = await currentTurnNumber(page);
    await chooseBest(page, false);
    await expect.poll(() => currentTurnNumber(page), { timeout: 30000 }).toBeGreaterThan(beforeTurn);
    await waitForChoices(page);

    await press(page, page.locator(`${ROOT} button[aria-label='Read the story so far']`), false);
    const summarySection = page.locator(`${ROOT} dialog.popup.bk-relog .bk-relog-summary`);
    await expect(summarySection).toBeVisible();
    await expect(summarySection.locator('.bk-relog-ai-btn')).toBeDisabled();
    await expect(summarySection).toContainText('No Storyteller model is connected. Pick one in Connections to write a Story so far with AI.');
});

const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
    'base64',
);

async function seedPresentTalk(app, page, phone) {
    const root = featureRoot(path.join(app.dataRoot, 'default-user'));
    const ids = readdirSync(campaignsDir(root), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
    expect(ids).toHaveLength(1);
    const id = ids[0];
    const loaded = loadCampaign(root, id);
    const world = readWorld(loaded.dir);
    const ada = world.sealed.cast.find(member => member.id === 'ada');
    expect(ada?.name).toBe('Ada Marsh');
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
    const turn = loaded.state.turn;
    let state = commitEvents(root, id, loaded.state, [
        { type: 'scene.updated', turn, data: { scene: { ...loaded.state.scene, location: ada.location, npcsPresent: ['ada'] } } },
    ], { campaign: loaded.campaign });
    state = commitEvents(root, id, state, [tm.offerEvent(state, game, 0)], { campaign: loaded.campaign });
    expect(state.choices.talks?.length).toBeGreaterThan(0);
    await page.evaluate(async () => { await window.NeconyanShell.activateMode('roleplay'); });
    await expect(page.locator(ROOT)).toHaveCount(0);
    await openMode(page);
    await press(page, page.locator(`${ROOT} .bk-hall .bk-card`).first(), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await goToChoicesPage(page, phone);
    await waitForChoices(page);
    await settleCssTransitions(page);
}

for (const device of ['phone', 'desktop']) {
    test(`Talk fallback shows a non-blocking context notice when the Persona exceeds the model context on ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const phone = device === 'phone';
        const seenTalkRequests = [];
        const avatars = path.join(app.dataRoot, 'default-user', 'User Avatars');
        await fs.mkdir(avatars, { recursive: true });
        await fs.writeFile(path.join(avatars, 'bk-huge.png'), TINY_PNG);
        app.provider.mode.reply = body => {
            const prompt = (body.messages || []).map(message => String(message?.content || '')).join('\n');
            if (/dialogue|conversation|spoken sentences/i.test(prompt)) seenTalkRequests.push(prompt);
            return {
                id: 'bk-talk-tight',
                object: 'chat.completion',
                model: body.model || 'mewmory-writer',
                choices: [{ index: 0, message: { role: 'assistant', content: 'The clerk nods once.' }, finish_reason: 'stop' }],
            };
        };

        try {
            enableBkLiveChoices(app.provider);
            const account = await app.account({
                phone,
                seedConversation: false,
                activeConnection: true,
                configureSettings: saved => {
                    saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
                    saved.oai_settings.openai_max_tokens = 300;
                    saved.oai_settings.openai_max_context = 32768;
                    saved.power_user.personas = { ...saved.power_user.personas, 'bk-huge.png': 'Wren Tidekeeper' };
                    saved.power_user.persona_descriptions = {
                        ...saved.power_user.persona_descriptions,
                        'bk-huge.png': {
                            description: `${'Wren remembers every tide mark and lantern signal along the quay. '.repeat(1300)}HUGE-PERSONA-TAIL.`,
                            title: 'Harbour Archivist',
                            position: 0,
                            appendices: [],
                            activeAppendices: [],
                        },
                    };
                },
            });
            const page = await account.open({ workspace: false, timeout: 30000 });
            await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
            await openMode(page);

            await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
            await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
            await goToSetupStep(page, 'character', phone);
            await press(page, page.locator(`${ROOT} .bk-persona-option[data-bk-persona='bk-huge.png']`), phone);
            await goToSetupStep(page, 'rules', phone);
            await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='alley-cat']`), phone);
            await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), phone);
            await goToSetupStep(page, 'terms', phone);
            await press(page, page.locator('#bk-setup-accept'), phone);
            await press(page, page.locator(`${ROOT} .bk-begin`), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
            await goToChoicesPage(page, phone);
            await waitForChoices(page);
            await seedPresentTalk(app, page, phone);

            const talkChip = page.locator(`${ROOT} .bk-talk-chip`).first();
            await expect(talkChip).toBeVisible({ timeout: 15000 });
            await press(page, talkChip, phone);
            // When the Persona exceeds the model context, live talk choices also fail with
            // context_too_small so only Act or speak and Leave are offered.
            const action = 'What is going on here?';
            const actBtn = page.locator(`${ROOT} .bk-talk-own ${phone ? '.bk-act-speak-pill' : '.bk-free-action-pill'}`);
            await expect(actBtn).toBeVisible({ timeout: 15000 });
            await press(page, actBtn, phone);
            const input = page.locator(phone ? `${ROOT} .bk-action-sheet textarea` : `${ROOT} .bk-talk-own #bk-free-action-input`);
            await expect(input).toBeVisible({ timeout: 15000 });
            await input.fill(action);
            if (phone) {
                await press(page, page.locator(`${ROOT} .bk-action-sheet .bk-free-action-submit`), phone);
            } else {
                await input.press('Enter');
            }

            // Wait for the server's non-blocking context_too_small notice to land over SSE.
            const notice = page.locator(`${ROOT} .bk-storyteller-notice[data-bk-notice='context_too_small']`);
            await expect(notice).toBeVisible({ timeout: 30000 });
            await expect(notice).toContainText('This talk reply');
            await expect(notice).toContainText('raise the context size or pick a larger model');
            await expect(notice).toContainText('so the prepared reply was used.');
            await expect(notice.locator('.bk-storyteller-settings')).toBeVisible();
            await expect(notice.locator('.bk-storyteller-connect')).toBeVisible();
            // The prepared fallback reply lands cleanly (no stuck Thinking state) and Talk stays playable.
            await expect(page.locator(`${ROOT} .bk-talk-wait`)).toBeHidden({ timeout: 15000 });
            // On a phone each part of the conversation has a page of its own.
            await expect(page.locator(`${ROOT} .bk-talk-log`).first()).toBeVisible();
            await expect(page.locator(`${ROOT} .bk-talk-log`).first()).toContainText(action);
            await expect(page.locator(`${ROOT} .bk-talk-log .bk-bubble .bk-say`).first()).not.toBeEmpty();
            await expect(page.locator(`${ROOT} .bk-talk-leave`)).toBeEnabled();
            expect(seenTalkRequests).toHaveLength(0);
            expect(await layoutProblems(page)).toEqual([]);
            await settleCssTransitions(page);
            await notice.scrollIntoViewIfNeeded();
            await screenshot(page, info, `talk-context-notice-${device}`);
            await fs.mkdir(path.resolve('..', 'screenshots', 'batch3', 'after'), { recursive: true });
            await page.screenshot({ path: path.resolve('..', 'screenshots', 'batch3', 'after', `talk-context-notice-${device}.png`) });

            const leave = page.locator(`${ROOT} .bk-talk-leave`);
            await goToChoice(page, leave, phone);
            await press(page, leave, phone);
            await waitForChoices(page);
        } finally {
            app.provider.mode.reply = null;
        }
    });
}
