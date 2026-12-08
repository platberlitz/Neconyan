/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ translate: text => text }));
await jest.unstable_mockModule('../public/scripts/utils.js', () => ({
    escapeHtml: value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;'),
}));
await jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/companion/plot-compass-context.js', () => ({
    getPlotCompassIdentity: () => ({ avatar: 'mira.png', chatId: 'one' }),
}));
const {
    buildTropeGuardChips,
    buildTropeGuardControls,
    getTropeGuardControlFields,
    handleTropeGuardControlClick,
    markTropeGuardControlsSaved,
    readTropeGuardControls,
    resetTropeGuardControlsForTests,
    syncTropeGuardComposer,
} = await import('../public/scripts/extensions/in-chat-agents/companion/trope-guard-controls.js');
const { TROPE_GUARD_PRESETS } = await import('../public/scripts/extensions/in-chat-agents/companion/companion-shared.js');

const viewState = readFileSync(new URL('../public/scripts/extensions/in-chat-agents/companion/view-state.js', import.meta.url), 'utf8');

const camel = name => name.replace(/^data-/, '').replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());

/** A tiny element stand-in: enough attribute selectors for the controls' own queries. */
function fakeElement(attributes = {}, extra = {}) {
    const element = {
        dataset: {},
        attributes: {},
        children: [],
        disabled: false,
        value: '',
        innerHTML: '',
        setAttribute(name, value) {
            this.attributes[name] = String(value);
            if (name.startsWith('data-')) this.dataset[camel(name)] = String(value);
        },
        getAttribute(name) {
            return this.attributes[name] ?? null;
        },
        dispatchEvent: jest.fn(),
        focus: jest.fn(),
        closest() {
            return this.composer ?? null;
        },
        querySelector(selector) {
            return this.querySelectorAll(selector)[0] ?? null;
        },
        querySelectorAll(selector) {
            const groups = selector.split(',').map(part => part.trim());
            return this.children.filter(child => groups.some(group => matches(child, group)));
        },
        ...extra,
    };
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    return element;
}

function matches(element, selector) {
    if (selector.includes(' ')) return false;
    if (selector === 'i') return element.tag === 'i';
    const parts = [...selector.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
    return parts.length > 0 && parts.every(([, name, value]) => value === undefined ? name in element.attributes : element.attributes[name] === value);
}

function fakeComposer({ target = 'global', values = {}, available = ['global', 'character', 'chat'] } = {}) {
    const composer = fakeElement({ 'data-trope-agent': 'tg', 'data-trope-target': target });
    const add = child => {
        child.composer = composer;
        composer.children.push(child);
        return child;
    };
    for (const scope of ['global', 'character', 'chat']) {
        const field = add(fakeElement({ 'data-role': 'trope-guard-tropes', 'data-plot-scope': scope, 'data-plot-available': String(available.includes(scope)) }));
        field.value = values[scope] ?? '';
        field.disabled = !available.includes(scope);
        add(fakeElement({ 'data-trope-chips': scope }));
        if (available.includes(scope)) add(fakeElement({ 'data-trope-action': 'target', 'data-trope-scope': scope }));
    }
    for (const preset of TROPE_GUARD_PRESETS.slice(0, 3)) {
        const icon = { tag: 'i', className: 'fa-solid fa-plus' };
        const button = add(fakeElement({ 'data-trope-action': 'preset', 'data-trope-tag': preset }));
        button.querySelector = selector => selector === 'i' ? icon : null;
        button.icon = icon;
    }
    return composer;
}

const field = (composer, scope) => composer.querySelector(`[data-role="trope-guard-tropes"][data-plot-scope="${scope}"]`);
const preset = (composer, index) => composer.querySelectorAll('[data-trope-action="preset"]')[index];

beforeEach(() => {
    resetTropeGuardControlsForTests();
    globalThis.toastr = { warning: jest.fn() };
});

describe('Trope Guard controls markup', () => {
    test('shows three layers with switches, tags, starters, the rewrite switch and Save and run', () => {
        const html = buildTropeGuardControls({ id: 'tg', settings: { tropeGuardTropes: 'Amnesia\nWall <pins>', tropeGuardAutoRewrite: false } }, { panel: true });
        expect(html.match(/data-role="trope-guard-tropes"/g)).toHaveLength(3);
        expect(html.match(/data-role="trope-guard-enabled"/g)).toHaveLength(3);
        expect(html.match(/class="ica--trope-chip"/g)).toHaveLength(2);
        expect(html).toContain('Wall &lt;pins&gt;');
        expect(html).not.toContain('Wall <pins>');
        expect(html.match(/data-trope-action="preset"/g)).toHaveLength(TROPE_GUARD_PRESETS.length);
        expect(html.match(/data-trope-action="target"/g)).toHaveLength(3);
        expect(html).toContain('data-trope-target="global"');
        expect(html).toMatch(/data-role="trope-guard-auto-rewrite" data-plot-saved-value="false">/);
        expect(html).toContain('data-action="panel-trope-guard-save"');
        expect(html).toContain('ica--tpanel-plot-objective');
        expect(html).toContain('This character card');
        expect(html).not.toContain('<select');
    });

    test('marks starters already in the target list as pressed, and the card uses its own save action', () => {
        const html = buildTropeGuardControls({ id: 'tg', settings: { tropeGuardTropes: TROPE_GUARD_PRESETS[1] } });
        expect(html).toContain(`data-trope-tag="${TROPE_GUARD_PRESETS[1]}" aria-pressed="true"`);
        expect(html).toContain(`data-trope-tag="${TROPE_GUARD_PRESETS[0]}" aria-pressed="false"`);
        expect(html).toContain('data-action="trope-guard-save"');
        expect(html).toContain('ica--companion-control-action');
    });

    test('the editor locks local layers without a chat and has no run button', () => {
        const html = buildTropeGuardControls({ id: 'tg', settings: {} }, { editor: true, identity: {} });
        expect(html).not.toContain('data-action=');
        expect(html).toContain('Save the agent to apply changes.');
        expect(html.match(/data-plot-available="false"/g)).toHaveLength(2);
        expect(html.match(/data-trope-action="target"/g)).toHaveLength(1);
        expect(html).toContain('Open a chat to set these tropes');
    });

    test('labels the middle layer for group chats', () => {
        const html = buildTropeGuardControls({ id: 'tg', settings: {} }, { identity: { groupId: 'g1', chatId: 'c' } });
        expect(html).toContain('This group');
        expect(html).toContain('Include This group tropes');
        expect(html).not.toContain('This character card');
    });

    test('chips escape tags and drop the remove button when locked', () => {
        expect(buildTropeGuardChips('A "quote"\nB', 'chat')).toContain('data-trope-tag="A &quot;quote&quot;"');
        expect(buildTropeGuardChips('A', 'chat', true)).not.toContain('<button');
        expect(buildTropeGuardChips('', 'chat')).toBe('');
    });
});

describe('Trope Guard controls behaviour', () => {
    test('reads every available layer and the rewrite switch', () => {
        const composer = fakeComposer({ values: { global: 'Amnesia', chat: 'Pet names' }, available: ['global', 'chat'] });
        composer.children.push(fakeElement({ 'data-role': 'trope-guard-enabled', 'data-plot-scope': 'global' }, { checked: true }));
        composer.children.push(fakeElement({ 'data-role': 'trope-guard-enabled', 'data-plot-scope': 'chat' }, { checked: false }));
        composer.children.push(fakeElement({ 'data-role': 'trope-guard-auto-rewrite' }, { checked: false }));
        expect(readTropeGuardControls(composer)).toEqual({
            lists: [{ scope: 'global', tropes: 'Amnesia', enabled: true }, { scope: 'chat', tropes: 'Pet names', enabled: false }],
            autoRewrite: false,
        });
        expect(getTropeGuardControlFields(composer).map(control => control.dataset.role)).toEqual([
            'trope-guard-tropes', 'trope-guard-tropes', 'trope-guard-enabled', 'trope-guard-enabled', 'trope-guard-auto-rewrite',
        ]);
        expect(readTropeGuardControls(fakeElement()).autoRewrite).toBeUndefined();
    });

    test('a starter toggles into the selected layer and back out, updating its pressed state', () => {
        const composer = fakeComposer({ values: { global: 'Amnesia' } });
        syncTropeGuardComposer(composer);
        expect(handleTropeGuardControlClick(composer.querySelector('[data-trope-action="target"][data-trope-scope="chat"]'))).toBe(true);
        expect(composer.dataset.tropeTarget).toBe('chat');
        expect(handleTropeGuardControlClick(preset(composer, 0))).toBe(true);
        expect(field(composer, 'chat').value).toBe(TROPE_GUARD_PRESETS[0]);
        expect(field(composer, 'global').value).toBe('Amnesia');
        expect(field(composer, 'chat').dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'input' }));
        expect(preset(composer, 0).getAttribute('aria-pressed')).toBe('true');
        expect(preset(composer, 0).icon.className).toBe('fa-solid fa-check');
        expect(composer.querySelector('[data-trope-chips="chat"]').innerHTML).toContain(TROPE_GUARD_PRESETS[0]);

        handleTropeGuardControlClick(preset(composer, 0));
        expect(field(composer, 'chat').value).toBe('');
        expect(preset(composer, 0).getAttribute('aria-pressed')).toBe('false');
    });

    test('the chosen layer survives a redraw of the same agent', () => {
        const composer = fakeComposer();
        handleTropeGuardControlClick(composer.querySelector('[data-trope-action="target"][data-trope-scope="character"]'));
        expect(buildTropeGuardControls({ id: 'tg', settings: {} })).toContain('data-trope-target="character"');
        expect(buildTropeGuardControls({ id: 'other', settings: {} })).toContain('data-trope-target="global"');
    });

    test('a tag remove button deletes only that tag', () => {
        const composer = fakeComposer({ values: { global: 'Amnesia\nWall pins\nPet names' } });
        const remove = fakeElement({ 'data-trope-action': 'remove', 'data-trope-scope': 'global', 'data-trope-tag': 'Wall pins' });
        remove.composer = composer;
        expect(handleTropeGuardControlClick(remove)).toBe(true);
        expect(field(composer, 'global').value).toBe('Amnesia\nPet names');
        expect(field(composer, 'global').focus).toHaveBeenCalled();
    });

    test('a full list warns instead of dropping text, and locked layers ignore starters', () => {
        const crowded = Array.from({ length: 40 }, (_, index) => `${'x'.repeat(46)} ${index}`).join('\n');
        const composer = fakeComposer({ values: { global: crowded } });
        handleTropeGuardControlClick(preset(composer, 0));
        expect(globalThis.toastr.warning).toHaveBeenCalledWith('That list is full. Remove a trope to add another.');
        expect(field(composer, 'global').value).toBe(crowded);

        const locked = fakeComposer({ target: 'chat', available: ['global'] });
        syncTropeGuardComposer(locked);
        expect(locked.dataset.tropeTarget).toBe('global');
        const lockedRemove = fakeElement({ 'data-trope-action': 'remove', 'data-trope-scope': 'chat', 'data-trope-tag': 'x' });
        lockedRemove.composer = locked;
        expect(handleTropeGuardControlClick(lockedRemove)).toBe(false);
        expect(handleTropeGuardControlClick(null)).toBe(false);
    });

    test('a save becomes the baseline so a later redraw keeps unsaved edits', () => {
        const list = fakeElement({ 'data-role': 'trope-guard-tropes', 'data-plot-scope': 'global', 'data-plot-saved-value': '' });
        list.value = 'Amnesia';
        const auto = fakeElement({ 'data-role': 'trope-guard-auto-rewrite', 'data-plot-saved-value': 'true' }, { checked: false });
        markTropeGuardControlsSaved([list, auto, { dataset: { role: 'trope-guard-save' } }]);
        expect(list.dataset.plotSavedValue).toBe('Amnesia');
        expect(auto.dataset.plotSavedValue).toBe('false');
        expect(() => markTropeGuardControlsSaved(undefined)).not.toThrow();
    });

    test('the view state keeps trope fields and switches across a redraw', () => {
        const reconcile = vm.runInNewContext(`${viewState.match(/^function reconcilePlotObjective\([\s\S]*?^}/m)[0]}\nreconcilePlotObjective`);
        const edited = { dataset: { role: 'trope-guard-tropes', plotSavedValue: 'Amnesia' }, value: 'Amnesia\nUnsaved' };
        reconcile(edited, { value: 'Amnesia' });
        expect(edited.value).toBe('Amnesia\nUnsaved');
        const untouched = { dataset: { role: 'trope-guard-auto-rewrite', plotSavedValue: 'true' }, checked: true };
        reconcile(untouched, { checked: false });
        expect(untouched.checked).toBe(false);
    });
});
