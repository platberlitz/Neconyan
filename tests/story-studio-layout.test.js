/**
 * Story Studio layout (Story Mode): per-device pane layout in localStorage, the manuscript
 * font size setting and the full studio wiring contract (Inspector tabs, header actions,
 * resize handles, prewrite tray and the cross-module callbacks).
 */
import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';

import {
    LAYOUT_KEY,
    LAYOUT_TABS,
    WIDTH_BOUNDS,
    clampWidth,
    normalizeLayout,
    readLayout,
    writeLayout,
} from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/layout-store.js';
import {
    DEFAULT_SETTINGS,
    FONT_SIZE_BOUNDS,
    normalizeFontSize,
    normalizeSettings,
} from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/core.js';

const root = new URL('../public/scripts/extensions/third-party/Neconyan-Story-Mode/', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

function memoryStorage(initial = {}) {
    const values = new Map(Object.entries(initial));
    return {
        values,
        getItem: (key) => (values.has(key) ? values.get(key) : null),
        setItem: (key, value) => values.set(key, String(value)),
    };
}

describe('Story Studio per-device layout', () => {
    it('clamps pane widths into safe bounds and rejects junk', () => {
        expect(clampWidth('binder', 120)).toBe(WIDTH_BOUNDS.binder.min);
        expect(clampWidth('binder', 9000)).toBe(WIDTH_BOUNDS.binder.max);
        expect(clampWidth('inspector', 301.6)).toBe(302);
        expect(clampWidth('inspector', 'wide')).toBeNull();
        expect(clampWidth('inspector', -4)).toBeNull();
        expect(clampWidth('chat', 300)).toBeNull();
    });

    it('normalises every key and drops unknown values', () => {
        expect(normalizeLayout({ binder: 'open', inspector: 'sideways', tab: 'memory', zen: 'yes', binderWidth: 250, extra: 1 })).toEqual({
            binder: 'open',
            inspector: null,
            binderWidth: 250,
            inspectorWidth: null,
            tab: null,
            zen: null,
            chatTools: null,
        });
        expect(normalizeLayout({ chatTools: 'yes' }).chatTools).toBeNull();
        expect(normalizeLayout({ chatTools: true }).chatTools).toBe(true);
        expect(LAYOUT_TABS).toEqual(['codex', 'ideas', 'workshop', 'librarian', 'prompts']);
    });

    it('reads and merges the stored layout without touching account settings', () => {
        const storage = memoryStorage();
        expect(readLayout(storage)).toEqual(normalizeLayout(null));
        writeLayout({ binder: 'closed', inspectorWidth: 420 }, storage);
        writeLayout({ tab: 'librarian', zen: true }, storage);
        expect(JSON.parse(storage.values.get(LAYOUT_KEY))).toEqual({
            binder: 'closed',
            inspector: null,
            binderWidth: null,
            inspectorWidth: 420,
            tab: 'librarian',
            zen: true,
            chatTools: null,
        });
    });

    it('survives broken JSON and storage that refuses writes', () => {
        expect(readLayout(memoryStorage({ [LAYOUT_KEY]: '{oops' }))).toEqual(normalizeLayout(null));
        const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } };
        expect(writeLayout({ binder: 'open' }, full).binder).toBe('open');
    });

    it('keeps the layout out of the account settings and stores Zen per device', () => {
        const studio = read('src/studio.js');
        expect(studio).toContain('import { WIDTH_BOUNDS, clampWidth, readLayout, writeLayout } from \'./layout-store.js\';');
        expect(studio).toContain('writeLayout({ zen');
        expect(studio).not.toContain('api.updateSettings({ zen');
        expect(studio).toContain('writeLayout({ tab: id });');
    });
});

describe('Story Studio manuscript font size', () => {
    it('follows the app by default and clamps custom sizes', () => {
        expect(DEFAULT_SETTINGS.fontSize).toBe(0);
        expect(normalizeFontSize(undefined)).toBe(0);
        expect(normalizeFontSize('nope')).toBe(0);
        expect(normalizeFontSize(8)).toBe(FONT_SIZE_BOUNDS.min);
        expect(normalizeFontSize(40)).toBe(FONT_SIZE_BOUNDS.max);
        expect(normalizeFontSize(17.4)).toBe(17);
        expect(normalizeSettings({ fontSize: 19 }).fontSize).toBe(19);
    });

    it('drives --sbst-font-size from the Typography popover', () => {
        const studio = read('src/studio.js');
        expect(studio).toContain('\'Font Size\'');
        expect(studio).toContain('sbstory-font-size-slider');
        expect(studio).toContain('setProperty(\'--sbst-font-size\'');
        expect(studio).toContain('removeProperty(\'--sbst-font-size\')');
    });
});

describe('Story Studio wiring contract', () => {
    it('offers four Inspector tabs with Memory inside the Librarian', () => {
        const studio = read('src/studio.js');
        expect(studio).toContain('{ id: \'codex\', label: \'Codex\' }');
        expect(studio).toContain('{ id: \'workshop\', label: \'Workshop\' }');
        expect(studio).toContain('{ id: \'librarian\', label: \'Librarian\' }');
        expect(studio).toContain('{ id: \'prompts\', label: \'Prompts & Debug\' }');
        expect(studio).not.toContain('{ id: \'memory\', label: \'Memory\' }');
    });

    it('puts Prompt Blocks, Story Wizard, Export and, on phones, Connection and Paper & Type in the More menu', () => {
        const studio = read('src/studio.js');
        expect(studio).toContain('\'Prompt Blocks\'');
        expect(studio).toContain('\'Story Wizard\'');
        expect(studio).toContain('\'Export\'');
        expect(studio).toMatch(/media\.phone[\s\S]{0,400}studioMenuItem\('Connection'[\s\S]{0,300}studioMenuItem\('Paper & Type'/);
        expect(studio).toContain('studioMenuItem(\'Show chat tools\'');
        expect(studio).not.toContain('phone-preset-slot');
        expect(studio).toContain('export function configureStudio(');
        expect(studio).toContain('export function runAction(');
    });

    it('adds keyboard-operable resize handles for both desktop panes', () => {
        const studio = read('src/studio.js');
        expect(studio).toContain('role: \'separator\'');
        expect(studio).toContain('ArrowLeft');
        expect(studio).toContain('ArrowRight');
        expect(studio).toContain('setPointerCapture');
    });

    it('connects every Wave 1 module through studio-wiring', () => {
        const wiring = read('src/studio-wiring.js');
        for (const needle of [
            'installLibrarian(',
            'renderContextBudgetFooter(',
            'renderPromptsDebugTab(',
            'renderPrewriterPanel(',
            'renderDirectionsTray(',
            'registerSelectionCallbacks(',
            'registerPassageCallbacks(',
            'openCharacterChatAtCutoff',
            'openPassageRefine(',
            'getLastActivatedLore: () => debug.lastActivation()',
            'import(\'./media.js\')',
            'import(\'./wizard.js\')',
            'import(\'./export.js\')',
        ]) {
            expect(wiring).toContain(needle);
        }
        // The entry loads the writing tools on first use, so the wiring lives in the tools module.
        const tools = read('src/main.js');
        expect(tools).toContain('import * as wiring from \'./studio-wiring.js\';');
        expect(tools).toContain('wiring.installStudioWiring({ getWorkshop, showStories });');
        expect(tools).toContain('wiring.stopStudioWiring();');
        expect(tools).toContain('wiring.studioChatChanged();');
        expect(read('index.js')).toContain('import(\'./src/main.js\')');
    });
});
