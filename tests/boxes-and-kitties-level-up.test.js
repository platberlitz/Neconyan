/* global globalThis */
import { afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import { installMiniDom, MiniEvent } from './boxes-and-kitties-mini-dom.js';

// Level-ups in the browser (plan 9.6 and 9.8): the lazy card, the stinger cue,
// the sheet's level and marks row, and Setup's Levelling choice.

let card;
let rows;
let slots;
let upgrade;
let dom;

beforeAll(async () => {
    dom = installMiniDom();
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    card = await import('../public/scripts/boxes-and-kitties/components/level-up-card.js');
    rows = await import('../public/scripts/boxes-and-kitties/components/sheet-rows.js');
    slots = await import('../public/scripts/boxes-and-kitties/shared/audio-slots.js');
    upgrade = await import('../public/scripts/boxes-and-kitties/components/power-upgrade.js');
});

afterEach(() => {
    dom.document.body.replaceChildren();
});

const UP = {
    key: 'level-3',
    level: 3,
    atActEnd: false,
    reasons: ['You brought down The Warden'],
    growth: [{ skill: 'stealth', label: 'Stealth', amount: 3, rating: 61 }],
    attribute: null,
    speciality: null,
    perks: [{ name: 'Iron Nerve', sentence: 'Steady under fire.', earnedBy: 'showdown-won' }],
    powerUpgrade: true,
    cue: 'stinger-level-up',
};

function table() {
    const root = dom.document.createElement('div');
    const choice = dom.document.createElement('button');
    choice.className = 'bk-plaque';
    root.append(choice);
    dom.document.body.append(root);
    return { root, choice };
}

describe('level-up card', () => {
    test('is a labelled dialog with the level, the reason, the growth and the perk, and focuses Continue', () => {
        const { root } = table();
        const said = [];
        card.showLevelUp(root, UP, text => said.push(text));
        const node = root.querySelector('.bk-levelup');
        expect(node.getAttribute('role')).toBe('dialog');
        expect(node.getAttribute('aria-labelledby')).toBe('bk-levelup-title');
        expect(root.querySelector('#bk-levelup-title').textContent).toBe('Level 3');
        expect([...node.querySelectorAll('p')].map(p => p.textContent)).toEqual([
            'You brought down The Warden',
            'Stealth +3, now 61',
            'New perk: Iron Nerve. Steady under fire.',
            'A power upgrade waits on your sheet',
        ]);
        expect(dom.document.activeElement.textContent).toBe('Continue');
        expect(said).toEqual(['Level 3. You brought down The Warden. Stealth +3, now 61. New perk: Iron Nerve. Steady under fire. A power upgrade waits on your sheet.']);
    });

    test('Continue and Esc close it and return focus to the choices', () => {
        const { root, choice } = table();
        card.showLevelUp(root, UP, () => {});
        root.querySelector('.bk-levelup button').click();
        expect(root.querySelector('.bk-levelup')).toBe(null);
        expect(dom.document.activeElement).toBe(choice);
        card.showLevelUp(root, UP, () => {});
        root.querySelector('.bk-levelup').dispatchEvent(new MiniEvent('keydown', { key: 'Escape' }));
        expect(root.querySelector('.bk-levelup')).toBe(null);
    });

    test('one card at a time', () => {
        const { root } = table();
        card.showLevelUp(root, UP, () => {});
        card.showLevelUp(root, { ...UP, level: 4, key: 'level-4' }, () => {});
        expect(root.querySelectorAll('.bk-levelup')).toHaveLength(1);
        expect(root.querySelector('#bk-levelup-title').textContent).toBe('Level 4');
    });
});

describe('level-up cue', () => {
    const state = (phase, latest) => ({ id: 'c', state: { phase, levels: latest ? { latest } : undefined } });

    test('the table cue plays the stinger, with the victory stinger as its fallback', () => {
        expect(slots.cuesForEvent('level-up')).toEqual([{ cue: 'stinger-level-up', delayMs: 0 }]);
        expect(slots.SFX_CUE_MAP['stinger-level-up'].fallback).toBe('stinger-victory');
    });

    test('an act end that gives a level drops the act-break cue so only one sound plays', () => {
        expect(slots.viewEvents(state('awaiting-choice'), state('awaiting-advance'))).toEqual([{ type: 'act-break', data: {} }]);
        expect(slots.viewEvents(state('awaiting-choice'), state('awaiting-advance', { key: 'level-2', atActEnd: true }))).toEqual([]);
    });
});

describe('sheet level row', () => {
    const SHEET = { level: 3, attributes: {}, ratings: {}, scale: {}, specialities: [], traits: [], perks: [], weaknesses: [] };

    test('shows the marks towards the next level and what waits', () => {
        const node = rows.sheetRows(SHEET, { level: 3, marks: 1, needed: 3, atCap: false, heldPerkSlots: 1, pendingPowerUpgrades: 1 });
        const row = node.querySelector('[data-bk-widget=\'level\']');
        expect(row.textContent).toBe('1 of 3 marks to level 4Perk slot openUpgrade a power');
        expect(row.querySelectorAll('.bk-badge')).toHaveLength(1);
        expect(row.querySelector('button[data-bk-power-upgrade]').className).toContain('bk-button');
    });

    test('says when the cap is reached and shows nothing for a campaign without levelling', () => {
        const capped = rows.sheetRows(SHEET, { level: 5, marks: 0, needed: 3, atCap: true, heldPerkSlots: 0, pendingPowerUpgrades: 0 });
        expect(capped.querySelector('[data-bk-widget=\'level\']').textContent).toBe('The highest level for this campaign');
        expect(rows.sheetRows(SHEET).querySelector('[data-bk-widget=\'level\']')).toBe(null);
    });

    test('leaves the fight skills out of a kamige without fights, and nowhere else', () => {
        const shown = options => rows.sheetRows(SHEET, null, options).querySelectorAll('[data-bk-skill]').map(row => row.dataset.bkSkill);
        const peaceful = shown({ fights: false });
        expect(peaceful).not.toContain('melee');
        expect(peaceful).not.toContain('ranged');
        expect(peaceful).toContain('defence');
        expect(shown()).toEqual(expect.arrayContaining(['melee', 'ranged', ...peaceful]));
        expect(shown({ fights: true })).toEqual(shown());
    });
});

describe('power upgrade pick', () => {
    const VIEW = {
        id: 'abcdefghijklmnopqrst',
        state: { seq: 41, levels: { upgrades: [{ cardId: 'k1', name: 'Harpoon Thrust', options: [
            { id: 'band', label: 'Stronger: Heavy', line: 'A heavy martial attack at close range' },
            { id: 'rider', label: 'Adds Exposed for 1 round', line: 'A solid martial attack at close range' },
        ] }] } },
    };

    test('lists each power with its checked options and sends the one picked', async () => {
        const { root } = table();
        const calls = [];
        let refetched = 0;
        const said = [];
        upgrade.showPowerUpgrade(root, { api: { call: async (...args) => { calls.push(args); return {}; } }, getView: () => VIEW, onRefetch: async () => { refetched += 1; }, say: text => said.push(text) });
        const dialog = root.querySelector('.bk-levelup');
        expect(dialog.getAttribute('role')).toBe('dialog');
        expect(root.querySelector('#bk-upgrade-title').textContent).toBe('Upgrade a power');
        expect([...dialog.querySelectorAll('.bk-option')].map(node => node.textContent)).toEqual(['Harpoon Thrust2 ways to upgrade']);
        expect(dialog.textContent).not.toContain('null');
        expect(dom.document.activeElement.dataset.bkUpgradeCard).toBe('k1');
        dialog.querySelector('[data-bk-upgrade-card=\'k1\']').click();
        expect(root.querySelector('#bk-upgrade-title').textContent).toBe('Harpoon Thrust');
        expect([...dialog.querySelectorAll('.bk-option')].map(node => node.textContent)).toEqual([
            'Stronger: HeavyA heavy martial attack at close range',
            'Adds Exposed for 1 roundA solid martial attack at close range',
        ]);
        expect(dom.document.activeElement.dataset.bkUpgrade).toBe('band');
        expect(dialog.textContent).not.toContain('null');
        [...dialog.querySelectorAll('button')].at(-1).click();
        expect(root.querySelector('#bk-upgrade-title').textContent).toBe('Upgrade a power');
        dialog.querySelector('[data-bk-upgrade-card=\'k1\']').click();
        dialog.querySelector('[data-bk-upgrade=\'rider\']').click();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(calls).toEqual([['POST', '/campaigns/abcdefghijklmnopqrst/power-upgrade', { seq: 41, cardId: 'k1', option: 'rider' }]]);
        expect(refetched).toBe(1);
        expect(said).toEqual(['Power upgraded.']);
        expect(root.querySelector('.bk-levelup')).toBe(null);
    });

    test('says plainly when nothing can be upgraded, and Esc or Not now closes it', () => {
        const { root } = table();
        upgrade.showPowerUpgrade(root, { api: { call: async () => ({}) }, getView: () => ({ id: 'x', state: { seq: 1, levels: { upgrades: [] } } }), say: () => {} });
        expect(root.querySelector('.bk-levelup p').textContent).toBe('None of your powers can be upgraded right now.');
        root.querySelector('.bk-levelup').dispatchEvent(new MiniEvent('keydown', { key: 'Escape' }));
        expect(root.querySelector('.bk-levelup')).toBe(null);
    });
});
