/* global document, getComputedStyle, innerWidth, matchMedia, requestAnimationFrame, window */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, webkit } from '@playwright/test';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';
import {
    enableBkLiveChoices,
    disableBkLiveChoices,
} from './boxes-and-kitties-live-choices-e2e-adapter.js';

// Shared steps for the Boxes & Kitties browser suites. Every suite runs on the owned, disposable
// server from neconyan-conversation-durable-fixture.js, so campaigns never touch a shared account.

export const ROOT = '#bk-root';
export const SCREENS = process.env.NECONYAN_BK_SCREENS_DIR || '';
export const STORY_SCREENSHOTS = process.env.NECONYAN_BK_STORY_SCREENSHOTS === '1';

export async function screenshot(page, info, name) {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: SCREENS ? `${SCREENS}/${name}.png` : info.outputPath(`${name}.png`) });
}

export async function installStoryScreenshotArt(app, scenario, { workroom = false } = {}) {
    if (!STORY_SCREENSHOTS) return;
    const { downloadChapter } = await import('../src/boxes-and-kitties/art/packs.js');
    const options = { dataRoot: app.dataRoot };
    await downloadChapter(`story-${scenario}`, options);
    if (workroom) await downloadChapter('people-workroom', options);
}

export async function storyScreenshot(page, info, scenario, phone, view, { moment } = {}) {
    if (!STORY_SCREENSHOTS) return;
    if (view === 'gallery') {
        const card = page.locator(`${ROOT} .bk-scn-card[data-scenario-id="${scenario}"]`);
        await card.scrollIntoViewIfNeeded();
        const cover = card.locator('.bk-scn-art-img');
        await expect(cover).toHaveAttribute('src', new RegExp(`/cover-${scenario}(?:[?]|$)`));
        await expect.poll(() => cover.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
    }
    if (view === 'opening') {
        const stage = page.locator(`${ROOT} .bk-stage`);
        if (moment) {
            // A written moment fills the stage and hides the individual sprites.
            const art = stage.locator('.bk-moment-art');
            await expect(art).toHaveAttribute('src', new RegExp(`/${moment}(?:[?]|$)`));
            await expect(art).toBeVisible();
            await expect.poll(() => art.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
        } else {
            const background = stage.locator('.bk-stage-bg:not(.bk-stage-bg-prev)');
            await expect(background).toBeVisible();
            await expect.poll(() => background.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
            const faces = stage.locator('.bk-stage-actors img:visible');
            await expect.poll(() => faces.evaluateAll(images => images.some(img => img.naturalWidth > 0))).toBe(true);
        }
        await stage.scrollIntoViewIfNeeded();
    }
    if (view === 'choice') {
        const choices = page.locator(`${ROOT} .bk-page--choices:not([inert])`);
        await choices.locator('button:is(.bk-plaque, .bk-talk-chip, .bk-plaque-plain):visible:not([disabled])').first().scrollIntoViewIfNeeded();
    }
    await settle(page);
    await screenshot(page, info, `bk-pr-${scenario}-${phone ? 'phone' : 'desktop'}-${view}`);
}

// Compare the same saved story with the frontend from before the phone stage changes.
export const STAGE_BASELINE = '8a21613a8c3cfbd3d7fb355aeb1058f6c05d9718';
const stageAsset = /^\/(?:scripts\/boxes-and-kitties\/[^/].*\.js|css\/neconyan-boxes-and-kitties[^/]*\.css)$/;

export async function useOriginalStage(page, info) {
    const archive = fileURLToPath(new URL('./fixtures/bk-stage/before-8a21613a8.tar.gz', import.meta.url));
    const directory = info.outputPath('original-stage');
    fs.mkdirSync(directory, { recursive: true });
    execFileSync('tar', ['-xf', archive, '-C', directory]);
    const match = url => stageAsset.test(url.pathname);
    const serve = route => {
        const pathname = new URL(route.request().url()).pathname;
        const file = path.join(directory, 'public', pathname);
        if (!fs.existsSync(file)) return route.abort();
        return route.fulfill({ path: file });
    };
    await page.route(match, serve);
    return () => page.unroute(match, serve);
}

export async function openAccount(app, { phone = false, activeConnection = false, liveChoices = true, configureSettings, contextOptions } = {}) {
    // The durable fixture seeds a mock Conversation endpoint; leave it unconfigured unless a test
    // explicitly asks for a live Storyteller so offline suites never race with start-up saves.
    const configure = saved => {
        if (!activeConnection) {
            saved.oai_settings = { ...(saved.oai_settings || {}), custom_url: '', custom_model: '' };
        }
        configureSettings?.(saved);
    };
    if (liveChoices) enableBkLiveChoices(app.provider);
    else disableBkLiveChoices(app.provider);
    const account = await app.account({ phone, seedConversation: false, activeConnection, configureSettings: configure, contextOptions });
    const page = await account.open({ workspace: false, timeout: 30000 });
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
    return { account, page };
}

/** An account with a pictured Persona and a mock storyteller, which answers with these two texts. The caller clears `mode.reply`. */
export async function openStoryteller(app, { phone = false, avatar, name, description, picture, opening, next, ending = '{}' }) {
    const prompts = [];
    app.provider.mode.reply = body => {
        const prompt = body.messages.map(message => String(message.content || '')).join('\n');
        prompts.push(prompt);
        const content = /Open the story\./.test(prompt) ? opening : /Narrate this turn:/.test(prompt) ? next : /Write the epilogue:/.test(prompt) ? ending : '{}';
        return {
            id: `bk-storyteller-${prompts.length}`, object: 'chat.completion', model: body.model,
            choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        };
    };
    const avatarDir = path.join(app.dataRoot, 'default-user', 'User Avatars');
    fs.mkdirSync(avatarDir, { recursive: true });
    fs.copyFileSync(new URL(`../default/content/assistants/${picture}/portrait.png`, import.meta.url), path.join(avatarDir, avatar));
    const opened = await openAccount(app, {
        phone,
        activeConnection: true,
        configureSettings: saved => {
            saved.power_user.personas = { ...saved.power_user.personas, [avatar]: name };
            saved.power_user.persona_descriptions = {
                ...saved.power_user.persona_descriptions,
                [avatar]: { description, position: 0, appendices: [], activeAppendices: [] },
            };
            saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
            saved.oai_settings.openai_max_tokens = 300;
            saved.oai_settings.openai_max_context = 256000;
        },
    });
    return { ...opened, prompts };
}

// Real Linux WebKit (Safari's engine) with the iPhone Safari spoof on phones. Linux WebKit paints
// backdrop filters at a few frames per second, so they are dropped for frame sampling. Results are
// inferred for iOS, not measured on an iPhone. The caller closes the returned browser.
export async function openWebKitAccount(app, { phone = false, activeConnection = false, liveChoices = true, configureSettings, viewport = null, standalone = false, beforeMode = null, beforeLoad = null } = {}) {
    await app.account({
        phone,
        seedConversation: false,
        activeConnection,
        configureSettings: saved => {
            if (!activeConnection) saved.oai_settings = { ...(saved.oai_settings || {}), custom_url: '', custom_model: '' };
            configureSettings?.(saved);
        },
    });
    const browser = await webkit.launch({ headless: true });
    const context = await browser.newContext({
        ...(phone ? IPHONE_SAFARI_CONTEXT : {}),
        baseURL: app.url,
        viewport: viewport || (phone ? { width: 393, height: 852 } : { width: 1280, height: 900 }),
        serviceWorkers: 'block',
    });
    if (liveChoices) enableBkLiveChoices(app.provider);
    else disableBkLiveChoices(app.provider);
    const csrf = await (await context.request.get('/csrf-token', { headers: { Connection: 'close' } })).json();
    await context.request.post('/api/users/login', {
        headers: { 'X-CSRF-Token': csrf.token, Connection: 'close' },
        data: { handle: 'default-user', password: '' },
    });
    if (phone) await installIPhoneSafari(context, { standalone });
    const page = await context.newPage();
    beforeLoad?.(page);
    await page.route('**/api/server-admin/status', route => route.fulfill({ json: { repository: { isRepo: false } } }));
    await page.addInitScript(() => window.addEventListener('neconyan:ready', () => { window.durableFixtureAppReady = true; }, { once: true }));
    await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 60000 });
    await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 60000 });
    const skip = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
    if (await skip.isVisible().catch(() => false)) await skip.click();
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; } * { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }' });
    if (phone) await applyIOSOnlyCss(page);
    await beforeMode?.(page);
    await openMode(page);
    if (phone) await applyIOSOnlyCss(page);
    return { browser, context, page };
}

export async function openMode(page, view = 'hall') {
    await page.evaluate(() => window.NeconyanShell.activateMode('boxes-and-kitties'));
    await expect(page.locator(`${ROOT} .bk-${view}`)).toBeVisible({ timeout: 30000 });
    if (view === 'setup') await expect(page.locator(`${ROOT} .bk-hall`)).toBeHidden();
    await page.waitForFunction(() => Boolean(document.querySelector('#bk-stylesheet')?.sheet && document.querySelector('#bk-layouts-stylesheet')?.sheet));
}

export async function press(page, locator, phone) {
    if (phone) await locator.tap();
    else await locator.click();
}

/**
 * Opens a tab of the Campaign Builder or Kamige™ Maker and waits for its own content. The panel is
 * named after the new tab at once and its content follows when that tab's module has loaded, so the
 * old content is marked before the press and has to be gone.
 */
export async function openBuilderTab(page, id, phone) {
    const panel = page.locator(`${ROOT} .bk-bld .bk-bld-panel`);
    await panel.evaluate(node => {
        for (const child of node.children) child.dataset.beforePress = '';
    });
    await press(page, page.locator(`${ROOT} .bk-bld .bk-bld-tab[data-bk-bld-tab='${id}']`), phone);
    await expect(panel).toHaveAttribute('data-bk-bld-tab', id);
    await expect(panel.locator('> [data-before-press]')).toHaveCount(0);
    await expect(panel.locator('> *')).toHaveCount(1);
}

export async function goToSetupStep(page, step, phone) {
    const tab = page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step='${step}']`);
    if (await tab.getAttribute('aria-current') !== 'step') {
        await press(page, tab, phone);
    }
    await expect(tab).toHaveAttribute('aria-current', 'step');
    await expect.poll(() => page.evaluate(name => {
        const track = document.querySelector('#bk-root .bk-setup-pager .bk-pages');
        const target = document.querySelector(`#bk-root .bk-page[data-bk-active='true'] .bk-setup-step[data-bk-setup-step-panel='${name}']`);
        if (!track || !target) return false;
        const pageEl = target.closest('.bk-page');
        return Math.abs(pageEl.getBoundingClientRect().left - track.getBoundingClientRect().left) <= 4;
    }, step), { timeout: 10000 }).toBe(true);
}

export async function openSetupExtra(page, id, phone) {
    const drawer = page.locator(`${ROOT} details.bk-setup-extra[data-bk-setup-extra='${id}']`);
    if (await drawer.evaluate(node => !node.open)) {
        await press(page, drawer.locator(':scope > summary'), phone);
    }
    await expect(drawer).toHaveJSProperty('open', true);
}

export async function openStudioTab(page, tab, phone) {
    const button = page.locator(`${ROOT} .bk-studio-tabs .bk-studio-tab[data-bk-studio-tab='${tab}']`);
    if (await button.getAttribute('aria-selected') !== 'true') {
        await press(page, button, phone);
    }
    await expect(button).toHaveAttribute('aria-selected', 'true');
}

// Phones keep the Table Studio preview folded until asked for; desktop always shows it.
export async function showStudioPreview(page, phone) {
    const toggle = page.locator(`${ROOT} .bk-studio-preview-toggle`);
    if (!await toggle.isVisible()) return;
    if (await toggle.getAttribute('aria-expanded') !== 'true') await press(page, toggle, phone);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator(`${ROOT} .bk-studio-preview`)).toBeVisible();
}

const PAGED = `${ROOT}[data-bk-flow="pages"], ${ROOT} [data-bk-paged-talk="true"]`;

export async function goToChoicesPage(page, phone) {
    const isPages = await page.locator(PAGED).count();
    if (!isPages) return;
    // A table just opened shows its choices for a moment before it lays out its pages.
    await expect(page.locator(`${ROOT} .bk-story-pager .bk-page`).first()).toBeAttached({ timeout: 10000 });
    const hasChoicesPage = await page.locator(`${ROOT} .bk-page--choices`).count();
    if (!hasChoicesPage) return;
    const active = `${ROOT} .bk-page--choices[data-bk-active='true']`;
    const onChoices = await page.locator(active).count();
    if (!onChoices) {
        const jump = page.locator(`${ROOT} .bk-to-choices-btn`);
        if (await jump.isVisible().catch(() => false)) {
            await press(page, jump, phone);
        } else {
            // Fall back to stepping forward with Next until the Choices page is active.
            for (let i = 0; i < 16; i += 1) {
                if (await page.locator(active).count()) break;
                const next = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
                if (await next.isDisabled()) break;
                await press(page, next, phone);
            }
        }
    }
    await expect(page.locator(active)).toBeVisible({ timeout: 10000 });
    await expect.poll(() => page.evaluate(selector => {
        const track = document.querySelector('#bk-root .bk-story-pager .bk-pages');
        const target = document.querySelector(selector);
        return Boolean(track && target && Math.abs(target.getBoundingClientRect().left - track.getBoundingClientRect().left) <= 4);
    }, active), { timeout: 10000 }).toBe(true);
}

/** Turns to a particular choice before trying to tap it, even when more than one page offers choices. */
export async function goToChoice(page, choice, phone) {
    // A resumed talk adds its pages after the story's, so count them once the choice is there.
    await expect(choice).toBeAttached({ timeout: 30000 });
    if (await page.locator(PAGED).count()) await expect.poll(() => choice.evaluate(button => Boolean(button.closest('.bk-page'))), { timeout: 10000 }).toBe(true);
    const pages = page.locator(`${ROOT} .bk-story-pager .bk-page`);
    const limit = await pages.count();
    for (let i = 0; i < limit; i++) {
        const offset = await choice.evaluate(button => {
            const slide = button.closest('.bk-page');
            if (!slide) return 0;
            const siblings = [...slide.parentElement.children];
            return siblings.indexOf(slide) - siblings.findIndex(node => node.dataset.bkActive === 'true');
        });
        if (!offset) break;
        const direction = offset > 0 ? 'next' : 'prev';
        await press(page, page.locator(`${ROOT} .bk-story-pager .bk-pager-${direction}`), phone);
    }
    await expect(choice).toBeVisible();
    await expect.poll(() => choice.evaluate(button => !button.closest('[inert]'))).toBe(true);
}

export function currentTurnNumber(page) {
    return page.evaluate(() => {
        const entries = [...document.querySelectorAll('#bk-root .bk-story .bk-entry:not(.is-pending)')];
        let max = 0;
        for (const el of entries) {
            const n = Number(el.dataset.turn || 0);
            if (n > max) max = n;
        }
        return max || entries.length;
    });
}

export async function beginCampaign(page, { phone = false, name = 'Wren Ashdown', tier = 'alley-cat', length = 'short', gm = null, writeForPlayer = null, beforeBegin = null } = {}) {
    await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
    if (gm || writeForPlayer !== null) {
        await goToSetupStep(page, 'gm', phone);
        if (gm) {
            const card = page.locator(`${ROOT} .bk-gm-card[data-bk-gm='${gm}']`);
            await press(page, card, phone);
            await expect(card).toHaveAttribute('aria-checked', 'true');
        }
        if (writeForPlayer !== null) {
            // true keeps the old meaning (Brief reactions); a mode string picks that mode.
            const mode = typeof writeForPlayer === 'string' ? writeForPlayer : (writeForPlayer ? 'brief' : 'off');
            await page.locator('#bk-setup-persona-mode').selectOption(mode);
        }
    }
    await goToSetupStep(page, 'character', phone);
    await page.locator('#bk-setup-name').fill(name);
    await goToSetupStep(page, 'rules', phone);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='${tier}']`), phone);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='${length}']`), phone);
    await goToSetupStep(page, 'terms', phone);
    const begin = page.locator(`${ROOT} .bk-begin`);
    await expect(begin).toBeDisabled();
    await press(page, page.locator('#bk-setup-accept'), phone);
    await expect(begin).toBeEnabled();
    if (beforeBegin) {
        await beforeBegin();
        // Inactive setup pages are inert, so come back to the step that holds Begin.
        await goToSetupStep(page, 'terms', phone);
    }
    await press(page, begin, phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
}

export function tableState(page) {
    return page.evaluate(() => {
        const root = document.querySelector('#bk-root');
        const table = root?.querySelector('.bk-table-view');
        return {
            view: root?.dataset.bkView,
            phase: table?.dataset.bkPhase,
            plaques: root?.querySelectorAll('.bk-plaques .bk-plaque:not([disabled]):not(.bk-offer)').length || 0,
            offers: root?.querySelectorAll('.bk-offer').length || 0,
            reroll: Boolean(root?.querySelector('.bk-reroll:not([disabled])')),
            resume: Boolean(root?.querySelector('.bk-resume')),
        };
    });
}

// Waits until the table offers choices, an act break or the ending.
export async function waitForChoices(page) {
    await expect.poll(async () => {
        const state = await tableState(page);
        if (state.view !== 'table') return state.view;
        if (state.offers) return 'act-break';
        if (state.resume) return 'paused';
        return state.phase === 'awaiting-choice' && state.plaques ? 'choices' : 'waiting';
    }, { timeout: 30000, message: 'table settles' }).not.toBe('waiting');
    return tableState(page);
}

// The index of the safest plaque, preferring choices that move the Objective so act breaks come sooner.
export function bestPlaque(page) {
    return page.evaluate(() => {
        const plaques = [...document.querySelectorAll('#bk-root .bk-plaques .bk-plaque:not(.bk-offer)')];
        let index = -1;
        let score = -1;
        plaques.forEach((plaque, i) => {
            // A phone folds battle moves past the sixth behind 'more moves'.
            if (plaque.disabled || plaque.dataset.bkRisk === 'deadly' || !plaque.getClientRects().length) return;
            const odds = parseInt(plaque.querySelector('.bk-odds strong')?.textContent || '0', 10) || 0;
            const progress = /progress/i.test(plaque.querySelector('.bk-stakes')?.textContent || '') ? 100 : 0;
            if (odds + progress > score) { score = odds + progress; index = i; }
        });
        return { index, progress: score >= 100 };
    });
}

export async function chooseBest(page, phone) {
    await goToChoicesPage(page, phone);
    const { index } = await bestPlaque(page);
    const plaques = page.locator(`${ROOT} .bk-plaques .bk-plaque:not(.bk-offer)`);
    const confirmMove = page.locator(`${ROOT} [data-bk-confirm-move='true']`);
    if (index >= 0) {
        await goToChoice(page, plaques.nth(index), phone);
        await press(page, plaques.nth(index), phone);
        if (await confirmMove.isVisible().catch(() => false)) {
            await press(page, confirmMove, phone);
        }
        return;
    }
    // Every choice is Deadly: preview confirm in battle, or second press in exploration.
    await goToChoice(page, plaques.first(), phone);
    await press(page, plaques.first(), phone);
    if (await confirmMove.isVisible().catch(() => false)) {
        await press(page, confirmMove, phone);
        return;
    }
    await expect(plaques.first()).toHaveAttribute('data-bk-confirm', 'true');
    await press(page, plaques.first(), phone);
}

export async function takeAdvance(page, phone) {
    await goToChoicesPage(page, phone);
    const offer = page.locator(`${ROOT} .bk-offer`).first();
    const advance = page.locator(`${ROOT} .bk-advance-go`);
    await goToChoice(page, offer, phone);
    await press(page, offer, phone);
    await goToChoice(page, advance, phone);
    await press(page, advance, phone);
    await expect(page.locator(`${ROOT} .bk-act-break`)).toHaveCount(0, { timeout: 30000 });
}

// Plays ordinary turns until the table offers a fight.
export async function findEncounter(page, phone) {
    const encounter = page.locator(`${ROOT} .bk-encounter button.bk-plaque`);
    for (let step = 0; step < 40; step++) {
        const state = await waitForChoices(page);
        if (state.view !== 'table') break;
        if (await encounter.count()) {
            await goToChoicesPage(page, phone);
            // The fight can stand on a later page of choices.
            await goToChoice(page, encounter.first(), phone);
            return true;
        }
        if (state.offers) {
            await takeAdvance(page, phone);
            continue;
        }
        if (state.resume) {
            await goToChoicesPage(page, phone);
            await press(page, page.locator(`${ROOT} .bk-resume`), phone);
            continue;
        }
        const before = await currentTurnNumber(page);
        await chooseBest(page, phone);
        await expect.poll(async () => {
            const now = await tableState(page);
            return now.view !== 'table' || await currentTurnNumber(page) > before;
        }, { timeout: 30000 }).toBe(true);
    }
    return false;
}

// Reads the top bar as it is now. A locator would wait for ever once the ending replaces the table.
function topbarMeta(page) {
    return page.evaluate(() => document.querySelector('#bk-root .bk-topbar-meta')?.textContent || '');
}

// Plays the campaign to its ending; returns what happened on the way.
export async function playToEnd(page, { phone = false, maxSteps = 80, onActBreak } = {}) {
    const seen = { turns: 0, actBreaks: 0 };
    for (let step = 0; step < maxSteps; step++) {
        const state = await waitForChoices(page);
        if (state.view === 'ending' || state.view === 'chronicle') return seen;
        if (state.offers) {
            seen.actBreaks++;
            await goToChoicesPage(page, phone);
            if (onActBreak) await onActBreak(seen);
            await takeAdvance(page, phone);
            continue;
        }
        if (state.resume) {
            await goToChoicesPage(page, phone);
            await press(page, page.locator(`${ROOT} .bk-resume`), phone);
            continue;
        }
        const before = await currentTurnNumber(page);
        const beforeMeta = await topbarMeta(page);
        await chooseBest(page, phone);
        seen.turns++;
        await expect.poll(async () => {
            const now = await tableState(page);
            if (now.view !== 'table') return true;
            if (await currentTurnNumber(page) > before) return true;
            const nowMeta = await topbarMeta(page);
            return Boolean(beforeMeta && nowMeta && nowMeta !== beforeMeta);
        }, { timeout: 30000 }).toBe(true);
    }
    throw new Error('The campaign did not end within the step limit');
}

// Layout problems a person would notice: overflow, glass, small or clipped controls, short plaques.
export function layoutProblems(page) {
    return page.evaluate(() => {
        const root = document.querySelector('#bk-root');
        const problems = [];
        if (!root) return ['no #bk-root'];
        if (root.scrollWidth > root.clientWidth + 1) problems.push(`#bk-root overflows ${root.scrollWidth}>${root.clientWidth}`);
        if (document.documentElement.scrollWidth > innerWidth + 1) problems.push('document overflows');
        for (const node of root.querySelectorAll('*')) {
            const value = getComputedStyle(node).backdropFilter;
            if (value && value !== 'none') problems.push(`backdrop-filter on ${node.className}`);
        }
        const phone = matchMedia('(max-width: 768px)').matches;
        const rail = node => node.closest('.bk-rail, .bk-wizard-steps, .bk-studio-tabs, .bk-bld-tabs');
        const offPage = node => {
            const pageEl = node.closest('.bk-page');
            return Boolean(pageEl && pageEl.dataset.bkActive !== 'true');
        };
        // A compact control can still take a full 44px tap through a touch hit area (the tour
        // pill's coarse-pointer ::before), so probe the points a 44px target must own.
        const ownsTapArea = (node, rect) => {
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            const reach = 21.5;
            return [[x, y - reach], [x, y + reach], [x - reach, y], [x + reach, y]].every(([px, py]) => {
                const hit = document.elementFromPoint(px, py);
                return Boolean(hit && (hit === node || node.contains(hit)));
            });
        };
        for (const node of root.querySelectorAll('button, a.menu_button, [role=tab]')) {
            if (offPage(node)) continue;
            const rect = node.getBoundingClientRect();
            if (!rect.width || !rect.height) continue;
            if (phone && (rect.height < 44 || rect.width < 44) && !ownsTapArea(node, rect)) problems.push(`small target ${node.className} ${Math.round(rect.width)}x${Math.round(rect.height)}`);
            if (node.scrollWidth > node.clientWidth + 1) problems.push(`clipped text in ${node.className}`);
            if (!rail(node) && rect.right > innerWidth + 1) problems.push(`offscreen ${node.className}`);
        }
        if (phone) {
            for (const node of root.querySelectorAll('.bk-plaque')) {
                if (offPage(node)) continue;
                const rect = node.getBoundingClientRect();
                if (rect.height && rect.height < 56) problems.push(`short plaque ${Math.round(rect.height)}`);
            }
        }
        return [...new Set(problems)];
    });
}

// Text at 4.5:1 and marks at 3:1 against what is painted behind them, read through a canvas
// so color-mix() and oklch() resolve exactly as the browser paints them.
export function contrastProblems(page, { text: extraText = [] } = {}) {
    return page.evaluate(extra => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        const paint = value => {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = 'rgba(0, 0, 0, 0)';
            context.fillStyle = value;
            context.fillRect(0, 0, 1, 1);
            const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
            return [r, g, b, a / 255];
        };
        const over = (top, bottom) => [0, 1, 2].map(i => top[i] * top[3] + bottom[i] * (1 - top[3])).concat(1);
        const visible = node => {
            const pageEl = node.closest('.bk-page');
            if (pageEl && pageEl.dataset.bkActive !== 'true') return false;
            // A closed roll strip keeps its breakdown in the DOM but never paints it.
            if (node.closest('details:not([open]) > :not(summary)')) return false;
            const rect = node.getBoundingClientRect();
            const style = getComputedStyle(node);
            return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && Number(style.opacity) > 0.5;
        };
        // Every colour that can sit behind the node: a button's gradient counts at each of its stops.
        const behind = node => {
            const chain = [];
            for (let current = node; current; current = current.parentElement) chain.unshift(current);
            return chain.reduce((bases, current) => {
                const style = getComputedStyle(current);
                const filled = bases.map(base => over(paint(style.backgroundColor), base));
                if (!current.closest('button')) return filled;
                const layers = style.backgroundImage.match(/gradient\((?:[^()]|\([^()]*\))*\)/g) ?? [];
                return layers.reverse().reduce((below, layer) => {
                    const stops = (layer.match(/(?:rgba?|hsla?|oklch|oklab|lch|lab|color)\([^()]*\)/g) ?? []).map(paint);
                    return stops.length ? stops.flatMap(stop => below.map(base => over(stop, base))) : below;
                }, filled);
            }, [[255, 255, 255, 1]]);
        };
        const luminance = colour => {
            const [r, g, b] = colour.slice(0, 3).map(value => {
                const channel = value / 255;
                return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const ratio = (a, b) => {
            const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
            return (hi + 0.05) / (lo + 0.05);
        };
        const worst = (colour, backs) => Math.min(...backs.map(back => ratio(over(paint(colour), back), back)));
        const problems = [];
        const text = ['.bk-topbar-title', '.bk-topbar-meta', '.bk-topbar-clocks', '.bk-tier-badge', '.bk-section-title',
            '.bk-narration p', '.bk-bubble-name', '.bk-bubble-text p', '.bk-bubble-role', '.bk-bubble-badge',
            '.bk-pager-status', '.bk-working-title', '.bk-working-detail',
            '.bk-plaque-text', '.bk-odds', '.bk-stakes', '.bk-deadly', '.bk-reroll', '.bk-reroll-badge',
            '.bk-reroll-note', '.bk-ruling-check', '.bk-ruling-roll', '.bk-effects li', '.bk-final', '.bk-die', '.bk-stamp',
            '.bk-caption strong', '.bk-caption span', '.bk-name', '.bk-name .bk-quiet', '.bk-vital-head', '.bk-clock-label',
            '.bk-chip', '.bk-journal-list li', '.bk-empty', '.bk-quiet', '.bk-strip-vitals', '.bk-strip-reroll', '.bk-tab', ...extra];
        for (const selector of text) {
            for (const node of [...document.querySelectorAll(`#bk-root ${selector}`)].filter(visible).slice(0, 4)) {
                const value = worst(getComputedStyle(node).color, behind(node));
                if (value < 4.5) problems.push(`text ${selector} ${value.toFixed(2)}`);
            }
        }
        const marks = [
            ['.bk-seal', node => getComputedStyle(node).borderTopColor, node => behind(node.parentElement)],
            ['.bk-bar > span', node => getComputedStyle(node).backgroundColor, node => behind(node.parentElement)],
            ['.bk-wedge-on', node => getComputedStyle(node).fill, node => behind(node.closest('.bk-clock'))],
            ['.bk-stamp', node => getComputedStyle(node).borderTopColor, node => behind(node.parentElement)],
            ['.bk-meter-track > i', node => getComputedStyle(node).borderTopColor, node => behind(node.parentElement)],
            ['.bk-meter > i', node => getComputedStyle(node).color, node => behind(node.parentElement)],
        ];
        for (const [selector, colourOf, backOf] of marks) {
            for (const node of [...document.querySelectorAll(`#bk-root ${selector}`)].filter(visible).slice(0, 4)) {
                const value = worst(colourOf(node), backOf(node));
                if (value < 3) problems.push(`mark ${selector} ${value.toFixed(2)}`);
            }
        }
        return problems;
    }, extraText);
}

export async function useTheme(page, name) {
    await page.locator('#themes').evaluate((element, value) => window.jQuery(element).val(value).trigger('change'), name);
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.sbSurfaceTone)).toBe(name.endsWith('Dark') ? 'dark' : 'light');
}

export async function useAccent(page, rgba) {
    await page.evaluate(value => {
        for (const id of ['sb-accent-primary-picker', 'sb-accent-secondary-picker']) {
            document.getElementById(id).dispatchEvent(new CustomEvent('change', { bubbles: true, detail: { rgba: value } }));
        }
    }, rgba);
    await expect(page.locator('html')).toHaveAttribute('data-neconyan-accent', 'custom');
}

export async function useStyle(page, style) {
    await page.evaluate(id => window.NeconyanShell.applyTheme(id), style);
    await page.waitForFunction(id => document.documentElement.dataset.sbTheme === id
        && (id === 'calico' || Boolean(document.querySelector(`link[data-sb-shell-style="${id}"]`)?.sheet)), style);
}

export async function settle(page) {
    await page.evaluate(() => new Promise(resolve => window.requestAnimationFrame(() => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => resolve();
        channel.port2.postMessage(null);
    })));
}

/** Title, turn and control positions that a phone topbar keeps when its drawing badge appears or clears. */
export async function measureArtBadgeTopbar(page) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    return page.evaluate(() => {
        const bar = document.querySelector('#bk-root .bk-topbar');
        const box = node => {
            if (!node || !node.getClientRects().length) return null;
            const style = getComputedStyle(node);
            if (style.visibility === 'hidden' || style.display === 'none' || style.position === 'absolute') return null;
            const r = node.getBoundingClientRect();
            const round = value => Math.round(value * 100) / 100;
            return { left: round(r.left), right: round(r.right), top: round(r.top), bottom: round(r.bottom), width: round(r.width), clientWidth: node.clientWidth, scrollWidth: node.scrollWidth };
        };
        const controls = {};
        for (const [name, selector] of Object.entries({ back: '.bk-back', mute: '.bk-mute', menu: '.bk-menu-button', tier: '.bk-tier-badge' })) {
            controls[name] = box(bar.querySelector(selector));
        }
        return {
            titles: box(bar.querySelector('.bk-topbar-titles')),
            title: box(bar.querySelector('.bk-topbar-title')),
            meta: box(bar.querySelector('.bk-topbar-meta')),
            controls,
        };
    });
}

/** Checks the visible drawing badge shows its whole label inside the topbar, without clipping or covering controls. */
export async function assertArtBadgeUnclipped(page, expectedText) {
    const measure = () => page.evaluate(() => {
        const badge = document.querySelector('#bk-root .bk-topbar [data-bk-art-progress]');
        if (!badge) return { visible: false };
        const bar = badge.closest('.bk-topbar');
        const view = document.querySelector('#bk-root .bk-table-view');
        const style = getComputedStyle(badge);
        const badgeRect = badge.getBoundingClientRect();
        const barRect = bar.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(badge);
        const rects = [...range.getClientRects()].map(rect => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }));
        const overlaps = [...bar.querySelectorAll('button, .bk-tier-badge')]
            .filter(node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden')
            .filter(node => {
                const rect = node.getBoundingClientRect();
                return badgeRect.left < rect.right - 1 && badgeRect.right > rect.left + 1
                    && badgeRect.top < rect.bottom - 1 && badgeRect.bottom > rect.top + 1;
            })
            .map(node => node.className);
        const inside = rects.length > 0 && rects.every(rect => rect.left >= badgeRect.left - 1 && rect.right <= badgeRect.right + 1
            && rect.top >= badgeRect.top - 1 && rect.bottom <= badgeRect.bottom + 1
            && rect.left >= barRect.left - 1 && rect.right <= barRect.right + 1
            && rect.top >= barRect.top - 1 && rect.bottom <= barRect.bottom + 1);
        const rowNodes = [...bar.children].filter(node => node !== badge && node.getClientRects().length
            && getComputedStyle(node).visibility !== 'hidden' && getComputedStyle(node).position !== 'absolute');
        const ownRow = rowNodes.length > 0 && badgeRect.top >= Math.max(...rowNodes.map(node => node.getBoundingClientRect().bottom)) - 1;
        return {
            visible: badge.getClientRects().length > 0 && style.visibility !== 'hidden' && style.display !== 'none',
            ownRow,
            text: badge.textContent.trim(),
            rects,
            inside,
            overlaps,
            badgeWidth: Math.round(badgeRect.width),
            badgeInside: badgeRect.left >= 0 && badgeRect.right <= innerWidth && badgeRect.top >= barRect.top - 1 && badgeRect.bottom <= barRect.bottom + 1,
            docOverflowX: document.documentElement.scrollWidth - innerWidth,
            viewWidth: view ? Math.round(view.getBoundingClientRect().width) : null,
            viewOverflowX: view ? view.scrollWidth - view.clientWidth : 0,
            barOverflowX: bar.scrollWidth - bar.clientWidth,
            barOverflowY: bar.scrollHeight - bar.clientHeight,
            scrollOverflowX: badge.scrollWidth - badge.clientWidth,
            scrollOverflowY: badge.scrollHeight - badge.clientHeight,
            textOverflow: style.textOverflow,
            fontSize: style.fontSize,
            menuRight: Math.round(bar.querySelector('.bk-menu-button').getBoundingClientRect().right),
            width: innerWidth,
            wrapped: bar.hasAttribute('data-bk-badge-wrap'),
        };
    });
    const fit = await measure();
    const detail = JSON.stringify(fit);
    expect(fit.visible, detail).toBe(true);
    expect(fit.text, detail).toBe(expectedText);
    expect(fit.inside, detail).toBe(true);
    expect(fit.badgeInside, detail).toBe(true);
    expect(fit.overlaps, detail).toEqual([]);
    expect(fit.docOverflowX, detail).toBeLessThanOrEqual(0);
    expect(fit.viewOverflowX, detail).toBeLessThanOrEqual(0);
    expect(fit.barOverflowX, detail).toBeLessThanOrEqual(0);
    expect(fit.barOverflowY, detail).toBeLessThanOrEqual(0);
    expect(fit.scrollOverflowX, detail).toBeLessThanOrEqual(0);
    expect(fit.scrollOverflowY, detail).toBeLessThanOrEqual(0);
    expect(fit.textOverflow, detail).not.toBe('ellipsis');
    expect(fit.menuRight, detail).toBeLessThanOrEqual(fit.width);
    return fit;
}

export async function assertArtBadgeUnclippedAtLargeText(page, expectedText, { expectWrapped = false, expectOwnRow = false, keepFont = false } = {}) {
    await page.evaluate(() => { document.documentElement.style.fontSize = '24px'; });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    try {
        const fit = await assertArtBadgeUnclipped(page, expectedText);
        expect(parseFloat(fit.fontSize), JSON.stringify(fit)).toBeGreaterThan(14);
        if (expectWrapped) expect(fit.wrapped, JSON.stringify(fit)).toBe(true);
        if (expectOwnRow) expect(fit.ownRow, JSON.stringify(fit)).toBe(true);
        return fit;
    } finally {
        if (!keepFont) {
            await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        }
    }
}
