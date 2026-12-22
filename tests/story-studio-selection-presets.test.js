'use strict';

import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
    MORE_GROUPS,
    SELECTION_PRESETS,
    TOOLBAR_PRESETS,
    acceptMethod,
    acceptedText,
    appendVersion,
    makeVersion,
    rewriteControlState,
    selectionSnapshot,
    stepVersion,
    transformParams,
    versionDiff,
    versionLabel,
    workshopPayload,
} from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/selection.js';
import { changeBinding, presetCommand, profileCommand, profileOptions, rolePickerOptions, routingRows, slashQuote, switchLabel } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/presets.js';
import { FOLLOW_ACTIVE_LABEL, ROLE_BEATS, ROLE_CONTINUATION, ROLE_DEFINITIONS, ROLE_SELECTION, ROLE_WORKSHOP, normalizeRoleBindings, resolveRoleRoute } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/routing.js';
import { buildTransformPrompt, DEFAULT_SETTINGS, POV_OPTIONS, TRANSFORMS } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/core.js';
import { diffStats, diffWords, joinDiff, tokenize } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/diff.js';
import { mapRenderedRange } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/textmap.js';

const extensionRoot = new URL('../public/scripts/extensions/third-party/Neconyan-Story-Mode/', import.meta.url);
const source = relative => readFileSync(fileURLToPath(new URL(relative, extensionRoot)), 'utf8');

describe('selection toolbar presets', () => {
    it('maps a selection made on the page back to the stored text', () => {
        const raw = 'The lamp was still turning when the boat came in.';
        expect(mapRenderedRange({ raw, live: raw }, 4, 23)).toEqual({ start: 4, end: 23 });
        // Formatting marks the page does not show stay outside the replaced range.
        expect(mapRenderedRange({ raw: 'It was *very* still.', live: 'It was very still.' }, 7, 11)).toEqual({ start: 8, end: 12 });
        expect(mapRenderedRange({ raw: 'It was *very* still.', live: 'It was very still.' }, 11, 12)).toEqual({ start: 13, end: 14 });
        // A selection that runs past hidden emphasis takes both of its marks along.
        expect(mapRenderedRange({ raw: 'It was *very* still.', live: 'It was very still.' }, 7, 17)).toEqual({ start: 7, end: 19 });
        // A selection that only covers added decoration has no stored text to replace.
        expect(mapRenderedRange({ raw: 'x', live: 'decorations' }, 0, 5)).toBeNull();
    });

    it('keeps the primary row short and moves the rest into grouped More presets, each mapped to a prompt', () => {
        expect(TOOLBAR_PRESETS.map(preset => preset.label)).toEqual(['Rewrite', 'Expand', 'Shorten', 'Show Don\'t Tell', 'Tone Shift', 'More', 'Custom']);
        expect(MORE_GROUPS.map(group => group.label)).toEqual(['Craft & Perspective', 'Line Edit & Cleanup']);
        expect(MORE_GROUPS[0].presets.map(preset => preset.label)).toEqual(['Dialogue Polish', 'Sensory Detail', 'POV Shift', 'Add inner thoughts', 'Show more emotion', 'Convert to dialogue']);
        expect(MORE_GROUPS[1].presets.map(preset => preset.label)).toEqual(['Fix grammar', 'Passive to active', 'Use different words', 'Fix transitions', 'Remove LLM-isms', 'Rephrase']);
        for (const preset of [...TOOLBAR_PRESETS, ...MORE_GROUPS.flatMap(group => group.presets)]) {
            expect(preset.title).toBeTruthy();
        }
        // 'More' only opens the popover; every other preset runs a transform the core knows.
        expect(SELECTION_PRESETS.some(preset => preset.kind === 'more')).toBe(false);
        expect(SELECTION_PRESETS.filter(preset => preset.kind !== 'custom').every(preset => Boolean(TRANSFORMS[preset.kind]))).toBe(true);
        expect(new Set(SELECTION_PRESETS.map(preset => preset.kind)).size).toBe(SELECTION_PRESETS.length);
        const byLabel = label => SELECTION_PRESETS.find(preset => preset.label === label).kind;
        expect(byLabel('Shorten')).toBe('compress');
        expect(byLabel('Show Don\'t Tell')).toBe('show');
        expect(byLabel('Dialogue Polish')).toBe('dialogue');
        expect(byLabel('Tone Shift')).toBe('tone');
        expect(byLabel('Rephrase')).toBe('rephrase');
        expect(byLabel('POV Shift')).toBe('pov');
    });

    it('sends the point of view through the tone and a named character through the instruction', () => {
        expect(POV_OPTIONS).toEqual(['First person', 'Close third', 'Omniscient', 'Character perspective']);
        expect(transformParams('pov', { tone: 'First person', instruction: 'ignored' })).toEqual({ kind: 'pov', instruction: '', tone: 'First person' });
        expect(transformParams('pov', { tone: 'Character perspective', instruction: 'Mara' })).toEqual({ kind: 'pov', instruction: 'Mara', tone: 'Character perspective' });
        expect(transformParams('custom', { instruction: 'Make it rain' })).toEqual({ kind: 'custom', instruction: 'Make it rain', tone: '' });
        expect(transformParams('grammar', { tone: 'Wry', instruction: 'x' })).toEqual({ kind: 'grammar', instruction: '', tone: '' });
        expect(buildTransformPrompt('pov', { before: '', selection: 'I ran.', after: '', tone: 'Close third' }).prompt).toContain('Target point of view: close third.');
        expect(buildTransformPrompt('pov', { before: '', selection: 'I ran.', after: '', tone: 'Character perspective', instruction: 'Mara' }).prompt).toContain('close to Mara');
    });

    it('hands the selection to the Workshop with its passage and range', () => {
        expect(workshopPayload({ surface: 'chat', index: 4, start: 3, end: 9, text: 'candle' })).toEqual({ text: 'candle', mesId: 4, range: { start: 3, end: 9 } });
        expect(workshopPayload({ surface: 'chat', index: 4, start: 3, end: 3, text: '' })).toBeNull();
        expect(workshopPayload(null)).toBeNull();
        const code = source('src/selection.js');
        expect(code).toContain('export function registerSelectionCallbacks(');
        expect(code).toContain('\'Send to Workshop\'');
        expect(code).toContain('floatRoot(\'sbstory-more\', { role: \'dialog\'');
        expect(code).toContain('\'Copy\'');
        expect(code).toContain('renderDiffSegments(');
        // Assistant Help anchors keep their captions even after the move into More.
        for (const caption of ['Rewrite', 'Expand', 'Shorten', 'Rephrase', 'Dialogue Polish', 'Tone Shift', 'What should change?']) {
            expect(code).toContain(`'${caption}'`);
        }
    });

    it('names the tone in the prompt and keeps every transform kind the core knows', () => {
        const { prompt } = buildTransformPrompt('tone', { before: '', selection: 'She left.', after: '', tone: 'Wry' });
        expect(prompt).toContain('Target tone: Wry.');
        expect(DEFAULT_SETTINGS.transforms ?? true).toBeTruthy();
        for (const kind of ['rephrase', 'show', 'dialogue', 'tone']) {
            expect(TRANSFORMS[kind]).toBeTruthy();
        }
    });
});

describe('alternative versions', () => {
    const selection = { surface: 'chat', index: 3, start: 10, end: 24, text: 'the candle guttered' };

    it('records versions with the instruction that produced them', () => {
        const version = makeVersion('The candle guttered out.', { kind: 'expand', tone: '' });
        expect(version).toMatchObject({ text: 'The candle guttered out.', kind: 'expand' });
        const versions = appendVersion([], version);
        expect(versions).toHaveLength(1);
        expect(appendVersion(versions, makeVersion('Second.', {}))).toHaveLength(2);
    });

    it('caps the alternatives so a long session never grows without bound', () => {
        let versions = [];
        for (let index = 0; index < 20; index++) {
            versions = appendVersion(versions, makeVersion(`Draft ${index}.`, {}));
        }
        expect(versions).toHaveLength(8);
        expect(versions.at(-1).text).toBe('Draft 19.');
    });

    it('cycles versions with wrap-around', () => {
        expect(stepVersion(0, 1, 3)).toBe(1);
        expect(stepVersion(2, 1, 3)).toBe(0);
        expect(stepVersion(0, -1, 3)).toBe(2);
        expect(stepVersion(0, 1, 0)).toBe(0);
    });

    it('diffs the selection against a version and counts the words that changed', () => {
        const version = makeVersion('the candle flared brightly', {});
        const segments = versionDiff(selection.text, version);
        expect(segments[0].type).toBe('same');
        expect(segments[0].text).toBe('the candle ');
        expect(segments).toEqual([
            { type: 'same', text: 'the candle ' },
            { type: 'del', text: 'guttered' },
            { type: 'ins', text: 'flared brightly' },
        ]);
        expect(segments.filter(segment => segment.type !== 'ins').map(segment => segment.text).join('')).toBe('the candle guttered');
        expect(segments.filter(segment => segment.type !== 'del').map(segment => segment.text).join('')).toBe(version.text);
        expect(diffStats(segments)).toMatchObject({ changed: true });
        expect(diffStats(segments).removed).toBeGreaterThan(0);
    });

    it('compares whole words, groups a changed stretch and keeps unspaced scripts exact', () => {
        expect(tokenize('Don\'t stop, it\'s well-known!')).toEqual(['Don\'t', ' ', 'stop', ',', ' ', 'it\'s', ' ', 'well-known', '!']);
        const before = 'The lamp was still turning when the boat came in.';
        const after = 'The lamp turned its slow circle as the boat slid in.';
        const segments = diffWords(before, after);
        expect(segments).toEqual([
            { type: 'same', text: 'The lamp ' },
            { type: 'del', text: 'was still turning when ' },
            { type: 'ins', text: 'turned its slow circle as ' },
            { type: 'same', text: 'the boat ' },
            { type: 'del', text: 'came' },
            { type: 'ins', text: 'slid' },
            { type: 'same', text: ' in.' },
        ]);
        expect(joinDiff(segments, 'before')).toBe(before);
        expect(joinDiff(segments, 'after')).toBe(after);
        expect(diffWords('雨が降る。', '雪が降る。')).toEqual([
            { type: 'del', text: '雨' },
            { type: 'ins', text: '雪' },
            { type: 'same', text: 'が降る。' },
        ]);
        const thai = diffWords('สวัสดี ครับ', 'สวัสดี ค่ะ');
        expect(joinDiff(thai, 'before')).toBe('สวัสดี ครับ');
        expect(joinDiff(thai, 'after')).toBe('สวัสดี ค่ะ');
    });

    it('refuses a blank or unchanged result and names the accept path by surface', () => {
        expect(acceptedText(makeVersion('   ', {}), selection.text)).toBe('');
        expect(acceptedText(makeVersion('the candle guttered', {}), selection.text)).toBe('');
        expect(acceptedText(makeVersion('A change.', {}), selection.text)).toBe('A change.');
        expect(acceptMethod('editor')).toBe('editor');
        expect(acceptMethod('chat')).toBe('message');
    });

    it('labels versions for the reader and snapshots a selection without DOM nodes', () => {
        const versions = [makeVersion('One.', {}), makeVersion('Two.', {})];
        expect(versionLabel(versions[0], 0, 2)).toBe('Rewrite \u00b7 version 1 of 2');
        expect(versionLabel(makeVersion('', { kind: 'tone', tone: 'Wry' }), 0, 1)).toBe('Tone Shift (Wry)');
        expect(versionLabel(makeVersion('', { kind: 'expand' }), 0, 1)).toBe('Expand');
        expect(selectionSnapshot({ ...selection, node: {}, range: {} })).toEqual({ surface: 'chat', index: 3, start: 10, end: 24, text: 'the candle guttered' });
    });
});

describe('routing persistence', () => {
    const profiles = [{ id: 'a', name: 'Main', api: 'openai' }, { id: 'b', name: 'Side', api: 'openai' }, { id: 'c', name: 'Local', api: 'koboldcpp' }];

    it('keeps bindings in extension settings, normalised and keyed by role', () => {
        const settings = changeBinding({}, ROLE_SELECTION, { connectionProfileId: 'b', presetName: ' spiky ' });
        expect(settings.selection).toEqual({ connectionProfileId: 'b', presetName: 'spiky' });
        expect(normalizeRoleBindings({ nonsense: { connectionProfileId: 'x' }, beats: { connectionProfileId: '<script>' } })).toEqual({});
        expect(resolveRoleRoute({}, ROLE_CONTINUATION)).toEqual({});
        expect(resolveRoleRoute({ roleBindings: settings }, ROLE_SELECTION)).toEqual({ connectionProfileId: 'b', presetName: 'spiky', connectionRole: 'selection' });
    });

    it('offers only supported profiles and follows the active connection by default', () => {
        const options = profileOptions(profiles, new Set(['a', 'b']));
        expect(options.map(option => option.id)).toEqual(['a', 'b']);
        expect(options[0].name).toBe('Main');
        const rows = routingRows({}, { profiles, presetsFor: () => [] });
        expect(rows).toHaveLength(ROLE_DEFINITIONS.length);
        for (const row of rows) {
            expect(row.binding.label).toBe(FOLLOW_ACTIVE_LABEL);
            expect(row.binding.bound).toBe(false);
        }
        expect(rows.find(row => row.role === ROLE_WORKSHOP)).toBeTruthy();
    });

    it('represents a missing saved value alongside every repair option, including a clear with no presets', () => {
        const missing = saved => 'Unavailable: ' + saved;
        const choices = [['local', 'Local'], ['other', 'Other']];
        expect(rolePickerOptions('Follow active', choices, 'gone', missing)).toEqual([
            ['', 'Follow active'], ...choices, ['gone', 'Unavailable: gone'],
        ]);
        expect(rolePickerOptions('Profile default', [], 'Harbour', missing)).toEqual([
            ['', 'Profile default'], ['Harbour', 'Unavailable: Harbour'],
        ]);
        expect(rolePickerOptions('Follow active', choices, 'local', missing)).toEqual([['', 'Follow active'], ...choices]);
        expect(rolePickerOptions('Profile default', [], '', missing)).toEqual([['', 'Profile default']]);
    });

    it('changes one role through changeBinding without touching the others', () => {
        const first = changeBinding({}, ROLE_BEATS, { connectionProfileId: 'c', presetName: '' });
        const second = changeBinding(first, ROLE_SELECTION, { connectionProfileId: 'a', presetName: 'quick' });
        expect(second.beats).toEqual({ connectionProfileId: 'c' });
        expect(second.selection).toEqual({ connectionProfileId: 'a', presetName: 'quick' });
        expect(first.selection).toBeUndefined();
        expect(resolveRoleRoute({ roleBindings: second }, ROLE_WORKSHOP)).toEqual({});
    });

    it('describes the switch in plain words and quotes slash commands safely', () => {
        expect(slashQuote('My "Model"')).toBe('"My \\"Model\\""');
        expect(switchLabel({ profileName: 'Main', presetName: 'Spiky', boundRoles: 2 })).toContain('Main');
        expect(switchLabel({ profileName: 'Main', presetName: 'Spiky', boundRoles: 2 })).toContain('Spiky');
    });

    it('passes the profile and preset name as the unnamed argument the host commands read', () => {
        expect(profileCommand('My "Model"')).toBe('/profile await=false "My \\"Model\\""');
        expect(presetCommand('Spiky')).toBe('/preset "Spiky"');
    });

    it('defaults to entity highlighting on', () => {
        expect(DEFAULT_SETTINGS.entityHighlight).toBe(true);
        expect(DEFAULT_SETTINGS.roleBindings).toEqual({});
    });
});

describe('request routing contracts', () => {
    it('forwards connection fields on story.passage and carries them into the server request', () => {
        const workflows = readFileSync(new URL('../public/scripts/neconyan-conversation/roleplay-workflows.js', import.meta.url), 'utf8');
        expect(workflows).toContain('export function storyConnectionFields(');
        expect(workflows).toContain('name !== \'story.passage\'');
        expect(workflows).toContain('...connection,');
        const script = readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
        expect(script).toMatch(/connectionProfileId = null, presetName = null, connectionRole = null/);
        expect(script).toMatch(/presetName, connectionRole,\s+temperature: normalizeRequestTemperature\(temperature\) \}/u);
        const shared = readFileSync(new URL('../public/scripts/extensions/shared.js', import.meta.url), 'utf8');
        expect(shared).toContain('custom?.presetName');
        expect(shared).toContain('presetOverride');
    });

    it('routes a bound Selection role through the connection service and falls back otherwise', () => {
        const api = source('src/api.js');
        expect(api).toContain('export async function transformSelection(');
        expect(api).toContain('runRoutedTransform(');
        expect(source('src/routing.js')).toContain('The saved connection no longer exists.');
        expect(api).toContain('export function getRoleBinding(');
        expect(api).toContain('preserveReasoningBudget: true');
        // Accepting a preview never overwrites a passage that changed after the selection was read.
        expect(api).toContain('removed !== expected');
        expect(source('src/selection.js')).toContain('expected: target.text');
        // A failed save puts the passage back instead of leaving an unsaved edit on screen.
        expect(api).toContain('restoreMessage(message, rollback, attempted)');
        expect(api).toMatch(/catch \(error\) \{\s*\/\/[^\n]*\n\s*stack\.push\(change\);\s*throw error;/);
        expect(source('src/selection.js')).toMatch(/if \(accepting\) return;/);
    });

    it('keeps the toolbar out of the chat tree, animated without a slide and repositioned on viewport changes', () => {
        const selection = source('src/selection.js');
        expect(selection).toContain('floatRoot(\'sbstory-toolbar\', { role: \'toolbar\'');
        expect(selection).toContain('floatRoot(\'sbstory-diff\', { role: \'dialog\'');
        expect(selection).toContain('floatRoot(\'sbstory-notice\', { role: \'status\' });');
        expect(selection).toContain('visualViewport');
        expect(selection).toContain('AbortController');
        expect(selection).toContain('addEventListener(\'scroll\'');
        expect(selection).toContain('export function getActiveSelection(');
        expect(selection).toContain('#curEditTextarea');
        expect(selection).toContain('.mes_text');
        const dom = source('src/dom.js');
        expect(dom).toContain('{ distance: 0 }');
    });

    it('keeps the selection toolbar and preview below the studio header', () => {
        const dom = source('src/dom.js');
        const [, params, body] = dom.match(/export function placeFixed\(([^)]*\} = \{\})\) \{([\s\S]*?)\n\}/);
        const clamp = (low, value, high) => Math.min(high, Math.max(low, value));
        const viewportRect = () => ({ left: 0, top: 0, right: 1280, bottom: 900, width: 1280, height: 900 });
        const placeFixed = new Function('viewportRect', 'clamp', `return function placeFixed(${params}) {${body}\n};`)(viewportRect, clamp);
        const node = () => ({ style: {}, offsetWidth: 600, offsetHeight: 54 });
        const firstLine = { left: 500, right: 800, width: 300, top: 130, bottom: 150, height: 20 };
        // Without a ceiling the toolbar would sit over the header at y 68.
        expect(placeFixed(node(), firstLine, { prefer: 'above' }).top).toBe(68);
        // With the header bottom as the ceiling it flips below the selection instead.
        expect(placeFixed(node(), firstLine, { prefer: 'above', minTop: 99 }).top).toBe(158);
        const tall = { style: {}, offsetWidth: 600, offsetHeight: 840 };
        expect(placeFixed(tall, firstLine, { prefer: 'below', minTop: 99 }).top).toBeGreaterThanOrEqual(107);
        const selection = source('src/selection.js');
        expect(selection.match(/minTop: studioChromeBottom\(\)/g).length).toBeGreaterThanOrEqual(3);
        expect(selection).toContain('STUDIO_MOUNTS.header');
    });

    it('writes toggle buttons as aria-pressed true or false, never an empty attribute', () => {
        const dom = source('src/dom.js');
        // One helper builds every Story Mode button; the icon-only one routes through it.
        expect(dom.match(/'aria-pressed': pressedValue\(pressed\)/g)).toHaveLength(1);
        expect(dom).toMatch(/export function iconButton\([^)]*\) \{\n {4}return button\(label, \{ icon, iconOnly: true,[^\n]*pressed/);
        const body = dom.match(/export function pressedValue\(pressed\) \{([\s\S]*?)\n\}/)[1];
        const pressedValue = new Function('pressed', body);
        expect(pressedValue(true)).toBe('true');
        expect(pressedValue(false)).toBe('false');
        expect(pressedValue(null)).toBeNull();
        expect(pressedValue(undefined)).toBeNull();
    });

    it('treats a surface that is fading out as closed, so Escape still keeps an open edit', () => {
        const dom = source('src/dom.js');
        const body = dom.match(/export function isFloatOpen\(node\) \{([\s\S]*?)\n\}/)[1];
        const isFloatOpen = new Function('node', body);
        expect(isFloatOpen({ hidden: false, dataset: {} })).toBe(true);
        expect(isFloatOpen({ hidden: false, dataset: { uiClosing: 'true' } })).toBe(false);
        expect(isFloatOpen({ hidden: true, dataset: {} })).toBe(false);
        expect(isFloatOpen(null)).toBe(false);
        expect(source('src/ui.js')).toContain('.sbstory-float:not([hidden]):not([data-ui-closing="true"])');
    });

    it('mounts the connection switch into the preset slot and saves role bindings through the extension settings', () => {
        const presets = source('src/presets.js');
        expect(presets).toContain('registerHeaderSlot(\'presetSlot\'');
        expect(presets).toContain('roleBindings');
        expect(presets).toContain('profileCommand(');
        expect(presets).toContain('presetCommand(');
        expect(presets).not.toMatch(/\/(profile|preset) name=/);
        expect(presets).not.toContain('accountStorage');
        expect(presets).toContain('[\'\', NO_PROFILE_LABEL]');
        expect(presets).toContain('element(\'span\', \'sbstory-chip-label\', label)');
        expect(presets).not.toContain('trigger.textContent =');
        const studio = source('src/studio.js');
        expect(studio).toContain('export function registerHeaderSlot(');
        expect(studio).toContain('presetSlot: \'sbstory-preset-slot\'');
    });

    it('ships the toolbar styles with accent-aware buttons and no new forced rules', () => {
        const css = source('style.css');
        expect(css).toContain('.sbstory-float {');
        expect(css).toContain('z-index: var(--sb-z-popout, 4000);');
        expect(css).toContain('.sbstory-diff-accept');
        expect(css).toContain('background: var(--neco-ginger);');
        expect(css).toContain('color: var(--neco-on-accent);');
        expect(css).toContain('.sbstory-mirror {');
        expect(css).toContain('body.reduced-motion .sbstory-float .menu_button.sbstory-chip');
        expect(css).not.toMatch(/transition-duration:\s*0\.01ms/);
        expect(css).not.toMatch(/body:has\(/);
        expect(css).toContain('.sbstory-diff-availability {');
        expect(css).toContain('.sbstory-diff-availability:empty {');
    });
});

describe('rewrite control state and busy sync', () => {
    it('computes disabled state and status precedence across idle, busy, unavailable, running, saving, and failure states', () => {
        expect(rewriteControlState()).toEqual({ disabled: false, status: '' });
        expect(rewriteControlState({ waiting: true })).toEqual({
            disabled: true,
            status: 'Wait for the current reply to finish.',
        });
        expect(rewriteControlState({
            available: false,
            reason: 'The passage changed. Select it again.',
            waiting: true,
            statusText: 'The rewrite failed. Try again.',
        })).toEqual({
            disabled: true,
            status: 'The passage changed. Select it again.',
        });
        expect(rewriteControlState({ running: true, label: 'Rewrite' })).toEqual({
            disabled: true,
            status: 'Working on the rewrite...',
        });
        expect(rewriteControlState({ running: true })).toEqual({
            disabled: true,
            status: 'Working on the rewrite...',
        });
        expect(rewriteControlState({ running: true, saving: true, label: 'Rewrite' })).toEqual({
            disabled: true,
            status: 'Waiting for the story to save...',
        });
        expect(rewriteControlState({ running: false, saving: true })).toEqual({
            disabled: false,
            status: '',
        });
        expect(rewriteControlState({ statusText: 'The rewrite failed. Try again.' })).toEqual({
            disabled: false,
            status: 'The rewrite failed. Try again.',
        });
        expect(rewriteControlState({ waiting: true, statusText: 'The rewrite failed. Try again.' })).toEqual({
            disabled: true,
            status: 'Wait for the current reply to finish.',
        });
        expect(rewriteControlState({ waiting: false })).toEqual({
            disabled: false,
            status: '',
        });
    });

    it('wires busy transitions and guards toolbar/preview DOM status writes and retry selection', () => {
        const main = source('src/main.js');
        expect(main).toMatch(/busyChanged:\s*\(busy\)\s*=>\s*\{[\s\S]*?ui\.setBusy\(busy\);[\s\S]*?selection\.onBusyChanged\(\);[\s\S]*?\}/);

        const selection = source('src/selection.js');
        expect(selection).toContain('export function onBusyChanged()');
        expect(selection).toContain('if (status !== lastToolbarStatus)');
        expect(selection).toContain('if (status !== lastPreviewStatus)');
        expect(selection).toMatch(/if \(status !== lastToolbarStatus\) \{[\s\S]*?placeToolbar\(\);[\s\S]*?if \(isFloatOpen\(preview\)\) placePreview\(\);/);
        expect(selection).toMatch(/if \(status !== lastPreviewStatus\) \{[\s\S]*?if \(isFloatOpen\(preview\)\) placePreview\(\);/);
        expect(selection).toMatch(/if \(api\.isBusy\(\)\) \{\s*renderToolbar\(\);\s*if \(isFloatOpen\(preview\)\) syncPreviewControls\(\);\s*return;\s*\}/);
        expect(selection).toMatch(/addEventListener\?\.\('sbstory:role-routing-changed',[\s\S]*?if \(isFloatOpen\(preview\)\) syncPreviewControls\(\);/);
        expect(selection).toMatch(/export async function retry\(\) \{[\s\S]*?if \(isFloatOpen\(toolbar\)\) current = selection;[\s\S]*?await run\(last\.kind, \{ tone: last\.tone, instruction: last\.instruction, selection \}\);/);
    });
});
