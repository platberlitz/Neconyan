/* global document, getComputedStyle, requestAnimationFrame, window */
import fs from 'node:fs';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { createMewmoryProvider } from './mewmory-provider.js';
import { enableBkLiveChoices } from './boxes-and-kitties-live-choices-e2e-adapter.js';
import {
    ROOT, goToChoicesPage, goToSetupStep, layoutProblems, openMode, openStudioTab, press, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

// Wave 1 LLM fixes, end to end against mock providers: the Storyteller profile
// switcher keeps the chosen saved connection across screens and a reload and
// real generation goes to that connection; every Boxes & Kitties request ends
// on a user message; a failing provider's own words reach the table notice.

test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.NECONYAN_BK_SCREENS_DIR || '/tmp/opencode/bk-wave1-workshop-screens';
const SECOND_OPENING = 'Second-profile lanterns sway above the thistle court while the steward waits for your word.';
const PC_POWERS = ['Mockingbird Feint', 'Saltglass Ward', 'Tidecaller Mend'];
const RATE_LIMIT = 'Rate limit reached for requests (fixture-429)';

function isStoryRequest(body) {
    return (body.messages || []).some(message => /Boxes & Kitties/.test(String(message?.content || '')));
}

function storyReply(seen, opening) {
    return body => {
        if (isStoryRequest(body)) seen.push(body);
        const prompt = (body.messages || []).map(message => String(message?.content || '')).join('\n');
        let content = '{}';
        if (/starting powers/.test(prompt)) {
            content = PC_POWERS.map((name, index) => `${index + 1} | ${['attack', 'guard', 'heal'][index]} | ${['melee', 'defence', 'medicine'][index]} | light | ${index ? 'ally' : 'single'} | close | 1 | 1 | none | fatigue | martial | name=${name} | from=player | text=${name} in one breath.`).join('\n');
        } else if (/Open the story\./.test(prompt)) {
            // The opening brings in the scenario's main character, or it earns a rewrite request.
            content = `${opening} Pippa Briar breathes in cut briar and cold rain as Sir Hesketh Marr lets the gate click shut.`;
        } else if (/Narrate this turn:/.test(prompt)) {
            content = 'The garden lanterns dip toward the flagstones as the court weighs the move.';
        }
        return { id: `bk-${seen.length}`, object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] };
    };
}

function savedNarrator(page) {
    return page.evaluate(async () => {
        const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
        return (await createApi().settings())?.values?.narrator;
    });
}

async function shot(page, name) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await settleCssTransitions(page);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

async function openAccount(app, phone, extra = () => {}) {
    enableBkLiveChoices(app.provider);
    const account = await app.account({
        phone,
        seedConversation: false,
        activeConnection: true,
        configureSettings: saved => {
            saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
            saved.oai_settings.openai_max_tokens = 300;
            saved.oai_settings.openai_max_context = 256000;
            extra(saved);
        },
    });
    const page = await account.open({ workspace: false, timeout: 30000 });
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
    await openMode(page);
    return page;
}

async function pickCrown(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
    const pick = page.locator(`${ROOT} .bk-scn-gallery .bk-scn-card[data-scenario-id='crown-of-thistles'] .bk-scn-pick`);
    await pick.scrollIntoViewIfNeeded();
    await press(page, pick, phone);
    await expect(pick).toHaveAttribute('aria-checked', 'true');
}

async function beginCrown(page, phone, { draftPowers = false } = {}) {
    await goToSetupStep(page, 'character', phone);
    await page.locator('#bk-setup-name').fill('Pippa Briar');
    if (draftPowers) {
        // The Character step drafts nothing on its own; Fit the setting asks the model.
        const fit = page.locator(`${ROOT} .bk-powers-fit`);
        await fit.scrollIntoViewIfNeeded();
        await press(page, fit, phone);
        await expect(page.locator(`${ROOT} .bk-powers .bk-working`)).toHaveAttribute('data-bk-working', 'idle', { timeout: 30000 });
    }
    await goToSetupStep(page, 'rules', phone);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='alley-cat']`), phone);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), phone);
    await goToSetupStep(page, 'terms', phone);
    await press(page, page.locator('#bk-setup-accept'), phone);
    const begin = page.locator(`${ROOT} .bk-begin`);
    await expect(begin).toBeEnabled();
    await press(page, begin, phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 45000 });
    await waitForChoices(page);
}

async function studioPicker(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-studio-open`), phone);
    await openStudioTab(page, 'table', phone);
    const picker = page.locator('#bk-studio-storyteller');
    await picker.scrollIntoViewIfNeeded();
    await expect(picker).toBeVisible();
    return picker;
}

for (const device of ['phone', 'desktop']) {
    test(`the Storyteller profile switcher keeps the chosen profile and generation goes to it on ${device}`, async ({ app }) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        const second = await createMewmoryProvider();
        enableBkLiveChoices(second);
        const mainStory = [];
        const secondStory = [];
        app.provider.mode.reply = storyReply(mainStory, 'The main connection told this opening.');
        second.mode.reply = storyReply(secondStory, SECOND_OPENING);
        try {
            const page = await openAccount(app, phone, saved => {
                saved.extension_settings.connectionManager.profiles.push({ id: 'second', name: 'Second fixture', api: 'custom', mode: 'cc', model: 'second-model', 'api-url': second.url });
            });

            // Setup saves the choice.
            await pickCrown(page, phone);
            await goToSetupStep(page, 'gm', phone);
            const setupPicker = page.locator('#bk-setup-storyteller');
            await setupPicker.scrollIntoViewIfNeeded();
            await expect(setupPicker).toHaveValue('active');
            await setupPicker.selectOption('profile:second');
            await expect(page.locator(`${ROOT} .bk-storyteller-status`)).toHaveText('Storyteller model saved.');
            await expect.poll(() => savedNarrator(page)).toEqual({ kind: 'profile', profileId: 'second' });

            // Table Studio used to show the stale boot-time choice and refuse the next save.
            await press(page, page.locator(`${ROOT} .bk-back`), phone);
            let picker = await studioPicker(page, phone);
            await expect(picker).toHaveValue('profile:second');
            await picker.selectOption('active');
            await expect.poll(() => savedNarrator(page)).toEqual({ kind: 'active' });
            await expect(picker).toHaveValue('active');
            await picker.selectOption('profile:second');
            await expect.poll(() => savedNarrator(page)).toEqual({ kind: 'profile', profileId: 'second' });
            await expect(picker).toHaveValue('profile:second');
            expect(await layoutProblems(page)).toEqual([]);
            await picker.evaluate(node => node.scrollIntoView({ block: 'center' }));
            await shot(page, `profile-switcher-${device}`);

            // The choice survives a reload.
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 60000 });
            await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
            await openMode(page);
            picker = await studioPicker(page, phone);
            await expect(picker).toHaveValue('profile:second');
            await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
            await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 15000 });

            // Real generation goes to the chosen profile, powers included, and never ends on an assistant turn.
            await pickCrown(page, phone);
            await goToSetupStep(page, 'gm', phone);
            await expect(page.locator('#bk-setup-storyteller')).toHaveValue('profile:second');
            await beginCrown(page, phone, { draftPowers: true });
            // The powers panel drafted the sheet with the model before Begin; the campaign froze it.
            expect(secondStory.some(body => body.messages.some(message => /player character's starting powers/.test(String(message.content))))).toBe(true);
            const frozen = await page.evaluate(async () => {
                const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
                const api = createApi();
                const overview = await api.overview();
                const view = await api.campaign(overview.active[0].id);
                return (view.state?.powers?.cards || []).map(card => card.name);
            });
            expect(frozen.length).toBeGreaterThan(1);
            expect(frozen.every(name => PC_POWERS.includes(name))).toBe(true);
            await expect(page.locator(`${ROOT} .bk-story`)).toContainText(SECOND_OPENING, { timeout: 30000 });
            expect(secondStory.length).toBeGreaterThan(0);
            expect(mainStory).toEqual([]);
            for (const body of secondStory) {
                expect(body.messages.at(-1).role).toBe('user');
                expect(body.max_tokens).toBeGreaterThanOrEqual(16384);
            }
            expect(await layoutProblems(page)).toEqual([]);
        } finally {
            app.provider.mode.reply = null;
            second.server.closeAllConnections();
            await new Promise(resolve => second.server.close(resolve));
        }
    });

    test(`a failing provider's own error shows in the table notice on ${device}`, async ({ app }) => {
        test.setTimeout(240000);
        const phone = device === 'phone';
        app.provider.mode.httpError = { status: 429, body: { error: { message: RATE_LIMIT, type: 'rate_limit' } } };
        try {
            const page = await openAccount(app, phone);
            await pickCrown(page, phone);
            await beginCrown(page, phone);
            const notice = page.locator(`${ROOT} .bk-table-notice .bk-storyteller-notice`);
            await expect(notice).toBeVisible({ timeout: 30000 });
            await expect(notice).toHaveAttribute('data-bk-notice', 'model_error');
            await expect(notice).toContainText(`The model returned an error (HTTP 429: ${RATE_LIMIT}), so the house template told this part.`);
            await expect(notice.getByRole('button', { name: 'Retry' })).toBeVisible();
            await expect(notice.getByRole('button', { name: 'Dismiss' })).toHaveCount(0);
            await expect(notice).not.toContainText('did not answer');
            const fits = await notice.evaluate(node => {
                const text = node.querySelector('.bk-storyteller-notice-text');
                const box = node.getBoundingClientRect();
                return text.scrollWidth <= text.clientWidth + 1 && box.right <= document.documentElement.clientWidth + 1;
            });
            expect(fits).toBe(true);
            expect(await layoutProblems(page)).toEqual([]);
            await notice.scrollIntoViewIfNeeded();
            await shot(page, `llm-error-${device}`);
        } finally {
            app.provider.mode.httpError = null;
        }
    });

    test(`a typed action the house rules judged does not blame the story the model told on ${device}`, async ({ app }) => {
        test.setTimeout(240000);
        const phone = device === 'phone';
        const story = storyReply([], 'Lanterns sway above the thistle court while the steward waits for your word.');
        let checks = 0;
        const isActionCheck = body => (body.messages || []).some(message => /Reply with valid JSON only\.|Return a single JSON object with classification/.test(String(message?.content || '')));
        // Use the real provider-error path on the phone, and format rejection on desktop.
        if (phone) {
            app.provider.mode.httpError = body => {
                if (!isActionCheck(body)) return null;
                checks += 1;
                return { status: 429, body: { error: { message: RATE_LIMIT, type: 'rate_limit' } } };
            };
        }
        app.provider.mode.reply = body => {
            const reply = story(body);
            if (isActionCheck(body)) {
                checks += 1;
                reply.choices[0].message.content = 'Dusk settles over the hedge gate while the lamps come up one by one.';
            }
            return reply;
        };
        try {
            const page = await openAccount(app, phone);
            await pickCrown(page, phone);
            await beginCrown(page, phone);
            await goToChoicesPage(page, phone);
            await press(page, page.locator(`${ROOT} ${phone ? '.bk-act-speak-pill' : '.bk-free-action-pill'}`).first(), phone);
            await page.locator('#bk-free-action-input').fill('I crouch beside the garden gate and study the mud for footprints.');
            await press(page, page.locator(`${ROOT} .bk-free-action-submit`), phone);

            const notice = page.locator(`${ROOT} .bk-table-notice .bk-storyteller-notice`);
            await expect(notice).toBeVisible({ timeout: 45000 });
            await expect(notice.locator('.bk-storyteller-notice-step')).toHaveText('This action check');
            await expect(notice.locator('.bk-storyteller-notice-text > span'))
                .toHaveText(phone
                    ? `The model returned an error (HTTP 429: ${RATE_LIMIT}), so the house rules judged your action.`
                    : 'The reply did not follow the table rules. Tried: Current chat connection. The house rules judged your action.');
            expect(checks).toBeGreaterThan(0);
            await expect(page.locator(`${ROOT} .bk-story`)).toContainText('The garden lanterns dip toward the flagstones', { timeout: 45000 });
            const told = await page.evaluate(async () => {
                const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
                const api = createApi();
                const overview = await api.overview();
                return (await api.campaign(overview.active[0].id)).storyteller?.notice;
            });
            expect(told).toMatchObject({ step: 'action', reason: phone ? 'model_error' : 'checks_failed' });
            await waitForChoices(page);
            await expect(notice).toBeVisible();
            const pager = page.locator(`${ROOT} .bk-story-pager`);
            expect(await layoutProblems(page)).toEqual([]);
            const dismiss = notice.getByRole('button', { name: 'Dismiss' });
            await expect(dismiss).toBeInViewport({ ratio: 1 });
            await expect(notice.getByRole('button', { name: 'Retry' })).toHaveCount(0);
            await shot(page, `action-check-${device}`);
            await settleCssTransitions(page);
            const withNotice = await pager.boundingBox();
            // A notice that would cover a face takes the story's room instead of lying over the scene.
            const inStory = await notice.evaluate(card => Boolean(card.closest('.bk-manuscript')));
            const hostRoom = inStory ? await notice.evaluate(card => card.parentElement.getBoundingClientRect().height + (parseFloat(getComputedStyle(card.parentElement).marginBottom) || 0)) : 0;
            const active = pager.locator('.bk-page[data-bk-active="true"]');
            const pageWords = () => pager.evaluate(root => {
                const page = node => {
                    const out = [];
                    // Story words only: the ruling and controls can share the page without changing what is being read.
                    for (const line of node.querySelectorAll('.bk-bubble:not([data-bk-context]) .bk-bubble-text')) {
                        const walker = document.createTreeWalker(line, 4 /* NodeFilter.SHOW_TEXT */, {
                            acceptNode(text) {
                                const holder = text.parentElement;
                                if (!holder || holder.closest('[hidden], .bk-bubble-part, .bk-sr-only')) return 2 /* NodeFilter.FILTER_REJECT */;
                                // A hidden page is only off screen; hidden words inside this page are not read.
                                const hidden = holder.closest('[aria-hidden="true"]');
                                if (hidden && hidden !== line.closest('.bk-page')) return 2 /* NodeFilter.FILTER_REJECT */;
                                return 1 /* NodeFilter.FILTER_ACCEPT */;
                            },
                        });
                        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
                            for (const word of (text.nodeValue || '').trim().split(/\s+/)) if (word) out.push(word);
                        }
                    }
                    return out;
                };
                const pages = [...root.querySelectorAll('.bk-page:not(.bk-page--choices)')];
                const current = root.querySelector('.bk-page[data-bk-active="true"]');
                const split = pages.map(page);
                const index = pages.indexOf(current);
                const activeStart = index < 0 ? -1 : split.slice(0, index).reduce((sum, list) => sum + list.length, 0);
                return {
                    pageCount: pages.length,
                    activeIndex: Number(current?.dataset.bkPageIndex),
                    activeStart,
                    active: index < 0 ? (current ? page(current) : []) : split[index],
                    all: split.flat(),
                };
            });
            const beforeWords = await pageWords();
            // The unconstrained pager lies under the same page without its notice. Take it out and put it back in one layout pass before anything is clicked.
            const natural = inStory ? await page.evaluate(() => {
                const card = document.querySelector('#bk-root .bk-table-notice .bk-storyteller-notice');
                const host = card?.parentElement;
                const story = document.querySelector('#bk-root .bk-story-pager');
                if (!host || !story) return null;
                const parent = host.parentElement;
                const next = host.nextSibling;
                host.remove();
                try {
                    const { x, y, width, height } = story.getBoundingClientRect();
                    return { x, y, width, height };
                } finally {
                    parent.insertBefore(host, next);
                }
            }) : null;
            await expect(notice).toBeVisible();
            await dismiss.focus();
            const trace = await dismiss.evaluateHandle(button => {
                const story = button.closest('.bk-table-view').querySelector('.bk-story-pager');
                const result = { frames: [], done: false };
                button.addEventListener('click', () => {
                    const started = performance.now();
                    const sample = time => {
                        const { top, bottom, left, right } = story.getBoundingClientRect();
                        result.frames.push({ top, bottom, left, right });
                        if (time - started >= 250) result.done = true;
                        else requestAnimationFrame(sample);
                    };
                    requestAnimationFrame(sample);
                }, { once: true });
                return result;
            });
            await dismiss.press('Enter');
            await expect(notice).toHaveCount(0);
            await expect(page.locator(`${ROOT} button:focus`).first()).toBeVisible();
            await expect.poll(() => trace.evaluate(result => result.done)).toBe(true);
            const frames = await trace.evaluate(result => result.frames);
            await trace.dispose();
            expect(frames.length).toBeGreaterThan(1);
            expect(frames.every(frame => JSON.stringify(frame) === JSON.stringify(frames.at(-1))),
                `Dismiss settles in one frame: ${JSON.stringify(frames)}`).toBe(true);
            const after = await pager.boundingBox();
            if (inStory) {
                // Dismissing it restores the pager's own unconstrained size on the same page at once, without moving the words.
                expect(natural, 'the notice is in the story column').not.toBeNull();
                expect(natural.height, `the notice took room from the pager: ${JSON.stringify({ before: withNotice, room: hostRoom, natural })}`).toBeGreaterThan(withNotice.height + 1);
                expect(natural.y).toBeLessThan(withNotice.y - 1);
                expect(withNotice.y - natural.y).toBeLessThanOrEqual(hostRoom + 1);
                expect(Math.abs((natural.y + natural.height) - (withNotice.y + withNotice.height)), 'the unconstrained pager keeps the same bottom edge').toBeLessThanOrEqual(1);
                expect(Math.abs(after.x - natural.x), `the dismissed pager keeps its place: ${JSON.stringify({ natural, after })}`).toBeLessThanOrEqual(1);
                expect(Math.abs(after.y - natural.y), `the dismissed pager has no gap above it: ${JSON.stringify({ natural, after })}`).toBeLessThanOrEqual(1);
                expect(Math.abs(after.width - natural.width)).toBeLessThanOrEqual(1);
                expect(Math.abs(after.height - natural.height), `the dismissed pager reaches its natural height: ${JSON.stringify({ natural, after })}`).toBeLessThanOrEqual(1);
                expect(Math.abs(after.x - withNotice.x)).toBeLessThanOrEqual(1);
                expect(Math.abs(after.width - withNotice.width)).toBeLessThanOrEqual(1);
            } else expect(after).toEqual(withNotice);
            await expect(active).toBeVisible();
            const afterWords = await pageWords();
            expect(beforeWords.all.length, 'the story holds its words').toBeGreaterThan(0);
            expect(beforeWords.active.length, 'the reading page holds story words').toBeGreaterThan(0);
            expect(beforeWords.activeStart, 'the reading page is one of the story pages').toBeGreaterThanOrEqual(0);
            expect(afterWords.all, 'dismissing keeps every story word once and in order').toEqual(beforeWords.all);
            expect(afterWords.activeStart, 'the active page still starts at the same words').toBe(beforeWords.activeStart);
            if (!inStory) {
                expect(afterWords.active, 'dismissing an overlay notice leaves the reading words exact and whole').toEqual(beforeWords.active);
            } else {
                expect(afterWords.active.slice(0, beforeWords.active.length), 'the reading words stay uninterrupted and in order').toEqual(beforeWords.active);
                const added = afterWords.active.slice(beforeWords.active.length);
                const next = afterWords.all.slice(beforeWords.activeStart + beforeWords.active.length, beforeWords.activeStart + afterWords.active.length);
                expect(added, 'words added to the page are exactly the next words of the turn').toEqual(next);
            }
            await goToChoicesPage(page, phone);
            await waitForChoices(page);
            await expect(notice).toHaveCount(0);
            if (phone) {
                app.provider.mode.httpError = body => isActionCheck(body)
                    ? { status: 503, body: { error: { message: 'Fixture connection unavailable' } } }
                    : null;
                await press(page, page.locator(`${ROOT} .bk-act-speak-pill`).first(), phone);
                await page.locator('#bk-free-action-input').fill('I study the hinges on the garden gate for scratches.');
                await press(page, page.locator(`${ROOT} .bk-free-action-submit`), phone);
                await expect(notice).toBeVisible({ timeout: 45000 });
                await expect(notice.locator('.bk-storyteller-notice-step')).toHaveText('This action check');
                await expect(notice.locator('.bk-storyteller-notice-text > span')).toHaveText('The model returned an error (HTTP 503: Fixture connection unavailable), so the house rules judged your action.');
                await press(page, notice.getByRole('button', { name: 'Dismiss' }), phone);
                await expect(notice).toHaveCount(0);
            }
        } finally {
            app.provider.mode.httpError = null;
            app.provider.mode.reply = null;
        }
    });

    test(`the powers notice opens the Storyteller picker on ${device}`, async ({ app }) => {
        test.setTimeout(240000);
        const phone = device === 'phone';
        app.provider.mode.httpError = { status: 429, body: { error: { message: RATE_LIMIT, type: 'rate_limit' } } };
        try {
            const page = await openAccount(app, phone);
            await page.emulateMedia({ reducedMotion: 'no-preference' });
            await pickCrown(page, phone);
            await goToSetupStep(page, 'character', phone);
            await page.locator('#bk-setup-name').fill('Pippa Briar');

            const character = page.locator(`${ROOT} .bk-page[data-bk-active='true'] .bk-setup-step[data-bk-setup-step-panel='character']`);
            const fit = character.locator('.bk-powers-fit');
            await fit.scrollIntoViewIfNeeded();
            await press(page, fit, phone);

            const working = character.locator('.bk-powers .bk-working');
            await expect(working).toHaveAttribute('data-bk-working', 'idle', { timeout: 30000 });
            const notice = character.locator('.bk-powers-notice .bk-storyteller-notice');
            await expect(notice).toBeVisible();
            await expect(notice).toHaveAttribute('data-bk-notice', 'model_error');
            await expect(notice).toContainText(`The house rules read your powers, because the model did not answer (HTTP 429: ${RATE_LIMIT}).`);

            const powerNames = character.locator('.bk-powers .bk-power-list .bk-power .bk-power-name');
            await expect.poll(() => powerNames.count()).toBeGreaterThan(0);
            const fallbackPowers = (await powerNames.allTextContents()).map(text => text.trim()).filter(Boolean);
            expect(fallbackPowers.length).toBeGreaterThan(0);

            const button = notice.getByRole('button', { name: 'Storyteller model' });
            await button.scrollIntoViewIfNeeded();
            await press(page, button, phone);

            await expect(page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step='gm']`)).toHaveAttribute('aria-current', 'step');
            const gmPanel = page.locator(`${ROOT} .bk-page[data-bk-active='true'] .bk-setup-step[data-bk-setup-step-panel='gm']`);
            await expect(gmPanel).toBeVisible();
            const picker = page.locator('#bk-setup-storyteller');
            await expect(picker).toBeVisible();
            await expect(picker).toHaveValue('active');

            await expect.poll(async () => page.evaluate(rootSelector => {
                const root = document.querySelector(rootSelector);
                const track = document.querySelector(`${rootSelector} .bk-setup-pager .bk-pages`);
                const activeGm = document.querySelector(`${rootSelector} .bk-page[data-bk-active='true'] .bk-setup-step[data-bk-setup-step-panel='gm']`);
                const select = document.querySelector('#bk-setup-storyteller');
                if (!root || !track || !activeGm || !select) {
                    return null;
                }
                if (select.closest('[inert]') || select.closest('[aria-hidden="true"]')) {
                    return null;
                }
                const rootRect = root.getBoundingClientRect();
                const trackRect = track.getBoundingClientRect();
                const gmRect = activeGm.getBoundingClientRect();
                const selectRect = select.getBoundingClientRect();
                const leftBound = Math.max(0, rootRect.left, trackRect.left);
                const rightBound = Math.min(window.innerWidth, rootRect.right, trackRect.right);
                const topBound = Math.max(0, rootRect.top);
                const bottomBound = Math.min(window.innerHeight, rootRect.bottom);
                return {
                    aligned: Math.abs(gmRect.left - trackRect.left) <= 4,
                    tallEnough: selectRect.height >= 44 && selectRect.width > 0,
                    inHorizontalView: selectRect.left >= leftBound - 1 && selectRect.right <= rightBound + 1,
                    inVerticalView: selectRect.top >= topBound - 1 && selectRect.bottom <= bottomBound + 1,
                };
            }, ROOT), { timeout: 10000 }).toEqual({
                aligned: true,
                tallEnough: true,
                inHorizontalView: true,
                inVerticalView: true,
            });
            await expect(picker).toBeFocused();
            expect(await layoutProblems(page)).toEqual([]);

            await picker.selectOption('profile:durable');
            await expect(picker).toHaveValue('profile:durable');
            await expect(page.locator(`${ROOT} .bk-storyteller-status`)).toHaveText('Storyteller model saved.');
            await expect.poll(() => savedNarrator(page)).toEqual({ kind: 'profile', profileId: 'durable' });

            await goToSetupStep(page, 'character', phone);
            await expect(character.locator('#bk-setup-name')).toHaveValue('Pippa Briar');
            await expect(character.locator('.bk-powers .bk-powers-status')).toHaveText('Picked to fit the setting.');
            await expect(powerNames).toHaveText(fallbackPowers);
            await expect(notice).toContainText('HTTP 429');
            await shot(page, `powers-notice-picker-${device}`);
        } finally {
            app.provider.mode.httpError = null;
        }
    });
}
