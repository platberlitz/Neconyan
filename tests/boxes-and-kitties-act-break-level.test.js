/* global globalThis */
import { beforeAll, describe, expect, test } from '@jest/globals';
import { installMiniDom } from './boxes-and-kitties-mini-dom.js';

// The act break (plan 9.6): a level gained at an act end heads the existing
// screen above the three advances, with any perk it brought, so an act end is
// one screen, not two. Without a level the screen is as it was.

let actBreak;
let dom;

beforeAll(async () => {
    dom = installMiniDom();
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    actBreak = await import('../public/scripts/boxes-and-kitties/views/act-break.js');
});

function view(level) {
    return {
        state: {
            act: 1,
            sheet: { supplies: 2 },
            clocks: { doom: { now: 1, max: 6 }, objective: { now: 3, max: 3 } },
            party: null,
            advance: {
                act: 1,
                offers: [{ id: 'train-most', training: { stealth: 5 } }, { id: 'hardy', maxHealth: 2, heal: 2 }],
                restExtraSupplies: 0,
                ...(level ? { level } : {}),
            },
        },
    };
}

describe('act break level header', () => {
    test('shows the level and any perk above the advances', () => {
        const node = actBreak.renderActBreak(view({ level: 3, perks: [{ name: 'Iron Nerve', sentence: 'Steady.' }] }), { onAdvance: () => {} });
        dom.document.body.replaceChildren(node);
        const header = node.querySelector('.bk-act-level');
        expect(header.textContent).toBe('Level 3. New perk: Iron Nerve');
        expect(node.querySelector('.bk-act-banner').contains(header)).toBe(true);
        expect(node.querySelectorAll('.bk-offer')).toHaveLength(2);
    });

    test('is absent when the act end gave no level', () => {
        const node = actBreak.renderActBreak(view(null), { onAdvance: () => {} });
        expect(node.classList.contains('bk-folio')).toBe(true);
        expect(node.classList.contains('bk-act-break')).toBe(true);
        expect(node.querySelector('.bk-act-level')).toBe(null);
        expect(node.querySelector('.bk-act-title').textContent).toBe('End of Act 1');
    });
});
