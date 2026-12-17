import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(`../public/scripts/boxes-and-kitties/${path}`, import.meta.url), 'utf8');
const setup = read('views/setup.js');
const editor = read('views/scenario-editor.js');

describe('Boxes & Kitties setup for your own world', () => {
    test('the style pack is optional and starts on the player\'s own world', () => {
        expect(editor).toContain('label: \'None (use my world)\'');
        expect(editor).toContain('id: \'open-table\'');
        expect(editor).toMatch(/usable = \[OWN_WORLD, \.\.\.genres/);
        expect(editor).toContain('\'Style pack\'');
        expect(editor).toContain('Optional. Pick one by name to borrow its rules, names and art.');
    });

    test('drawing the first scene never asks for a House Game Master sprite', () => {
        expect(setup).toContain('Draw the first scene (Quick Image Gen)');
        expect(setup).not.toContain('Create opening art automatically');
        const payload = setup.match(/openingArt: \{ background: true, gm: ([^}]+) \}/);
        expect(payload).not.toBeNull();
        expect(payload[1]).toContain('house|bundled');
        const houseKinds = new RegExp(payload[1].match(/\/(.+?)\//)[1]);
        expect(houseKinds.test('house')).toBe(true);
        expect(houseKinds.test('bundled')).toBe(true);
        expect(houseKinds.test('custom')).toBe(false);
    });

    test('an own world keeps the Game Master in their classic outfit', () => {
        expect(setup).toContain('genreId === \'open-table\'');
        expect(setup).toContain('Your Game Master keeps their classic outfit.');
    });
});
