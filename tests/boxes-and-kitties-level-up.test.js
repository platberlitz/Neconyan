/* global globalThis */
import { afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import { installMiniDom, MiniEvent } from './boxes-and-kitties-mini-dom.js';

// Level-ups in the browser (plan 9.6 and 9.8): the lazy card, the stinger cue,
// the sheet's level and marks row, and Setup's Levelling choice.

let card;
let rows;
let slots;
let dom;

beforeAll(async () => {
    dom = installMiniDom();
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    card = await import('../public/scripts/boxes-and-kitties/components/level-up-card.js');
    rows = await import('../public/scripts/boxes-and-kitties/components/sheet-rows.js');
    slots = await import('../public/scripts/boxes-and-kitties/shared/audio-slots.js');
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
        expect(row.textContent).toBe('1 of 3 marks to level 4Perk slot openPower upgrade waiting');
        expect(row.querySelectorAll('.bk-badge')).toHaveLength(2);
    });

    test('says when the cap is reached and shows nothing for a campaign without levelling', () => {
        const capped = rows.sheetRows(SHEET, { level: 5, marks: 0, needed: 3, atCap: true, heldPerkSlots: 0, pendingPowerUpgrades: 0 });
        expect(capped.querySelector('[data-bk-widget=\'level\']').textContent).toBe('The highest level for this campaign');
        expect(rows.sheetRows(SHEET).querySelector('[data-bk-widget=\'level\']')).toBe(null);
    });
});
