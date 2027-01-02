/* global document, getComputedStyle, MutationObserver, requestAnimationFrame, window */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { MODEL, test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, chooseBest, goToChoice, goToSetupStep, layoutProblems, openAccount, openMode, press, screenshot, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';
import { disableBkLiveChoices, liveChoiceHttpReply } from './boxes-and-kitties-live-choices-e2e-adapter.js';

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

const LAYOUTS = ['phantom-stage', 'storybook-folio', 'classic-adv', 'nvl-overlay', 'cinema-dock', 'casebook-column', 'pantheon-plaque', 'standing-stage', 'tactical-minimal'];

for (const { device, stayOnRuling, typedMove, slowZoom, everyPage, caseName } of [
    { device: 'phone', stayOnRuling: true, caseName: 'keeps the reader in place through every chunk and fits the completed turn after a listed choice' },
    { device: 'phone', stayOnRuling: true, typedMove: true, caseName: 'keeps the reader in place through every chunk and fits the completed turn after a typed move' },
    { device: 'phone', stayOnRuling: true, slowZoom: '100%', caseName: 'keeps the page being read while a slow model writes and updates its notes at 100% text' },
    { device: 'phone', stayOnRuling: true, typedMove: true, slowZoom: '125%', caseName: 'keeps the page being read while a slow model writes and updates its notes at 125% text' },
    { device: 'phone', stayOnRuling: true, everyPage: 'views', caseName: 'keeps every word readable beside the waiting card at small text and the long wait' },
    { device: 'phone', stayOnRuling: true, everyPage: 'landscape', caseName: 'keeps every word readable beside the waiting card across sideways layouts' },
    { device: 'phone', stayOnRuling: true, everyPage: 'portrait', caseName: 'keeps every word readable beside the waiting card across upright layouts' },
    { device: 'phone', stayOnRuling: true, everyPage: 'retry', caseName: 'shows the retrying card and keeps the finished passage readable' },
    { device: 'phone', caseName: 'live VN bubble + stage sprite mid-stream and NPC aside' },
    { device: 'desktop', caseName: 'live VN bubble + stage sprite mid-stream and NPC aside' },
]) {
    test(`${caseName} on ${device}`, async ({ app }, info) => {
        test.setTimeout(everyPage ? 600000 : slowZoom ? 240000 : 180000);
        const phone = device === 'phone';
        let activeNpc = { id: 'wil-harrow', name: 'Wil Harrow' };
        let streamHeld = false;
        let adjudicatedDeclaredMove = false;
        let sawProofreader = false;
        let finishNarrationStream = null;
        let releaseNotes = null;
        let releaseChoices = null;
        let choiceTries = 0;
        const declaredMove = 'I slip the lamp behind the stone gatepost and try to lift the brass latch without letting it ring against the iron. I lean on the gate just enough to take the weight off the hinge, keep an eye on the rain-filled rut where someone has already passed, and listen for the person on the far side before I push it open.';
        const firstSentence = stayOnRuling
            ? 'The brass latch is wet, but there is fresh candle wax on the far side.'
            : 'The moonlit hedge-gate groans as the brass latch catches in the rain.';
        const chunks = stayOnRuling ? [
            firstSentence,
            'Hold the lamp low. Wait, there it goes again.',
            'Someone has a hand on the gate from the yard.',
        ] : phone ? [
            firstSentence,
            'The thin wire strains until the wet stones ring against one another. A lantern on the far side flickers twice before dropping into the grass.',
            'Beyond it the steward knocks three times and the whole court falls silent. A closed window rattles above the passage and water runs down its sill. No one reaches for the latch again while the steps echo on the other side.',
        ] : [firstSentence];
        const liveLine = chunks.join(' ');
        const narration = stayOnRuling ? 'The latch moves a second time, and the thin blue flame goes out. (・_・;)' : [
            'Cold rain sweeps across the lantern stones while the iron gate shifts on its hinges.',
            'Beyond the gate the lane bends down to a ditch, where a length of blue cloth hangs from the thorn bushes.',
            'The watchman leaves the cloth undisturbed and points instead to the tracks below the hedge.',
        ].join(' ');
        app.provider.mode.streamReply = body => {
            const prompt = (body.messages || []).map(message => String(message?.content || '')).join('\n');
            if (/Narrate this turn:/i.test(prompt)) {
                streamHeld = true;
                return {
                    first: `@say ${activeNpc.id} (grim):${phone ? '' : ` ${liveLine}`}`,
                    rest: everyPage ? '' : stayOnRuling
                        ? `\n@narrate: ${narration}\n@aside ${activeNpc.id} (thinking): They know we can hear them now.`
                        : `\n@narrate: ${narration}\n@aside ${activeNpc.id} (smug): Still thinks the rusted bolt will hold.\n@aside: Beau watches the rain pool along the flagstones with polite alarm (´・ω・\`)`,
                };
            }
            // The opening brings in the scenario's main character, or it earns a rewrite request.
            if (/Open the story\./i.test(prompt)) {
                return {
                    first: '@narrate: Rain taps against the lanterns outside Saint Ailsa as Sir Hesketh Marr lowers his lantern.',
                    rest: '\n@aside: Ready at the gate whenever you are (´・ω・`)',
                };
            }
            return { first: '@narrate: The lantern steadies.', rest: '' };
        };

        app.provider.mode.reply = async body => {
            const prompt = (body.messages || []).map(message => String(message?.content || '')).join('\n');
            let content = '{}';
            if (slowZoom && !releaseNotes && prompt.includes('Leave out a key when nothing about it changed.')) {
                await new Promise(resolve => { releaseNotes = resolve; });
            }
            // The second try for the next choices waits, with the card saying so.
            if (everyPage && /Offer the player character their next \d+ choices/.test(prompt)) {
                choiceTries += 1;
                if (choiceTries === 2) {
                    await new Promise(resolve => { releaseChoices = resolve; });
                    const retryReply = liveChoiceHttpReply(body);
                    if (retryReply) return retryReply;
                }
            }
            if (typedMove && /Adjudicate the player.s declared free action inside/i.test(prompt)) {
                adjudicatedDeclaredMove = prompt.includes(declaredMove);
                const band = prompt.match(/Allowed bands:\s*([a-z-]+)/i)?.[1];
                content = JSON.stringify({ classification: 'check', skill: 'melee', band, reason: 'The latch may jam or give the courier away.' });
            } else if (/prose editor for a tabletop visual novel|proofread|copy-edit|copy editor/i.test(prompt)) {
                sawProofreader = true;
                content = [
                    `@say ${activeNpc.id} (grim): The moonlit hedge-gate creaks as the wet brass latch bites in the rain.`,
                    `@narrate: ${narration}`,
                    `@aside ${activeNpc.id} (smug): Still thinks the rusted bolt will hold.`,
                    '@aside: Beau watches the rain pool along the flagstones with polite alarm (´・ω・`)',
                ].join('\n');
            } else if (/Open the story\./i.test(prompt)) {
                content = '@narrate: Rain taps against the lanterns outside Saint Ailsa as Sir Hesketh Marr lowers his lantern.\n@aside: Ready at the gate whenever you are (´・ω・`)';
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

        // Exercise the original live reply in the regression, and the reconciliation path in the other cases.
        await page.evaluate(async polishMode => {
            const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
            const api = createApi();
            const current = await api.settings();
            await api.putSettings(current.revision, {
                streamStory: true,
                prose: { polishMode },
            });
        }, stayOnRuling ? 'off' : 'proofreader');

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
        const campaignMeta = await page.evaluate(async ({ spriteData, asideSpeaker }) => {
            const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
            const api = createApi();
            const overview = await api.overview();
            const campaign = overview.active?.[0];
            if (!campaign?.id) throw new Error('Expected active campaign');
            const view = await api.campaign(campaign.id);
            const cast = view.state?.npcs || [];
            const npc = asideSpeaker ? cast.find(entry => entry.name === asideSpeaker) : cast.find(entry => entry.id);
            if (!npc?.id) throw new Error(`Expected NPC ${asideSpeaker || 'in active campaign'}`);
            await api.uploadCampaignAsset(campaign.id, {
                kind: 'sprite',
                slot: `cast:${npc.id}`,
                data: spriteData,
                mime: 'image/webp',
                label: `${npc.name || npc.id} sprite`,
            });
            return { campaignId: campaign.id, npcId: npc.id, npcName: npc.name };
        }, { spriteData: NPC_SPRITE_DATA_URL, asideSpeaker: stayOnRuling ? 'Seren Ashbough' : null });
        activeNpc = { id: campaignMeta.npcId, name: campaignMeta.npcName };

        // Return to Hall and re-enter the campaign so the uploaded cast sprite is present in view.art.actorSprites before streaming starts.
        await press(page, page.locator(`${ROOT} .bk-back`), phone);
        const campaignCard = page.locator(`${ROOT} [data-campaign-id='${campaignMeta.campaignId}']`).first();
        await expect(campaignCard).toBeVisible({ timeout: 15000 });
        await press(page, campaignCard, phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await waitForChoices(page);

        // Start a turn: on the phone the provider pauses after the speaker header, before the first word.
        app.provider.mode.finishStream = null;
        streamHeld = false;
        const crossing = page.locator(`${ROOT} .bk-plaque:not(.bk-offer)`).filter({ hasText: /Cross the bog by the old peat-cutters['’] marker stones/ });
        // The scene keeps its height and its people their size from the roll to the finished turn.
        if (stayOnRuling) {
            await page.evaluate(zoom => { document.documentElement.style.fontSize = zoom; }, slowZoom || (typedMove ? '125%' : ''));
            await settleCssTransitions(page);
            await page.evaluate(root => {
                const seen = new Map();
                window.bkStageSizes = { seen, stop: false, reading: false };
                const look = () => {
                    const table = document.querySelector(`${root} .bk-table-view`);
                    const slide = table?.querySelector('.bk-page[data-bk-active="true"][data-bk-page-index]');
                    const ruling = slide?.querySelector('[aria-label="Ruling"]');
                    if (slide && (ruling || window.bkStageSizes.reading)) {
                        const sample = {
                            stage: Math.round(table.querySelector('.bk-stage').getBoundingClientRect().height),
                            full: slide.classList.contains('bk-page--full-content'),
                            ruling: ruling && Math.round(ruling.getBoundingClientRect().top),
                            phase: table.dataset.bkPhase,
                            figures: [...table.querySelectorAll('.bk-actor-slot[data-bk-fit="head"]:not([hidden])')].map(slot => {
                                const { width, height } = slot.getBoundingClientRect();
                                return [slot.dataset.bkSpeaker, Math.round(width), Math.round(height)];
                            }),
                        };
                        const key = JSON.stringify(sample);
                        seen.set(key, (seen.get(key) || 0) + 1);
                    }
                    if (!window.bkStageSizes.stop) requestAnimationFrame(look);
                };
                look();
            }, ROOT);
        }
        // The waiting card's time stands still until the first words have been read beside the ruling.
        const wordsFirst = slowZoom === '100%';
        if (wordsFirst) {
            await page.evaluate(() => {
                const now = Date.now;
                const held = now.call(Date);
                window.bkClock = now;
                Date.now = () => held;
            });
        }
        if (everyPage) disableBkLiveChoices(app.provider);
        if (typedMove) {
            const compose = page.locator(`${ROOT} .bk-act-speak-pill`);
            await goToChoice(page, compose, phone);
            await press(page, compose, phone);
            await page.locator('#bk-free-action-input').fill(declaredMove);
            await press(page, page.locator(`${ROOT} .bk-free-action-submit`), phone);
        } else if (stayOnRuling && await crossing.count()) {
            await goToChoice(page, crossing, phone);
            await press(page, crossing, phone);
        } else {
            // The opening draws a subset of the authored moves, so the bog crossing may not be offered.
            await chooseBest(page, phone);
        }

        // Wait until the provider has flushed its first chunk and is paused mid-stream.
        await expect.poll(() => Boolean(streamHeld && typeof app.provider.mode.finishStream === 'function'), {
            timeout: 20000,
            message: 'provider paused mid-stream after its first chunk',
        }).toBe(true);
        finishNarrationStream = app.provider.mode.finishStream;
        app.provider.mode.finishStream = null;

        // (a) Mid-stream assertions BEFORE SSE closes:
        // Real .bk-bubble is visible on screen with the NPC's speaker key, expression, text, and streaming caret.
        const live = `.bk-bubble[data-bk-live='true'][data-bk-speaker='${activeNpc.id}']`;
        const slides = page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-page-index]`);
        const allLive = slides.locator(live);
        await expect(allLive.first()).toBeAttached({ timeout: 15000 });
        const activeSlide = slides.and(page.locator('[data-bk-active=true]'));
        const liveBubble = activeSlide.locator(live);
        const next = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
        const previous = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
        const ruling = slides.locator('.bk-ruling');
        const activeRuling = activeSlide.getByLabel('Ruling', { exact: true });
        /** The story words on the open page; empty while it shows only a ruling or a speaker's name. */
        const openWords = () => activeSlide.evaluate(slide => {
            const line = slide.querySelector('.bk-bubble:not(.bk-bubble--context) .bk-bubble-text');
            return (line?.textContent || '').replace(/[‘’]/g, '').replace(/\s+/g, ' ').trim();
        });
        const firstWords = text => text.split(' ').slice(0, 5).join(' ');
        const expectPageFits = () => expect.poll(() => activeSlide.evaluate(slide => {
            // The pager can rebuild its pages while the model writes; a page that is being replaced is measured again.
            if (!slide.parentElement) return false;
            const track = slide.parentElement.getBoundingClientRect();
            const bounds = slide.getBoundingClientRect();
            return slide.scrollHeight - slide.clientHeight <= 1
                && bounds.top >= track.top - 1 && bounds.bottom <= track.bottom + 1
                && !slide.classList.contains('bk-page--full-content');
        })).toBe(true);
        const turnTo = async target => {
            const first = Number(await target.evaluate(node => node.closest('.bk-page').dataset.bkPageIndex));
            const current = Number(await activeSlide.getAttribute('data-bk-page-index'));
            for (let i = current; i !== first; i += Math.sign(first - current)) {
                const control = first < current ? previous : next;
                await expect(control).toBeEnabled();
                await press(page, control, phone);
            }
            await expect(activeSlide).toHaveAttribute('data-bk-page-index', String(first));
        };
        let originalRoll;
        if (phone) {
            expect(page.viewportSize()).toEqual({ width: 393, height: 852 });
            // The speaker header must not turn the page on someone who has just made a choice.
            await expect(activeRuling).toBeVisible();
            originalRoll = await activeRuling.locator('.bk-die').innerText();
            if (typedMove) {
                expect(adjudicatedDeclaredMove).toBe(true);
                await expect(activeRuling.locator('.bk-roll-skill')).toHaveText('Melee');
                await expect(activeRuling.locator('.bk-free-action-text')).toHaveText(declaredMove);
            }
            if (!stayOnRuling) {
                await turnTo(allLive.locator('.bk-live-caret'));
                await expect(liveBubble.locator('.bk-live-caret')).toBeVisible();
                await expect(liveBubble.locator('.bk-bubble-text')).toHaveText('');
                await turnTo(ruling);
            } else {
                await expect(allLive.locator('.bk-bubble-text')).toHaveText('');
            }
            if (stayOnRuling) await page.evaluate(() => { window.bkStageSizes.reading = true; });
            if (wordsFirst) {
                const template = page.locator(`${ROOT} .bk-working-dock .bk-working-template`);
                app.provider.mode.writeStream(` ${chunks[0]} `);
                await expect.poll(openWords).toBe(chunks[0]);
                await expect(activeRuling, 'the ruling and the first words share a page').toBeVisible();
                await expect(template).toHaveCount(0);
                await expectPageFits();
                await screenshot(page, info, 'slow-words-before-template');
                await page.evaluate(() => { Date.now = window.bkClock; });
                await expect(template).toBeVisible({ timeout: 30000 });
                await expectPageFits();
                expect(await openWords(), 'the words being read stay on screen').toContain(firstWords(chunks[0]));
                expect(Number(await activeSlide.getAttribute('data-bk-page-index')) - Number(await ruling.evaluate(node => node.closest('.bk-page').dataset.bkPageIndex)), 'the ruling is here or one page back').toBeLessThanOrEqual(1);
                await screenshot(page, info, 'slow-words-after-template');
            }
            const cue = page.locator(`${ROOT} .bk-working-dock .bk-working-cue`);
            if (slowZoom) await expect(cue).toHaveText('Still working...', { timeout: 30000 });
            for (const chunk of wordsFirst ? chunks.slice(1) : chunks) {
                // The player reads ahead to the last page while more words arrive.
                const ahead = slowZoom === '125%' && chunk !== chunks[0];
                if (ahead) await turnTo(allLive.last());
                const wordsBefore = await openWords();
                app.provider.mode.writeStream(` ${chunk} `);
                const lastWord = chunk.split(' ').at(-1);
                await expect(allLive.locator('.bk-bubble-text').filter({ has: page.locator('.bk-live-caret') })).toContainText(lastWord);
                // Words already on screen are followed; a ruling still waiting for them stays.
                if (wordsBefore) {
                    await expect.poll(openWords).toContain(firstWords(wordsBefore));
                } else {
                    await expect(activeRuling).toBeVisible();
                    await expect(activeRuling.locator('.bk-die')).toHaveText(originalRoll);
                }
                if (stayOnRuling) await expectPageFits();
            }
        }
        const firstLive = allLive.first();
        await expect(firstLive).toBeAttached({ timeout: 15000 });
        if (phone && !stayOnRuling) await turnTo(firstLive);
        const checkedBubble = stayOnRuling ? firstLive : liveBubble;
        if (!stayOnRuling) await expect(checkedBubble).toBeVisible({ timeout: 15000 });
        await expect(checkedBubble.locator('.bk-bubble-name')).toHaveText(activeNpc.name);
        await expect(checkedBubble.locator('.bk-bubble-expr')).toHaveText('Grim');
        await expect(checkedBubble.locator('.bk-bubble-text')).toContainText(stayOnRuling ? 'The brass latch' : 'The moonlit hedge-gate');
        await expect(checkedBubble).toHaveAttribute('data-bk-speaker-key', /^npc:/);

        // Compact status dock is visible without yanking into a prose-free full working page.
        const dock = page.locator(`${ROOT} .bk-working-dock:not([hidden])`);
        await expect(dock.locator('[data-bk-compact=true]')).toBeVisible();
        if (phone && !stayOnRuling) {
            const pageCount = await slides.count();
            expect(pageCount).toBeGreaterThan(1);
            const words = [];
            for (let i = 0; i < pageCount; i += 1) {
                await expectPageFits();
                await expect(liveBubble.locator('.bk-bubble-name')).toHaveText(activeNpc.name);
                await expect(liveBubble.locator('.bk-bubble-expr')).toHaveText('Grim');
                words.push((await liveBubble.locator('.bk-bubble-text').innerText()).replace(/^‘|’$/g, ''));
                if (await liveBubble.locator('.bk-live-caret').count()) break;
                await expect(next).toBeEnabled();
                await press(page, next, phone);
            }
            expect(words.join(' ').replace(/\s+/g, ' ').trim()).toBe(liveLine);
            await expect(liveBubble).toContainText('echo on the other side.');
            await expect(previous).toBeEnabled();
            await press(page, previous, phone);
            await expect(next).toBeEnabled();
            await press(page, next, phone);
        }
        if (!stayOnRuling) {
            await expect(liveBubble.locator('.bk-live-caret')).toBeVisible();
            // The stage updates to the speaking NPC before the turn seals.
            const stageActor = page.locator(`${ROOT} .bk-stage-actors [data-bk-speaker='${activeNpc.id}']`);
            await expect(stageActor).toBeVisible({ timeout: 10000 });
            await expect(stageActor).toHaveAttribute('data-bk-role', 'npc');
            await expect(page.locator(`${ROOT} .bk-stage`)).toHaveAttribute('data-bk-actor-role', 'npc');
        }

        // Reading the reply, not the ruling, while the waiting card is at its tallest.
        const readingHolds = async expectedSize => {
            await expectPageFits();
            await expect(activeSlide.locator('.bk-bubble-text')).toContainText('The brass latch is wet');
            await expect.poll(() => page.locator(`${ROOT} .bk-table-view`).evaluate(table => {
                const tabs = table.querySelector('.bk-tabs').getBoundingClientRect().top;
                const reachable = control => {
                    const box = control.getBoundingClientRect();
                    return box.height >= 43 && box.bottom <= tabs + 1 && box.right <= window.innerWidth
                        && control.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
                };
                return ['.bk-working-template', '.bk-story-pager .bk-pager-prev', '.bk-story-pager .bk-pager-next'].filter(control => !reachable(table.querySelector(control)));
            }), 'the house template and the page buttons stay above the tabs').toEqual([]);
            let size;
            await expect.poll(() => page.locator(`${ROOT} .bk-table-view`).evaluate(table => {
                const text = table.querySelector('.bk-page[data-bk-active=true] .bk-bubble-text');
                return text?.textContent.includes('The brass latch is wet') && text.getClientRects().length
                    ? getComputedStyle(text).fontSize : '';
            }).then(value => {
                size = value;
                return expectedSize ? value === expectedSize : Boolean(value);
            }), 'the visible words on the active page keep their font size').toBe(true);
            return size;
        };
        // After a minute the card says more. The page's clock runs ahead instead of the test waiting for it.
        const longNoteHolds = async name => {
            await page.evaluate(() => {
                const now = Date.now;
                window.bkClock = now;
                Date.now = () => now.call(Date) + 60000;
            });
            await expect(page.locator(`${ROOT} .bk-working-cue`)).toHaveText('Taking longer than usual: you can keep waiting or switch to the house template.');
            await readingHolds(textSize);
            const timer = page.locator(`${ROOT} .bk-working-dock .bk-working-timer`);
            await expect(timer).toHaveText(/^\d+m \d+s$/);
            await expect.poll(() => timer.evaluate(node => {
                const dock = node.closest('.bk-working-dock');
                const card = dock.getBoundingClientRect();
                const linesOf = element => {
                    const words = document.createRange();
                    words.selectNodeContents(element);
                    return [...words.getClientRects()];
                };
                const inCard = box => box.width > 0 && box.left >= card.left - 1 && box.right <= card.right + 1
                    && box.top >= card.top - 1 && box.bottom <= card.bottom + 1;
                const time = linesOf(node);
                return {
                    timerLines: new Set(time.map(box => Math.round(box.top))).size,
                    whole: [...time, ...linesOf(dock.querySelector('.bk-working-label')), dock.querySelector('.bk-working-template').getBoundingClientRect()].every(inCard),
                };
            }), 'the time stays on one line, with the label and the house template on the card').toEqual({ timerLines: 1, whole: true });
            await screenshot(page, info, name);
            await page.evaluate(() => { Date.now = window.bkClock; });
        };
        let textSize;
        if (slowZoom) {
            await expect(page.locator('link[href*="boxes-and-kitties-studio"]'), 'a story opened without the studio').toHaveCount(0);
            await turnTo(allLive.filter({ hasText: 'The brass latch is wet' }).first());
            await expect(page.locator(`${ROOT} .bk-working-cue`)).toHaveText('Still working...');
            textSize = await readingHolds();
            await screenshot(page, info, `slow-writing-${parseInt(slowZoom)}`);
            await longNoteHolds(`slow-writing-minute-${parseInt(slowZoom)}`);
        }

        const asideLine = 'They know we can hear them now.';
        const plain = text => text.replace(/[‘’\s]/g, '');
        /** Reads every page with Next alone and checks what a reader sees on each. */
        const readBesideCard = async (view, { writing = true } = {}) => {
            await expect(async () => {
                while (await previous.isEnabled()) await press(page, previous, phone);
                await expect(activeSlide).toHaveAttribute('data-bk-page-index', '0', { timeout: 1000 });
            }).toPass({ timeout: 20000 });
            const read = [];
            const places = new Set();
            for (let turned = 0; turned < 60; turned += 1) {
                if (await activeSlide.getAttribute('data-bk-page-kind') === 'choices') break;
                await expect.poll(() => activeSlide.evaluate((slide, writing) => {
                    const table = slide.closest('.bk-table-view');
                    const problems = [];
                    if (slide.scrollHeight > slide.clientHeight + 1) problems.push(`${slide.scrollHeight - slide.clientHeight} px do not fit the page`);
                    if (table.querySelector('.bk-scroll').scrollTop) problems.push('the table is scrolled');
                    for (const name of slide.querySelectorAll('.bk-bubble-name')) {
                        if (name.scrollWidth > name.clientWidth + 1) problems.push(`the name ${name.textContent} is cut`);
                    }
                    for (const text of slide.querySelectorAll('.bk-bubble-text')) {
                        const words = document.createRange();
                        words.selectNodeContents(text);
                        const lines = [...words.getClientRects()].filter(box => box.width > 1 && box.height > 1);
                        if (!lines.length) problems.push('a page of speech without words');
                        for (const line of lines) {
                            for (const down of [0.3, 0.7]) {
                                const top = document.elementFromPoint(line.left + Math.min(line.width / 2, 40), line.top + line.height * down);
                                if (!text.closest('.bk-bubble').contains(top)) problems.push(`${top?.className || 'nothing'} lies over: ${text.textContent.slice(0, 40)}`);
                            }
                        }
                    }
                    const tabs = table.querySelector('.bk-tabs').getBoundingClientRect().top;
                    const card = table.querySelector('.bk-working-dock:not([hidden]) .bk-working');
                    if (writing && !card?.getClientRects().length) problems.push('nothing says that the reply is being written');
                    const controls = [...table.querySelectorAll('.bk-story-pager :is(.bk-pager-prev, .bk-pager-next)'), ...(card?.querySelectorAll('.bk-working-actions button') ?? [])];
                    for (const control of controls) {
                        const box = control.getBoundingClientRect();
                        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
                        if (box.height < 43 || box.width < 43 || box.left < 0 || box.right > window.innerWidth || box.bottom > tabs + 1 || !control.contains(hit) || !control.textContent.trim()) problems.push(`${control.className} is out of reach`);
                    }
                    if (problems.length) {
                        // Say what the words had to share the lane with.
                        const open = table.querySelector('.bk-page[data-bk-active="true"]');
                        const track = table.querySelector('.bk-pages');
                        const bar = table.querySelector('.bk-pager-bar');
                        const strip = document.querySelector('#bk-root .bk-strip');
                        const more = table.querySelector('.bk-more-below');
                        problems.push(`lane: page ${open?.className} ${open?.scrollHeight}/${open?.clientHeight}, track ${track?.clientHeight}, dock ${card ? Math.round(card.getBoundingClientRect().height) : 0}, bar ${Math.round(bar?.getBoundingClientRect().height ?? 0)}, more ${more ? (more.hidden ? 'hidden' : 'shown') : 'none'}, strip ${strip ? `${getComputedStyle(strip).display}/${strip.dataset.bkRows || '-'}/${Math.round(strip.getBoundingClientRect().height)}` : 'none'}`);
                    }
                    return problems;
                }, writing), { message: `${view}, page ${turned + 1}` }).toEqual([]);
                read.push(...await activeSlide.locator('.bk-bubble:not([data-bk-context]) .bk-bubble-text').allInnerTexts());
                places.add(JSON.stringify(await Promise.all([previous, next].map(control => control.evaluate(node => {
                    const { left, top } = node.getBoundingClientRect();
                    return [Math.round(left), Math.round(top)];
                })))));
                if (!await next.isEnabled()) break;
                const index = Number(await activeSlide.getAttribute('data-bk-page-index'));
                await press(page, next, phone);
                await expect(activeSlide, `${view}: one tap, one page`).toHaveAttribute('data-bk-page-index', String(index + 1));
            }
            expect(plain(read.join('')), `${view}: every word once, in order`).toBe(plain(`${liveLine}${narration}${asideLine}`));
            expect([...places], `${view}: Previous and Next keep their place`).toHaveLength(1);
        };
        const showAs = async (width, height, zoom, layout) => {
            await page.setViewportSize({ width, height });
            await page.evaluate(([value, name]) => {
                document.documentElement.style.fontSize = value;
                document.querySelector('#bk-root').dataset.bkLayout = name;
            }, [zoom, layout]);
            await settleCssTransitions(page);
            await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', layout);
        };
        /** Sets the waiting card's time, which then stands still while the pages are read. */
        const waitedFor = ms => page.evaluate(waited => {
            window.bkClock ??= Date.now;
            window.bkWrote ??= window.bkClock.call(Date);
            Date.now = () => window.bkWrote + waited;
        }, ms);
        const row = page.locator(`${ROOT} .bk-working-dock .bk-working[data-bk-tight="row"]`);
        const cardWords = page.locator(`${ROOT} .bk-working-dock .bk-working-template > span`);
        if (everyPage) {
            app.provider.mode.writeStream(`\n@narrate: ${narration}\n@aside ${activeNpc.id} (thinking): ${asideLine}`);
            await expect(slides.locator('.bk-aside-box').first()).toBeAttached();
            await waitedFor(25000);
            if (everyPage === 'views') {
                for (const layout of ['storybook-folio', 'phantom-stage']) {
                    // Where the card and the words fit, the card keeps its written-out button.
                    await showAs(852, 393, '100%', layout);
                    await readBesideCard(`852x393 at 100%, ${layout}`);
                    await expect(row).toHaveCount(0);
                    expect(parseFloat(await cardWords.evaluate(node => getComputedStyle(node).fontSize))).toBeGreaterThan(8);
                    await showAs(852, 393, '125%', layout);
                    await readBesideCard(`852x393 at 125%, ${layout}`);
                    await screenshot(page, info, `waiting-card-852-125-${layout}`);
                }
                await waitedFor(301000);
                await expect(page.locator(`${ROOT} .bk-working-cue`)).toContainText('This is taking too long.');
                for (const [width, height, zoom] of [[360, 640, '150%'], [852, 393, '150%'], [852, 393, '125%']]) {
                    await showAs(width, height, zoom, 'phantom-stage');
                    await readBesideCard(`too long, ${width}x${height} at ${zoom}`);
                }
            } else if (everyPage === 'landscape' || everyPage === 'portrait') {
                const [width, height] = everyPage === 'landscape' ? [852, 393] : [360, 640];
                for (const layout of LAYOUTS) {
                    await showAs(width, height, '150%', layout);
                    await readBesideCard(`${width}x${height} at 150%, ${layout}`);
                }
                await screenshot(page, info, `waiting-card-${width}-150`);
            }
            if (everyPage !== 'retry') {
                await page.evaluate(() => { Date.now = window.bkClock; });
                app.provider.mode.streamReply = null;
                finishNarrationStream();
                await expect.poll(() => Boolean(releaseChoices), { timeout: 60000 }).toBe(true);
                releaseChoices();
                return;
            }
        }

        // Confirm the provider stream is STILL open while we captured all live assertions.
        expect(typeof finishNarrationStream).toBe('function');
        await screenshot(page, info, `live-stream-midstream-${device}`);

        // Release the SSE response -> Proofreader runs -> surgical beat-replace -> turn seals.
        const redraws = stayOnRuling ? await page.locator(`${ROOT} .bk-story-pager .bk-pages`).evaluateHandle(track => {
            let probes = 0;
            const observer = new MutationObserver(records => {
                // Probes added together are measured in one layout.
                for (const record of records) {
                    if ([...record.addedNodes].some(node => node.matches?.('.bk-page:not([data-bk-page-index])'))) probes += 1;
                }
            });
            observer.observe(track, { childList: true });
            return { count: () => probes, disconnect: () => observer.disconnect() };
        }) : null;
        const wordsBeforeSeal = phone ? await openWords() : '';
        app.provider.mode.streamReply = null;
        finishNarrationStream();
        if (slowZoom) {
            await expect.poll(() => Boolean(releaseNotes), { timeout: 20000 }).toBe(true);
            await expect(page.locator(`${ROOT} .bk-working-label`)).toHaveText('Updating the scene notes');
            await expect(page.locator(`${ROOT} .bk-working-cue`)).toHaveText('Still working...');
            await readingHolds(textSize);
            await screenshot(page, info, `slow-scene-notes-${parseInt(slowZoom)}`);
            await longNoteHolds(`slow-scene-notes-minute-${parseInt(slowZoom)}`);
            releaseNotes();
        }
        if (everyPage === 'retry') {
            await expect.poll(() => Boolean(releaseChoices), { timeout: 60000 }).toBe(true);
            await expect(page.locator(`${ROOT} .bk-working-detail`)).toHaveText(/^Retrying with the model/);
            for (const [width, height, zoom, layout] of [[852, 393, '100%', 'phantom-stage'], [852, 393, '100%', 'storybook-folio'], [852, 393, '125%', 'phantom-stage'], [852, 393, '150%', 'phantom-stage'], [360, 640, '100%', 'phantom-stage'], [360, 640, '125%', 'phantom-stage'], [360, 640, '150%', 'phantom-stage']]) {
                const view = `trying again, ${width}x${height} at ${zoom}, ${layout}`;
                await showAs(width, height, zoom, layout);
                await readBesideCard(view);
                // The player sees that the model is being tried again, with the time and the way out whole.
                await expect.poll(() => page.locator(`${ROOT} .bk-working-dock .bk-working`).evaluate(card => {
                    const frame = card.getBoundingClientRect();
                    const seen = node => {
                        const words = document.createRange();
                        words.selectNodeContents(node);
                        const lines = [...words.getClientRects()].filter(box => box.width > 1);
                        return lines.length > 0 && lines.every(box => box.left >= frame.left - 1 && box.right <= frame.right + 1 && box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1
                            && node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)));
                    };
                    const told = [...card.querySelectorAll('.bk-working-detail, .bk-working-again')].filter(seen).map(node => node.textContent);
                    return { told: told.length === 1 && /^Retrying .*\(attempt \d+\)$/.test(told[0]), time: seen(card.querySelector('.bk-working-timer')) };
                }), { message: view }).toEqual({ told: true, time: true });
            }
            await screenshot(page, info, 'waiting-card-retry');
            await turnTo(slides.locator('.bk-aside-box').first());
            releaseChoices();
            await page.evaluate(() => { Date.now = window.bkClock; });
            await waitForChoices(page);
            await expect(activeSlide, 'the passage being read stays when the turn is finished').toContainText(firstWords(asideLine));
            await readBesideCard('the finished turn', { writing: false });
            await redraws.dispose();
            return;
        }
        if (redraws) {
            // The browser must answer after the actual saved turn arrives, even if a redraw loop
            // prevents Playwright's in-page deadline from firing.
            const responsive = await Promise.race([
                page.waitForFunction(root => {
                    const table = document.querySelector(`${root} .bk-table-view`);
                    return table?.dataset.bkPhase === 'awaiting-choice'
                        && Boolean(table.querySelector('.bk-page[data-bk-page-index] .bk-plaque:enabled'));
                }, ROOT).then(() => true),
                delay(20000, false, { ref: false }),
            ]);
            expect(responsive, 'the completed turn and its choices answer in the browser').toBe(true);
            const samples = await Promise.race([
                redraws.evaluate(async audit => {
                    const counts = [];
                    for (let frame = 0; frame < 12; frame += 1) {
                        await new Promise(resolve => requestAnimationFrame(resolve));
                        counts.push(audit.count());
                    }
                    audit.disconnect();
                    return counts;
                }),
                delay(10000, null, { ref: false }),
            ]);
            expect(samples, 'the browser keeps drawing after the completed turn').not.toBeNull();
            await redraws.dispose();
            await info.attach('fitting-probes-after-seal', { body: JSON.stringify(samples), contentType: 'application/json' });
            expect(samples.at(-1), `fitting probes across frames: ${samples.join(', ')}`).toBeLessThanOrEqual(12);
            expect(samples.slice(-6)).toEqual(Array(6).fill(samples.at(-1)));
        }
        await waitForChoices(page);
        await settleCssTransitions(page);
        expect(sawProofreader).toBe(!stayOnRuling);
        if (phone) {
            expect(await slides.count()).toBeLessThan(20);
            if (stayOnRuling) {
                if (wordsBeforeSeal) await expect.poll(openWords, 'the words stay on screen in the finished turn').toContain(firstWords(wordsBeforeSeal));
                else await expect(activeRuling).toBeVisible();
                await turnTo(ruling);
                await expect(activeRuling).toBeVisible();
                await expect(activeRuling.locator('.bk-die')).toHaveText(originalRoll);
                if (typedMove) await expect(activeRuling.locator('.bk-free-action-text')).toHaveText(declaredMove);
                await expectPageFits();
                await screenshot(page, info, 'ruling-after-completed-turn-phone');
                const looks = await page.evaluate(() => {
                    window.bkStageSizes.stop = true;
                    return [...window.bkStageSizes.seen].map(([sample, frames]) => ({ ...JSON.parse(sample), frames }));
                });
                await info.attach('stage-while-writing', { contentType: 'application/json', body: JSON.stringify(looks) });
                expect(new Set(looks.map(look => look.phase)).size, 'seen while writing and when finished').toBeGreaterThan(1);
                expect(looks.filter(look => look.full), 'the ruling never takes the fallback for a card that cannot fit').toEqual([]);
                const spread = values => Math.max(...values) - Math.min(...values);
                expect(spread(looks.map(look => look.stage)), 'one stage height').toBeLessThanOrEqual(1);
                if (!slowZoom) expect(spread(looks.map(look => look.ruling).filter(Number.isFinite)), 'the ruling stays near its place').toBeLessThanOrEqual(72);
                const figures = Map.groupBy(looks.flatMap(look => look.figures), ([speaker]) => speaker);
                for (const [speaker, sizes] of figures) {
                    expect(Math.max(spread(sizes.map(size => size[1])), spread(sizes.map(size => size[2]))), `${speaker} keeps one size`).toBeLessThanOrEqual(1);
                }
            }
            const narratedLine = '.bk-bubble[data-bk-tag="narrate"]:not([data-bk-context]) .bk-bubble-text';
            const storyPages = slides.filter({ has: page.locator(narratedLine) });
            const words = [];
            for (const slide of await storyPages.all()) {
                await turnTo(slide);
                await expectPageFits();
                words.push(await slide.locator(narratedLine).innerText());
            }
            expect(words.join(' ').replace(/\s+/g, ' ')).toBe(narration);
        }

        if (slowZoom) return;
        if (stayOnRuling) {
            const sealedSpeech = slides.locator(`.bk-bubble[data-bk-tag='say'][data-bk-speaker='${activeNpc.id}']:not(.bk-bubble--context)`);
            const words = [];
            for (const part of await sealedSpeech.all()) {
                await turnTo(part);
                await expectPageFits();
                await expect(part.locator('.bk-live-caret')).toHaveCount(0);
                words.push((await part.locator('.bk-bubble-text').innerText()).replace(/^‘|’$/g, ''));
            }
            expect(words.join(' ').replace(/\s+/g, ' ')).toBe(liveLine);
            const choiceLayout = [
                { zoom: '100%', width: 393, height: 852 },
                { zoom: '125%', width: 393, height: 852 },
                { zoom: '125%', width: 360, height: 640 },
            ];
            const expectedChoices = await slides.locator('button.bk-plaque:enabled').count();
            expect(expectedChoices).toBeGreaterThan(0);
            for (const { zoom, width, height } of choiceLayout) {
                if (width !== page.viewportSize()?.width) await page.setViewportSize({ width, height });
                await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
                await settleCssTransitions(page);
                await turnTo(ruling);
                if (!typedMove && width === 393) {
                    await expect.poll(() => page.locator(`${ROOT} .bk-left`).evaluate(left => {
                        const title = left.querySelector('.bk-scene-title');
                        const topbar = left.closest('.bk-table-view').querySelector('.bk-topbar');
                        const words = document.createRange();
                        words.selectNodeContents(title);
                        const before = left.scrollTop;
                        left.scrollTop = 24;
                        return {
                            before, after: left.scrollTop,
                            titleBelowBar: words.getBoundingClientRect().top >= topbar.getBoundingClientRect().bottom - 1,
                        };
                    })).toEqual({ before: 0, after: 0, titleBelowBar: true });
                }
                const aside = slides.locator(`.bk-aside-box .bk-bubble[data-bk-speaker='${activeNpc.id}']`);
                await turnTo(aside);
                await expectPageFits();
                await expect(aside.locator('.bk-bubble-text')).toHaveText('They know we can hear them now.');
                const asideHead = aside.locator('.bk-bubble-head');
                const role = asideHead.locator('.bk-bubble-role');
                await expect(role).toHaveText('Elf ranger of Greyheather Moor');
                // The narrowest pages leave the role out, for every speaker.
                await expect(role).toBeVisible({ visible: width === 393 });
                const labels = asideHead.locator(`:is(.bk-bubble-name, ${width === 393 ? '.bk-bubble-role, ' : ''}.bk-bubble-expr)`);
                await expect(labels).toHaveText(['Seren Ashbough', ...(width === 393 ? ['Elf ranger of Greyheather Moor'] : []), 'Thinking']);
                await expect.poll(() => labels.evaluateAll(nodes => nodes.every(label => {
                    const box = label.closest('.bk-aside-box').getBoundingClientRect();
                    const bounds = label.getBoundingClientRect();
                    const text = document.createRange();
                    text.selectNodeContents(label);
                    const fragments = [...text.getClientRects()];
                    return label.scrollWidth <= label.clientWidth + 1 && fragments.length > 0
                        && fragments.every(rect => rect.left >= Math.max(bounds.left, box.left) - 1
                            && rect.right <= Math.min(bounds.right, box.right) + 1 && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1);
                }))).toBe(true);
                const choices = slides.locator('button.bk-plaque:enabled');
                await expect(choices).toHaveCount(expectedChoices);
                for (const choice of await choices.all()) {
                    await turnTo(choice);
                    await expectPageFits();
                    await expect(choice).toBeInViewport({ ratio: 1 });
                    await expect.poll(() => choice.evaluate(button => {
                        const bounds = button.getBoundingClientRect();
                        const label = button.querySelector('.bk-plaque-text') || button;
                        const text = document.createRange();
                        text.selectNodeContents(label);
                        return [...text.getClientRects()].every(rect => rect.left >= bounds.left - 1
                            && rect.right <= bounds.right + 1 && rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1);
                    })).toBe(true);
                    await choice.tap({ trial: true });
                }
                await expect(choices).toHaveCount(expectedChoices);
            }
            // Every sentence is met once and in order with Next alone, however little room its heading leaves.
            const bare = text => text.replace(/[‘’]/g, '').replace(/\s+/g, ' ').trim();
            for (const { zoom, width, height } of [{ zoom: '125%', width: 393, height: 852 }, { zoom: '150%', width: 852, height: 393 }]) {
                await page.setViewportSize({ width, height });
                await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
                await settleCssTransitions(page);
                for (const opened of [false, true]) {
                    await turnTo(ruling);
                    const strip = activeSlide.locator('.bk-roll-strip').first();
                    if (await strip.evaluate(node => node.open) !== opened) await strip.locator('summary').tap();
                    await expect.poll(() => strip.evaluate(node => node.open)).toBe(opened);
                    const read = [];
                    const total = await slides.count();
                    for (let i = 0; i < total; i += 1) {
                        await turnTo(slides.nth(i));
                        if (await activeSlide.getAttribute('data-bk-page-kind') === 'choices') break;
                        await expectPageFits();
                        // The reminder above an aside only stands beside the aside, and dimmed.
                        const reminder = activeSlide.locator('.bk-bubble[data-bk-context]');
                        if (await reminder.count()) await expect(activeSlide.locator('.bk-aside-box')).toBeVisible();
                        read.push(...await activeSlide.locator('.bk-bubble:not([data-bk-context]) .bk-bubble-text').allInnerTexts());
                    }
                    expect(bare(read.join(' ')), `${width}x${height} at ${zoom}, ruling ${opened ? 'open' : 'closed'}`)
                        .toBe(bare(`${liveLine} ${narration} They know we can hear them now.`));
                }
                await turnTo(ruling);
                await activeSlide.locator('.bk-roll-strip summary').first().tap();
            }
            return;
        }

        // Live -> sealed reconciliation: page 0 shows the Proofreader-polished beat 0 cleanly (no caret left behind).
        const sealedSay = page.locator(`${ROOT} .bk-bubble[data-bk-tag='say'][data-bk-speaker='${activeNpc.id}']`).first();
        if (phone) await turnTo(sealedSay);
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
        // Sprites get priority over the location title card: wherever a staged sprite overlaps the card, the sprite paints on top.
        const titleLayering = await page.evaluate((root) => {
            const stage = document.querySelector(`${root} .bk-stage`);
            const plate = stage?.querySelector('.bk-stage-plate');
            const sprites = [...(stage?.querySelectorAll('.bk-actor-slot:not([hidden]) .bk-actor-sprite') || [])].filter(img => img.getClientRects().length);
            if (!stage || !plate || !sprites.length) return { checked: 0, covered: [], headroom: [], actorsAbove: false };
            const touched = [stage.querySelector('.bk-stage-actors'), ...sprites.map(img => img.closest('.bk-actor-slot')), ...sprites];
            const saved = touched.map(el => el.style.pointerEvents);
            touched.forEach(el => { el.style.pointerEvents = 'auto'; });
            const p = plate.getBoundingClientRect();
            const stageTop = stage.getBoundingClientRect().top;
            const covered = [];
            const headroom = [];
            let checked = 0;
            try {
                for (const img of sprites) {
                    const r = img.getBoundingClientRect();
                    const nw = img.naturalWidth || 1;
                    const nh = img.naturalHeight || 1;
                    const paintH = Math.min(r.height, (r.width * nh) / nw);
                    let firstRow = 0;
                    try {
                        const canvas = document.createElement('canvas');
                        canvas.width = 96;
                        canvas.height = Math.max(1, Math.round((96 * nh) / nw));
                        const ctx = canvas.getContext('2d', { willReadFrequently: true });
                        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                        firstRow = canvas.height;
                        for (let i = 3; i < data.length; i += 4) {
                            if (data[i] > 20) { firstRow = Math.floor((i - 3) / 4 / canvas.width); break; }
                        }
                        firstRow /= canvas.height;
                    } catch { firstRow = 0; }
                    headroom.push(Math.round(r.bottom - paintH + firstRow * paintH - stageTop));
                    const left = Math.max(p.left, r.left) + 2;
                    const right = Math.min(p.right, r.right) - 2;
                    const top = Math.max(p.top, r.top) + 2;
                    const bottom = Math.min(p.bottom, r.bottom) - 2;
                    if (right <= left || bottom <= top) continue;
                    for (let i = 0; i < 5; i += 1) {
                        for (let j = 0; j < 3; j += 1) {
                            const x = left + ((right - left) * i) / 4;
                            const y = top + ((bottom - top) * j) / 2;
                            const stack = document.elementsFromPoint(x, y);
                            const plateAt = stack.findIndex(el => plate.contains(el));
                            const spriteAt = stack.indexOf(img);
                            if (plateAt < 0 || spriteAt < 0) continue;
                            checked += 1;
                            if (plateAt < spriteAt) covered.push(`${Math.round(x)},${Math.round(y)}`);
                        }
                    }
                }
            } finally {
                touched.forEach((el, index) => { el.style.pointerEvents = saved[index]; });
            }
            const z = el => Number.parseInt(getComputedStyle(el).zIndex, 10) || 0;
            return { checked, covered, headroom, actorsAbove: z(stage.querySelector('.bk-stage-actors')) > z(plate) };
        }, ROOT);
        // Head-fit can keep every sprite clear of the card, so the stacking order is checked as well as any overlap.
        expect(titleLayering.actorsAbove, 'sprites stack above the title card').toBe(true);
        expect(titleLayering.covered, 'title card painted over a sprite').toEqual([]);
        for (const gap of titleLayering.headroom) expect(gap, 'sprite head keeps a clear gap under the stage top').toBeGreaterThanOrEqual(6);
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
