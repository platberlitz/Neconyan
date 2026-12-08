import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NOTEBOOKS_DIR = path.resolve(HERE, '../public/scripts/notebooks');
const NOTES_CSS = fs.readFileSync(path.resolve(HERE, '../public/css/neconyan-notes.css'), 'utf8');
const MARKERS = /notes-dialog|notes-obsidian-dialog|notes-canvas-history|neconyan-note-proposal-review/;
const POPUP_CALL = /\b(?:dialog|callGenericPopup)\(\s*h\('(\w+)',\s*\{([^}]*)\}/g;

describe('Notebooks popup footer styling', () => {
    test('every popup opened with inline content carries a Notebooks marker class', () => {
        const unmarked = [];
        let checked = 0;
        for (const file of fs.readdirSync(NOTEBOOKS_DIR).filter(name => name.endsWith('.js'))) {
            const source = fs.readFileSync(path.join(NOTEBOOKS_DIR, file), 'utf8');
            for (const match of source.matchAll(POPUP_CALL)) {
                checked += 1;
                if (!MARKERS.test(match[2])) unmarked.push(`${file}: ${match[0]}`);
            }
        }
        expect(checked).toBeGreaterThan(5);
        expect(unmarked).toEqual([]);
    });

    test('footer rules never reach popups that are not Notebooks popups', () => {
        expect(NOTES_CSS).not.toMatch(/neconyan-notes-open\s+dialog\.popup/);
        expect(NOTES_CSS).toContain('dialog.popup:has(.notes-dialog, .notes-obsidian-dialog, .notes-canvas-history, .neconyan-note-proposal-review) .popup-controls');
    });
});
