import { describe, expect, test } from '@jest/globals';
import { LIBRARY_FACES, mapFromLibrary, mapToLibrary, similarRows } from '../public/scripts/extensions/expressions/library-face-map.js';
import { WORKSHOP_FACES } from '../src/boxes-and-kitties/art/store.js';
import { EXPRESSION_POSES } from '../public/scripts/extensions/expressions/sprite-prompts.js';

const DEFAULT_EXPRESSIONS = Object.keys(EXPRESSION_POSES);
const labelFor = (rows, face) => rows.find(row => row.face === face)?.label;

describe('the map between chat moods and Library faces', () => {
    test('covers exactly the faces Boxes & Kitties stores', () => {
        expect([...LIBRARY_FACES].sort()).toEqual([...WORKSHOP_FACES].sort());
        expect(mapToLibrary([]).map(row => row.label)).toEqual(Array(14).fill(''));
    });

    test('a custom expression with the same name wins over the suggested mood', () => {
        expect(labelFor(mapToLibrary(['joy', 'pleased']), 'pleased')).toBe('pleased');
        expect(labelFor(mapToLibrary(['joy']), 'pleased')).toBe('joy');
    });

    test('every full chat set gives each suggested face a real mood', () => {
        const labels = mapToLibrary(DEFAULT_EXPRESSIONS).map(row => row.label).filter(Boolean);
        expect(labels.length).toBeGreaterThan(0);
        expect(labels.filter(label => !DEFAULT_EXPRESSIONS.includes(label))).toEqual([]);
    });

    test('faces with no matching mood stay out unless a mood has that name', () => {
        const rows = mapFromLibrary(['smug', 'combat-ready', 'combat-struck', 'pleased']);
        for (const face of ['smug', 'combat-ready', 'combat-struck']) expect(labelFor(rows, face)).toBe('');
        expect(labelFor(rows, 'pleased')).toBe('joy');
        expect(labelFor(mapFromLibrary(['smug'], ['smug']), 'smug')).toBe('smug');
    });

    test('similar moods fill gaps only and never a mood that has a picture', () => {
        const rows = similarRows([{ face: 'pleased', label: 'joy' }], ['relief']);
        expect(rows).toContainEqual({ face: 'pleased', label: 'gratitude' });
        expect(rows.map(row => row.label)).not.toContain('relief');
        expect(rows.map(row => row.label)).not.toContain('joy');
    });
});
