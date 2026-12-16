/* global document, window, getComputedStyle */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, findEncounter, goToSetupStep, layoutProblems, openAccount, openMode, openStudioTab, press, screenshot, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

// Battle layout (spec 8.20.7): a crowded fight, three foes, a party of four
// and six moves, fits a phone at 393x852 and a desktop at 1280x900. A real
// battle is started, then the campaign answer is filled out to that size so
// the check does not depend on the dice.

test.describe.configure({ mode: 'serial' });

const CAMPAIGN = /\/api\/boxes-and-kitties\/campaigns\/[^/?]+(?:\?.*)?$/;
const STREAM = /\/api\/boxes-and-kitties\/campaigns\/[^/?]+\/stream/;
const EXTRA_FOES = ['Dock Lurker', 'Net Hauler'];
const EXTRA_MEMBERS = ['Nell Harrow', 'Odo Finch'];

function crowd(view) {
    const state = view?.state;
    const battle = state?.mode === 'battle' ? state.battle : null;
    if (!battle?.actors?.length) return view;
    const standing = { downed: false, dying: null, out: null, statuses: [] };
    const party = battle.actors.filter(actor => actor.side === 'party');
    const foes = battle.actors.filter(actor => actor.side === 'foe').slice(0, 3).map(foe => ({ ...foe, ...standing }));
    const member = party.find(actor => actor.kind === 'member');
    if (!foes.length || !member) return view;
    for (const name of EXTRA_FOES) {
        if (foes.length >= 3) break;
        foes.push({ ...foes[0], ...standing, id: `e-layout-${foes.length}`, name, hp: foes[0].hpMax });
    }
    for (const name of EXTRA_MEMBERS) {
        if (party.length >= 4) break;
        party.push({ ...member, ...standing, id: `layout-${party.length}`, name, role: 'support', stance: 'balanced', hp: member.hpMax });
    }
    battle.actors = [...party, ...foes];
    const intent = battle.intents?.[0] ?? { kind: 'attack', band: 'solid', area: false, targetId: 'pc', label: 'Attacks you.' };
    battle.intents = foes.map(foe => battle.intents?.find(entry => entry.enemyId === foe.id) ?? { ...intent, enemyId: foe.id });
    const offered = state.choices?.offered ?? [];
    const cards = offered.slice(0, 6);
    for (let index = 0; cards.length && cards.length < 6; index += 1) {
        const source = offered[index % offered.length];
        cards.push({ ...source, id: `${source.id}-layout-${index}` });
    }
    state.choices = { ...state.choices, offered: cards };
    return view;
}

async function crowdBattle(page) {
    await page.route(STREAM, route => route.abort());
    await page.route(CAMPAIGN, async route => {
        if (route.request().method() !== 'GET') return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        return route.fulfill({ response, json: body?.state ? crowd(body) : body });
    });
}

// Table Studio's back button reopens the campaign, which fetches it again.
async function openStudio(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
    return page.locator(`${ROOT} .bk-studio-back`);
}

function measure(page, phone) {
    return page.evaluate(isPhone => {
        const root = document.querySelector('#bk-root');
        const shown = element => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
        const rect = element => element.getBoundingClientRect();
        const name = element => `${element.className || element.tagName}: ${(element.getAttribute('aria-label') || element.textContent || '').trim().slice(0, 40)}`;
        const problems = [];

        const targets = root.querySelectorAll('.bk-battle button, .bk-battle-sheet button, .bk-choices button');
        for (const target of targets) {
            if (!shown(target) || target.disabled) continue;
            if (target.closest('.bk-reroll-row') && !isPhone) continue;
            const box = rect(target);
            if (box.height < 44 || box.width < 44) problems.push(`small target ${Math.round(box.width)}x${Math.round(box.height)} ${name(target)}`);
        }
        for (const plaque of root.querySelectorAll('.bk-deck .bk-plaque')) {
            if (shown(plaque) && rect(plaque).height < 56) problems.push(`short plaque ${name(plaque)}`);
        }

        const plate = root.querySelector('.bk-battle-plate');
        const plateBox = rect(plate);
        const style = getComputedStyle(plate);
        const share = (value, fallback) => (Number.parseFloat(value) || fallback) / 100;
        const focus = {
            x: plateBox.left + plateBox.width * share(style.getPropertyValue('--bk-focus-x'), 50),
            y: plateBox.top + plateBox.height * share(style.getPropertyValue('--bk-focus-y'), 50),
        };
        for (const medallion of plate.querySelectorAll('.bk-medallion')) {
            const box = rect(medallion);
            if (shown(medallion) && focus.x >= box.left && focus.x <= box.right && focus.y >= box.top && focus.y <= box.bottom) {
                problems.push(`medallion covers the focal point: ${name(medallion.closest('.bk-actor'))}`);
            }
        }

        const foes = [...plate.querySelectorAll('.bk-actor[data-bk-side=\'foe\']:not(.bk-foe-more)')];
        for (const foe of foes) {
            const badge = foe.querySelector('.bk-intent');
            const box = badge && rect(badge);
            if (!badge || !shown(badge) || box.left < 0 || box.right > window.innerWidth) problems.push(`intent hidden: ${name(foe)}`);
        }

        const health = isPhone
            ? root.querySelector('.bk-party-strip .bk-actor[data-bk-kind=\'pc\'] .bk-actor-health')
            : root.querySelector('.bk-battle-sheet .bk-vital[data-bk-vital=\'health\']');
        const healthBox = health && rect(health);
        if (!health || !shown(health) || healthBox.bottom > window.innerHeight || healthBox.right > window.innerWidth) problems.push('player Health is out of view');

        for (const element of root.querySelectorAll('*')) {
            const overflow = getComputedStyle(element).overflowX;
            if (!['auto', 'scroll'].includes(overflow) || element.scrollWidth <= element.clientWidth + 1) continue;
            if (!element.classList.contains('bk-rail')) problems.push(`scrolls sideways: ${name(element)}`);
        }

        const deck = [...root.querySelectorAll('.bk-deck .bk-plaque')].filter(shown);
        const fold = deck.filter(plaque => rect(plaque).top >= window.innerHeight).length;
        // Wave 2: one vertical scroll area on phones, and the first three moves show whole once scrolled to.
        const view = root.querySelector('.bk-table-view');
        const scrollers = [...view.querySelectorAll('*')].filter(element => {
            const overflow = getComputedStyle(element).overflowY;
            return ['auto', 'scroll'].includes(overflow) && element.scrollHeight > element.clientHeight + 1 && !element.closest('.bk-right');
        });
        if (isPhone && scrollers.length > 1) problems.push(`nested scroll areas: ${scrollers.map(name).join(' | ')}`);
        if (isPhone && deck[2]) {
            deck[2].scrollIntoView({ block: 'end' });
            for (const plaque of deck.slice(0, 3)) {
                const box = rect(plaque);
                let clipped = box.top < -1 || box.bottom > window.innerHeight + 1;
                for (let node = plaque.parentElement; node && node !== root && !clipped; node = node.parentElement) {
                    if (getComputedStyle(node).overflowY === 'visible') continue;
                    const clip = rect(node);
                    clipped = box.top < clip.top - 1 || box.bottom > clip.bottom + 1;
                }
                if (clipped) problems.push(`move clipped: ${name(plaque)}`);
            }
            for (const element of scrollers) element.scrollTop = 0;
        }
        const scroller = root.querySelector('.bk-scroll');
        return {
            problems,
            foes: foes.length,
            party: plate.querySelectorAll('.bk-party-strip .bk-actor[data-bk-side=\'party\']').length,
            cards: root.querySelectorAll('.bk-deck .bk-plaque').length,
            visibleCards: deck.length,
            belowFold: fold,
            deckTop: Math.round(deck[0] ? rect(deck[0]).top + scroller.scrollTop : 0),
        };
    }, phone);
}

async function settleBattle(page) {
    await expect(page.locator(`${ROOT} .bk-battle`)).toBeVisible({ timeout: 30000 });
    await expect.poll(() => page.locator(`${ROOT} .bk-battle-plate .bk-actor[data-bk-side='foe']:not(.bk-foe-more)`).count()).toBe(3);
    await expect.poll(() => page.locator(`${ROOT} .bk-deck .bk-plaque`).count()).toBe(6);
    await page.evaluate(() => document.querySelector('#bk-root .bk-scroll')?.scrollTo(0, 0));
}

for (const device of ['phone', 'desktop']) {
    test(`a crowded battle fits the ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const phone = device === 'phone';
        const { page } = await openAccount(app, { phone });
        if (!phone) await page.setViewportSize({ width: 1280, height: 900 });
        await openMode(page);
        await beginCampaign(page, {
            phone,
            name: 'Pip Marlow',
            tier: 'housecat',
            length: 'standard',
            gm: 'bella',
            beforeBegin: async () => {
                await goToSetupStep(page, 'gm', phone);
                await press(page, page.locator(`${ROOT} .bk-gm-story label`), phone);
                await expect(page.locator('#bk-setup-gm-story')).toBeChecked();
                await goToSetupStep(page, 'terms', phone);
            },
        });
        expect(await findEncounter(page, phone), 'the table offers a fight').toBe(true);
        await press(page, page.locator(`${ROOT} .bk-encounter .bk-plaque`), phone);
        await expect(page.locator(`${ROOT} .bk-battle`)).toBeVisible({ timeout: 30000 });
        await waitForChoices(page);

        await crowdBattle(page);
        await press(page, await openStudio(page, phone), phone);
        await settleBattle(page);

        // P0-21: the deck did not fit under the folio plate on a phone, so
        // phones always draw the compact battle layout.
        if (phone) await expect(page.locator(ROOT)).toHaveAttribute('data-bk-b-layout', 'compact');
        const first = await measure(page, phone);
        const firstName = phone ? 'compact' : 'folio';
        info.annotations.push({ type: 'fold', description: `${device} ${firstName}: ${first.visibleCards} of ${first.cards} moves shown, ${first.belowFold} below the fold, deck starts at ${first.deckTop}px` });
        expect(first.party).toBe(4);
        expect(first.problems).toEqual([]);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `battle-layout-${device}`);

        const studioBack = await openStudio(page, phone);
        await openStudioTab(page, 'choices-widgets', phone);
        const layoutField = page.locator(`${ROOT} .bk-studio-field[data-bk-field='battle.layout']`);
        if (phone) {
            await expect(layoutField).toHaveAttribute('data-bk-capped', 'true');
            await expect(layoutField.locator('.bk-studio-note')).toContainText('compact battle layout');
            await press(page, studioBack, phone);
            return;
        }
        // Compact keeps every hard lock in view as well.
        await press(page, layoutField.locator('.bk-studio-segment[data-bk-value=\'compact\']'), phone);
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-b-layout', 'compact');
        await press(page, studioBack, phone);
        await settleBattle(page);
        const compact = await measure(page, phone);
        info.annotations.push({ type: 'fold', description: `${device} compact: ${compact.visibleCards} of ${compact.cards} moves shown, ${compact.belowFold} below the fold, deck starts at ${compact.deckTop}px` });
        expect(compact.problems).toEqual([]);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `battle-layout-${device}-compact`);
    });
}
