'use strict';
/* global globalThis */

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
    AUTO_EDIT_NOTE,
    MAX_AUTO_EDIT_SNAPSHOTS,
    MIN_SNAPSHOT_CHANGE,
    REFINE_CHIPS,
    VARIATION_SOURCES,
    appendVariation,
    applyManualSnapshot,
    changeSize,
    getVariationMeta,
    isAutoEditSnapshot,
    makeVariationMeta,
    passageMenuLabels,
    recordManualEditSnapshot,
    refineInstruction,
    refineWindow,
    registerPassageCallbacks,
    removeVariation,
    selectVariation,
    setPassageActions,
    stepVariation,
    variationLabel,
    variationState,
} from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/variations.js';
import {
    READING_WORDS_PER_MINUTE,
    adjacentPassage,
    editorStats,
    formatEditorStats,
    variationBadgeText,
} from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/passage-editor.js';
import { renderWordDiff } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/diff.js';
import { DEFAULT_SETTINGS, buildTransformPrompt, normalizeSettings } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/core.js';

const extensionRoot = new URL('../public/scripts/extensions/third-party/Neconyan-Story-Mode/', import.meta.url);
const source = relative => readFileSync(fileURLToPath(new URL(relative, extensionRoot)), 'utf8');

const OLD = 'The rain fell on the harbour all night, and nobody came to the door.';
const NEW = 'By dawn the harbour lay quiet.';
const at = 1_700_000_000_000;

function passage(mes = OLD) {
    return { name: 'Narrator', mes, is_user: false, extra: { story_mode: { cuts: [] } } };
}

function edits(message, count) {
    let text = message.mes;
    for (let index = 0; index < count; index++) {
        const next = `Draft ${index}: ${'a fresh line of prose that differs '.repeat(2)}${index}`;
        message.mes = next;
        applyManualSnapshot(message, text, next, { at: at + index });
        text = next;
    }
}

describe('Story Studio variations on native versions', () => {
    it('measures only the changed stretch', () => {
        expect(changeSize('same', 'same')).toBe(0);
        expect(changeSize('The cat sat.', 'The cat stood.')).toBe(4);
        expect(changeSize('', 'abc')).toBe(3);
    });

    it('records where a version came from, without prose', () => {
        expect(VARIATION_SOURCES).toEqual(['generate', 'refine', 'manual']);
        expect(makeVariationMeta('refine', { note: '  Tighten pacing ', at })).toEqual({ source: 'refine', at, note: 'Tighten pacing' });
        expect(makeVariationMeta('bogus', { at })).toEqual({ source: 'manual', at });
    });

    it('appends a variation as a host swipe and switches to it', () => {
        const message = passage();
        const index = appendVariation(message, NEW, { source: 'refine', note: 'Tighten pacing', at });
        expect(index).toBe(1);
        expect(message.swipes).toEqual([OLD, NEW]);
        expect(message.swipe_id).toBe(0);
        expect(message.mes).toBe(OLD);
        expect(message.swipe_info).toHaveLength(2);
        expect(message.swipe_info[1].extra.story_mode).toEqual({ variationMeta: { source: 'refine', at, note: 'Tighten pacing' } });
        expect(getVariationMeta(message, 1)).toEqual({ source: 'refine', at, note: 'Tighten pacing' });
        expect(variationState(message)).toMatchObject({ index: 0, count: 2 });
        expect(variationLabel(message)).toBe('1 / 2');

        expect(selectVariation(message, 1)).toBe(true);
        expect(message.mes).toBe(NEW);
        expect(message.swipe_id).toBe(1);
        expect(variationLabel(message)).toBe('2 / 2');
        expect(JSON.stringify(message.extra.story_mode)).not.toContain(NEW);
        expect(selectVariation(message, 1)).toBe(false);
        expect(selectVariation(message, 5)).toBe(false);
    });

    it('keeps an edited current version when switching away', () => {
        const message = passage();
        appendVariation(message, NEW, { source: 'manual', at });
        message.mes = `${OLD} Edited.`;
        selectVariation(message, 1);
        expect(message.swipes[0]).toBe(`${OLD} Edited.`);
        selectVariation(message, 0);
        expect(message.mes).toBe(`${OLD} Edited.`);
    });

    it('removes other versions but never the one shown', () => {
        const message = passage();
        appendVariation(message, NEW, { at });
        appendVariation(message, 'Third take on the harbour.', { at });
        selectVariation(message, 2);
        expect(removeVariation(message, 2)).toBe(false);
        expect(removeVariation(message, 0)).toBe(true);
        expect(message.swipe_id).toBe(1);
        expect(message.mes).toBe('Third take on the harbour.');
        expect(message.swipes).toEqual([NEW, 'Third take on the harbour.']);
    });
});

describe('Story Studio hand-edit snapshots', () => {
    it('keeps the old text as a hidden version after a large edit', () => {
        const message = passage(NEW);
        const index = applyManualSnapshot(message, OLD, NEW, { at });
        expect(index).toBe(1);
        expect(message.swipes).toEqual([NEW, OLD]);
        expect(message.swipe_id).toBe(0);
        expect(message.mes).toBe(NEW);
        expect(isAutoEditSnapshot(message, 1)).toBe(true);
        expect(getVariationMeta(message, 1)).toEqual({ source: 'manual', at, note: AUTO_EDIT_NOTE });
        expect(JSON.stringify(message.extra)).not.toContain(OLD);
    });

    it('skips small edits, blank text and text already kept', () => {
        expect(MIN_SNAPSHOT_CHANGE).toBe(24);
        const small = passage(`${OLD}!`);
        expect(applyManualSnapshot(small, OLD, `${OLD}!`, { at })).toBe(-1);
        expect(small.swipes).toBeUndefined();
        expect(applyManualSnapshot(passage(NEW), '   ', NEW, { at })).toBe(-1);
        const kept = passage(NEW);
        applyManualSnapshot(kept, OLD, NEW, { at });
        expect(applyManualSnapshot(kept, OLD, NEW, { at })).toBe(-1);
        expect(kept.swipes).toHaveLength(2);
    });

    it('caps automatic snapshots and never prunes generated or refined versions', () => {
        expect(MAX_AUTO_EDIT_SNAPSHOTS).toBe(10);
        const message = passage();
        appendVariation(message, 'A generated alternative for the harbour scene.', { source: 'generate', at });
        appendVariation(message, 'A refined alternative for the harbour scene.', { source: 'refine', at });
        edits(message, 14);
        const sources = message.swipe_info.map((_, index) => getVariationMeta(message, index)?.source ?? 'original');
        const autos = message.swipe_info.filter((_, index) => isAutoEditSnapshot(message, index));
        expect(autos).toHaveLength(MAX_AUTO_EDIT_SNAPSHOTS);
        expect(sources).toContain('generate');
        expect(sources).toContain('refine');
        expect(message.swipes).toContain('A generated alternative for the harbour scene.');
        expect(message.swipes).toContain('A refined alternative for the harbour scene.');
        expect(message.swipes[message.swipe_id]).toBe(message.mes);
        expect(message.swipes.length).toBe(message.swipe_info.length);
        expect(JSON.stringify(message.extra.story_mode)).not.toContain('Draft');
    });

    describe('recordManualEditSnapshot', () => {
        let context;
        beforeEach(() => {
            context = {
                chat: [passage(NEW)],
                extensionSettings: {},
                saveChat: jest.fn(async () => true),
            };
            globalThis.SillyTavern = { getContext: () => context };
        });
        afterEach(() => {
            delete globalThis.SillyTavern;
        });

        it('saves a snapshot when Snapshot on save is on', async () => {
            expect(DEFAULT_SETTINGS.autoSnapshotEdits).toBe(true);
            expect(await recordManualEditSnapshot(0, OLD, NEW)).toBe(true);
            expect(context.chat[0].swipes).toEqual([NEW, OLD]);
            expect(context.saveChat).toHaveBeenCalledTimes(1);
        });

        it('refuses a version change if a different story opens during editor completion', async () => {
            const first = context;
            first.chatId = 'Draft';
            appendVariation(first.chat[0], OLD, { source: 'refine' });
            const next = { ...first, chat: structuredClone(first.chat), saveChat: jest.fn(async () => true) };
            const before = structuredClone(next.chat);
            const stepping = stepVariation(0, 1);
            context = next;
            expect(await stepping).toBe(false);
            expect(context.chat).toEqual(before);
            expect(context.saveChat).not.toHaveBeenCalled();
        });

        it('keeps the original versions when the host declines a snapshot save', async () => {
            const original = structuredClone(context.chat[0]);
            context.saveChat.mockResolvedValueOnce(false);
            expect(await recordManualEditSnapshot(0, OLD, NEW)).toBe(false);
            expect(context.chat[0]).toEqual(original);
        });

        it('does nothing when the setting is off, the text moved on, or the block is a note', async () => {
            context.extensionSettings = { 'Neconyan-Story-Mode': { autoSnapshotEdits: false } };
            expect(normalizeSettings(context.extensionSettings['Neconyan-Story-Mode']).autoSnapshotEdits).toBe(false);
            expect(await recordManualEditSnapshot(0, OLD, NEW)).toBe(false);
            context.extensionSettings = {};
            expect(await recordManualEditSnapshot(0, OLD, 'Something else entirely.')).toBe(false);
            context.chat[0].is_system = true;
            expect(await recordManualEditSnapshot(0, OLD, NEW)).toBe(false);
            expect(context.saveChat).not.toHaveBeenCalled();
        });
    });
});

describe('Story Studio Whole-Passage Refine', () => {
    it('offers the three quick refines and custom instructions', () => {
        expect(REFINE_CHIPS.map(chip => chip.label)).toEqual(['Tighten pacing', 'Deepen emotion', 'Fix continuity']);
        expect(refineInstruction('tighten')).toBe(REFINE_CHIPS[0].instruction);
        expect(refineInstruction('Deepen emotion')).toBe(REFINE_CHIPS[1].instruction);
        expect(refineInstruction('  Make it rain harder ')).toBe('Make it rain harder');
    });

    it('rewrites the passage with its neighbours as context', () => {
        const chat = [
            { mes: 'One.' },
            { mes: 'Two.' },
            { mes: 'A note.', is_system: true },
            { mes: 'Three.' },
            { mes: 'Four.' },
            { mes: 'Five.' },
            { mes: 'Six.' },
        ];
        const window = refineWindow(chat, 3);
        expect(window.value).toBe('One.\n\nTwo.\n\nThree.\n\nFour.\n\nFive.');
        expect(window.value.slice(window.start, window.end)).toBe('Three.');
        const first = refineWindow(chat, 0);
        expect(first.start).toBe(0);
        expect(first.value.slice(first.start, first.end)).toBe('One.');
    });

    it('withholds hidden, compacted and private neighbours in a group rewrite', () => {
        const chat = [{ mes: 'Visible before' }, { mes: 'Private whisper', extra: { group_scene: { present: ['other.png'] } } },
            { mes: 'Hidden memory', extra: { mewmoryKeepHidden: true } }, { mes: 'Selected words' },
            { mes: 'Compacted', extra: { story_mode: { compacted: true } } }, { mes: 'System', is_system: true }, { mes: 'Visible after' }];
        const context = { chat, groupId: 'group', characterId: 0, characters: [{ avatar: 'reader.png' }] };
        expect(refineWindow(chat, 3, 2, context).value).toBe('Visible before\n\nSelected words\n\nVisible after');
    });

    it('builds a refine prompt with room for a whole passage', () => {
        const long = { before: 'Before. ', selection: 'word '.repeat(2000), after: ' After.', instruction: 'Tighten the pacing.' };
        const prompt = buildTransformPrompt('refine', long);
        expect(prompt.prompt).toContain('Tighten the pacing.');
        expect(prompt.responseLength).toBe(2048);
        expect(buildTransformPrompt('rewrite', long).responseLength).toBe(1024);
    });

    it('renders a word diff for the preview', () => {
        const made = [];
        const fakeDoc = {
            createDocumentFragment: () => {
                const children = [];
                return { children, append: (...nodes) => children.push(...nodes) };
            },
            createTextNode: text => ({ kind: 'text', text }),
            createElement: tag => {
                const node = { kind: tag, textContent: '', className: '' };
                made.push(node);
                return node;
            },
        };
        const fragment = renderWordDiff('The cat sat down.', 'The dog sat down.', fakeDoc);
        const marks = fragment.children.filter(node => node.kind !== 'text');
        expect(marks.map(node => [node.kind, node.textContent.trim()])).toEqual([['del', 'cat'], ['ins', 'dog']]);
        expect(marks[1].className).toBe('sbstory-diff-joined');
        expect(made).toHaveLength(2);
    });

    it('keeps the inline Refine bar and passage bar contract', () => {
        const variations = source('src/variations.js');
        for (const caption of ['Refine passage', 'Accept as variation', 'Try Again', 'Cancel', 'Refine', 'Read Aloud', 'More passage actions', 'Previous version', 'Next version']) {
            expect(variations).toContain(`'${caption}'`);
        }
        expect(variations).toContain('sbstory-passage-bar');
        expect(variations).toContain('floatRoot(\'sbstory-passage-menu\', { role: \'menu\'');
        expect(variations).toContain('export function openPassageRefine(mesId, prefillInstruction = \'\')');
        expect(variations).not.toContain('crypto.randomUUID');
    });
});

describe('Story Studio passage menu', () => {
    afterEach(() => {
        registerPassageCallbacks({ onReadAloud: null, onIllustrate: null, onSetCutoff: null });
        setPassageActions({ onBranch: null, onArchive: null });
    });

    it('lists only the actions that are wired up', () => {
        expect(passageMenuLabels()).toEqual([]);
        setPassageActions({ onBranch: () => {}, onArchive: () => {} });
        expect(passageMenuLabels()).toEqual(['Branch timeline from here', 'Archive passage']);
        registerPassageCallbacks({ onIllustrate: () => {}, onSetCutoff: () => {} });
        expect(passageMenuLabels()).toEqual(['Branch timeline from here', 'Illustrate passage', 'Set Character Chat cutoff here', 'Archive passage']);
        expect(passageMenuLabels({ blank: true })).toEqual(['Branch timeline from here', 'Illustrate passage', 'Archive passage']);
    });
});

describe('Story Studio Focused Passage Editor', () => {
    it('counts words, characters and reading time', () => {
        expect(READING_WORDS_PER_MINUTE).toBe(230);
        expect(editorStats('')).toEqual({ words: 0, chars: 0, minutes: 0 });
        expect(editorStats('One two three.')).toEqual({ words: 3, chars: 14, minutes: 1 });
        expect(editorStats('word '.repeat(700)).minutes).toBe(3);
        expect(formatEditorStats({ words: 1, chars: 1, minutes: 1 })).toBe('1 word \u00b7 1 char \u00b7 ~1 min read');
        expect(formatEditorStats({ words: 120, chars: 640, minutes: 1 })).toBe('120 words \u00b7 640 chars \u00b7 ~1 min read');
    });

    it('jumps between story passages and skips notes', () => {
        const chat = [{ mes: 'a' }, { mes: 'note', is_system: true }, { mes: 'b', is_system: true, extra: { mewmoryKeepHidden: true } }, { mes: 'c' }];
        expect(adjacentPassage(chat, 0, 1)).toBe(2);
        expect(adjacentPassage(chat, 2, -1)).toBe(0);
        expect(adjacentPassage(chat, 0, -1)).toBe(-1);
        expect(adjacentPassage(chat, 3, 1)).toBe(-1);
    });

    it('shows a version badge only when a passage has versions', () => {
        const message = passage();
        expect(variationBadgeText(message)).toBe('');
        appendVariation(message, NEW, { at });
        expect(variationBadgeText(message)).toBe('Version 1 of 2');
    });

    it('wraps the host editor instead of replacing it', () => {
        const editor = source('src/passage-editor.js');
        expect(editor).toContain('textarea.before(');
        expect(editor).toContain('textarea.after(');
        expect(editor).toContain('event.altKey');
        expect(editor).toContain('ArrowUp');
        expect(editor).toContain('finishOpenEdit');
        expect(editor).toContain('\'Snapshot on save\'');
        expect(editor).not.toMatch(/replaceWith\(|curEditTextarea'\)\.remove/);
        const ui = source('src/ui.js');
        expect(ui).toContain('attachPassageEditor(textarea, mesid)');
        expect(ui).toContain('recordManualEditSnapshot(');
        expect(ui).toContain('export const PREWRITE_TRAY_ID = \'sbstory-prewrite-tray\'');
        expect(ui).toContain('prewriteTray.nextElementSibling !== below');
    });
});
