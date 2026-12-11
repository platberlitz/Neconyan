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
    addTropeGuardTags,
    buildTropeGuardChips,
    buildTropeGuardControls,
    getTropeGuardControlFields,
    handleTropeGuardControlClick,
    installTropeGuardControls,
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

function fakeComposer({ target = 'global', values = {}, typed = {}, available = ['global', 'character', 'chat'], open = false } = {}) {
    const composer = fakeElement({ 'data-trope-agent': 'tg', 'data-trope-target': target });
    const add = child => {
        child.composer = composer;
        composer.children.push(child);
        return child;
    };
    add(fakeElement({ 'data-trope-quick': '' }, { open }));
    add(fakeElement({ 'data-trope-action': 'toggle' }));
    for (const scope of ['global', 'character', 'chat']) {
        const enabled = available.includes(scope);
        const field = add(fakeElement({ 'data-role': 'trope-guard-tropes', 'data-plot-scope': scope, 'data-plot-available': String(enabled) }));
        field.value = values[scope] ?? '';
        field.disabled = !enabled;
        add(fakeElement({ 'data-trope-chips': scope }));
        const input = add(fakeElement({ 'data-role': 'trope-guard-add', 'data-plot-scope': scope, 'data-plot-available': String(enabled) }));
        input.value = typed[scope] ?? '';
        input.disabled = !enabled;
        const button = add(fakeElement({ 'data-trope-action': 'add', 'data-trope-scope': scope, 'data-plot-available': String(enabled) }));
        button.disabled = !enabled;
        if (enabled) add(fakeElement({ 'data-trope-action': 'target', 'data-trope-scope': scope }));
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
const typed = (composer, scope) => composer.querySelector(`[data-role="trope-guard-add"][data-plot-scope="${scope}"]`);
const addButton = (composer, scope) => composer.querySelector(`[data-trope-action="add"][data-trope-scope="${scope}"]`);
const toggle = composer => composer.querySelector('[data-trope-action="toggle"]');
/** A list 69 characters short of its limit, made of tags that each fit the tag limit. */
const crowdedList = () => Array.from({ length: 12 }, (_, index) => `${String(index).padStart(2, '0')} ${'x'.repeat(157)}`).join('\n');
const preset = (composer, index) => composer.querySelectorAll('[data-trope-action="preset"]')[index];

beforeEach(() => {
    resetTropeGuardControlsForTests();
    globalThis.toastr = { warning: jest.fn() };
});

describe('Trope Guard controls markup', () => {
    test('shows three layers with switches, tags, an add field, starters, the rewrite switch and Save and run', () => {
        const html = buildTropeGuardControls({ id: 'tg', settings: { tropeGuardTropes: 'Amnesia\nWall <pins>', tropeGuardAutoRewrite: false } }, { panel: true });
        expect(html.match(/data-role="trope-guard-tropes"/g)).toHaveLength(3);
        expect(html.match(/type="hidden" data-role="trope-guard-tropes"/g)).toHaveLength(3);
        expect(html.match(/data-role="trope-guard-enabled"/g)).toHaveLength(3);
        expect(html.match(/data-role="trope-guard-add"/g)).toHaveLength(3);
        expect(html.match(/data-trope-action="add"/g)).toHaveLength(3);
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

    test('each list holds its tropes in a hidden field, shown only as tags beside a blank single-line add field', () => {
        const html = buildTropeGuardControls({ id: 'tg', settings: { tropeGuardTropes: 'Amnesia\nWall pins' } });
        expect(html).not.toContain('<textarea');
        expect(html).not.toContain('One trope per line');
        expect(html).toContain('value="Amnesia\nWall pins"');
        expect(html.match(/class="text_pole ica--trope-add-input"[^>]* placeholder="Add a trope"/g)).toHaveLength(3);
        expect(html.match(/class="text_pole ica--trope-add-input"[^>]* value=/g)).toBeNull();
        expect(html.match(/aria-label="Add trope"/g)).toHaveLength(3);
        expect(html.match(/<button type="button" class="ica--trope-add"/g)).toHaveLength(3);
        expect(html.match(/class="ica--trope-chip"/g)).toHaveLength(2);
    });

    test('Quick add is a collapsed disclosure that can start open and keeps its presets inside', () => {
        const html = buildTropeGuardControls({ id: 'tg', settings: {} });
        expect(html).toMatch(/<details class="ica--trope-quick" data-trope-quick>/);
        expect(html).toMatch(/<summary class="ica--trope-quick-toggle" data-trope-action="toggle" aria-expanded="false" aria-controls="ica--trope-quick-body-\d+">/);
        expect(html).toContain('Quick add to');
        expect(html).toMatch(/<summary class="ica--trope-quick-toggle"[^>]*><span class="ica--trope-quick-label">Quick add to<\/span><i class="fa-solid fa-chevron-down ica--trope-quick-chevron" aria-hidden="true"><\/i><\/summary>/);
        expect(html).not.toContain('ica--trope-quick-head');
        const section = html.slice(html.indexOf('<details'), html.indexOf('</details>'));
        expect(section.match(/data-trope-action="preset"/g)).toHaveLength(TROPE_GUARD_PRESETS.length);
        expect(section.match(/data-trope-action="target"/g)).toHaveLength(3);
    });

    test('the open or closed choice of Quick add is remembered per agent', () => {
        const composer = fakeComposer();
        expect(handleTropeGuardControlClick(toggle(composer))).toBe(true);
        expect(composer.querySelector('[data-trope-quick]').open).toBe(true);
        expect(toggle(composer).getAttribute('aria-expanded')).toBe('true');
        expect(buildTropeGuardControls({ id: 'tg', settings: {} })).toMatch(/<details class="ica--trope-quick" data-trope-quick open>/);
        expect(buildTropeGuardControls({ id: 'tg', settings: {} })).toMatch(/data-trope-action="toggle" aria-expanded="true"/);
        expect(buildTropeGuardControls({ id: 'other', settings: {} })).toMatch(/<details class="ica--trope-quick" data-trope-quick>/);

        expect(handleTropeGuardControlClick(toggle(composer))).toBe(true);
        expect(composer.querySelector('[data-trope-quick]').open).toBe(false);
        expect(toggle(composer).getAttribute('aria-expanded')).toBe('false');
        expect(buildTropeGuardControls({ id: 'tg', settings: {} })).toMatch(/<details class="ica--trope-quick" data-trope-quick>/);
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
        expect(html.match(/data-plot-available="false"/g)).toHaveLength(4);
        expect(html.match(/data-trope-action="target"/g)).toHaveLength(1);
        expect(html.match(/placeholder="Open a chat to set these tropes" aria-label="[^"]*" disabled/g)).toHaveLength(2);
        expect(html.match(/aria-label="Add trope" disabled/g)).toHaveLength(2);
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

    test('typed tropes split on lines and semicolons, skip ones already listed and never remove', () => {
        expect(addTropeGuardTags('Amnesia', 'Wall pins\n- Pet names; amnesia\n* Amnesia')).toEqual({
            value: 'Amnesia\nWall pins\nPet names', added: ['Wall pins', 'Pet names'], full: false,
        });
        expect(addTropeGuardTags('Amnesia', 'amnesia')).toEqual({ value: 'Amnesia', added: [], full: false });
        expect(addTropeGuardTags('', '  ; \n ')).toEqual({ value: '', added: [], full: false });
    });

    test('a tag that would overflow the list stops the add and reports a full list', () => {
        expect(addTropeGuardTags(crowdedList(), 'y'.repeat(79))).toEqual({ value: crowdedList(), added: [], full: true });
        const roomy = crowdedList().split('\n').slice(0, 11).join('\n');
        expect(addTropeGuardTags(roomy, `First\n${'y'.repeat(160)}\n${'z'.repeat(160)}`)).toEqual({
            value: `${roomy}\nFirst\n${'y'.repeat(160)}`, added: ['First', 'y'.repeat(160)], full: true,
        });
    });

    test('Add puts typed tropes in that layer, clears the field and keeps typing there', () => {
        const composer = fakeComposer({ values: { global: 'Amnesia' }, typed: { global: 'Wall pins; Pet names\namnesia' } });
        expect(handleTropeGuardControlClick(addButton(composer, 'global'))).toBe(true);
        expect(field(composer, 'global').value).toBe('Amnesia\nWall pins\nPet names');
        expect(field(composer, 'global').dispatchEvent).toHaveBeenCalledTimes(2);
        expect(field(composer, 'global').dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'input' }));
        expect(field(composer, 'global').dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'change' }));
        expect(typed(composer, 'global').value).toBe('');
        expect(typed(composer, 'global').focus).toHaveBeenCalled();
        expect(composer.querySelector('[data-trope-chips="global"]').innerHTML).toContain('Wall pins');
        expect(globalThis.toastr.warning).not.toHaveBeenCalled();

        // A trope already in the list is ignored rather than removed, and the field still clears.
        typed(composer, 'global').value = 'Amnesia';
        handleTropeGuardControlClick(addButton(composer, 'global'));
        expect(field(composer, 'global').value).toBe('Amnesia\nWall pins\nPet names');
        expect(typed(composer, 'global').value).toBe('');
        // A trope already listed adds nothing, so the list is not written a second time.
        expect(field(composer, 'global').dispatchEvent).toHaveBeenCalledTimes(2);
    });

    test('a full list warns and keeps what was typed, and a locked layer ignores Add', () => {
        const crowded = crowdedList();
        const composer = fakeComposer({ values: { global: crowded }, typed: { global: 'y'.repeat(79) } });
        expect(handleTropeGuardControlClick(addButton(composer, 'global'))).toBe(true);
        expect(globalThis.toastr.warning).toHaveBeenCalledWith('That list is full. Remove a trope to add another.');
        expect(field(composer, 'global').value).toBe(crowded);
        expect(typed(composer, 'global').value).toBe('y'.repeat(79));

        const roomy = crowdedList().split('\n').slice(0, 11).join('\n');
        const partial = fakeComposer({ values: { global: roomy }, typed: { global: `First; ${'y'.repeat(160)}; ${'z'.repeat(160)}` } });
        expect(handleTropeGuardControlClick(addButton(partial, 'global'))).toBe(true);
        expect(field(partial, 'global').value).toBe(`${roomy}\nFirst\n${'y'.repeat(160)}`);
        expect(partial.querySelector('[data-trope-chips="global"]').innerHTML).toContain('First');
        expect(typed(partial, 'global').value).toBe('z'.repeat(160));
        expect(typed(partial, 'global').focus).toHaveBeenCalled();
        expect(globalThis.toastr.warning).toHaveBeenCalledTimes(2);

        const locked = fakeComposer({ target: 'global', available: ['global'], typed: { chat: 'Amnesia' } });
        expect(handleTropeGuardControlClick(addButton(locked, 'chat'))).toBe(false);
        expect(handleTropeGuardControlClick(null)).toBe(false);
    });

    test('Enter in the add field adds the trope without letting the keypress through', () => {
        const listeners = {};
        installTropeGuardControls({ addEventListener: (type, listener) => { listeners[type] = listener; } });
        const composer = fakeComposer({ typed: { character: 'Mira calling {{user}} little one' } });
        const input = typed(composer, 'character');
        input.closest = selector => selector === '[data-trope-action]' ? null : composer;
        const event = { key: 'Enter', target: input, preventDefault: jest.fn(), stopPropagation: jest.fn() };
        listeners.keydown(event);
        expect(event.preventDefault).toHaveBeenCalledTimes(1);
        expect(event.stopPropagation).toHaveBeenCalledTimes(1);
        expect(field(composer, 'character').value).toBe('Mira calling {{user}} little one');
        expect(input.value).toBe('');

        // Shift+Enter, modified Enter, IME composition (including Android's 229), repeat, other keys and other fields are left alone.
        for (const patch of [{ shiftKey: true }, { ctrlKey: true }, { isComposing: true }, { originalEvent: { isComposing: true } }, { keyCode: 229 }, { repeat: true }, { key: 'Escape' }]) {
            const other = { key: 'Enter', target: input, preventDefault: jest.fn(), stopPropagation: jest.fn(), ...patch };
            listeners.keydown(other);
            expect(other.preventDefault).not.toHaveBeenCalled();
        }
        const elsewhere = { key: 'Enter', target: fakeElement({ 'data-role': 'trope-guard-enabled' }), preventDefault: jest.fn(), stopPropagation: jest.fn() };
        listeners.keydown(elsewhere);
        expect(elsewhere.preventDefault).not.toHaveBeenCalled();
    });

    test('pasting several lines into the add field adds them as separate tropes', () => {
        const listeners = {};
        installTropeGuardControls({ addEventListener: (type, listener) => { listeners[type] = listener; } });
        const composer = fakeComposer({ typed: { character: 'Mira calling {{user}} little one' } });
        const input = typed(composer, 'character');
        input.closest = selector => selector === '[data-trope-action]' ? null : composer;
        const event = { target: input, clipboardData: { getData: () => 'A long brooding silence\r\nLost your temper; Lost your temper' }, preventDefault: jest.fn() };
        listeners.paste(event);
        expect(event.preventDefault).toHaveBeenCalledTimes(1);
        expect(field(composer, 'character').value).toBe('Mira calling {{user}} little one\nA long brooding silence\nLost your temper');
        expect(input.value).toBe('');

        // Pasting over selected text replaces only the selection instead of keeping old text.
        input.value = 'Keep; Replace me; End';
        input.selectionStart = 6;
        input.selectionEnd = 16;
        const replaceEvent = { target: input, clipboardData: { getData: () => 'New one\nNew two' }, preventDefault: jest.fn() };
        listeners.paste(replaceEvent);
        expect(replaceEvent.preventDefault).toHaveBeenCalledTimes(1);
        expect(field(composer, 'character').value).toBe('Mira calling {{user}} little one\nA long brooding silence\nLost your temper\nKeep\nNew one\nNew two\nEnd');
        expect(input.value).toBe('');

        // Selecting everything replaces all unsent text.
        input.value = 'Discard me';
        input.selectionStart = 0;
        input.selectionEnd = input.value.length;
        listeners.paste({ target: input, clipboardData: { getData: () => 'Fresh one; Fresh two' }, preventDefault: jest.fn() });
        expect(field(composer, 'character').value).not.toContain('Discard me');
        expect(field(composer, 'character').value).toContain('Fresh one\nFresh two');

        // Plain text and pastes elsewhere are left to the browser, and unrelated pastes never read the clipboard.
        for (const patch of [{ clipboardData: { getData: () => 'A long brooding silence' } }, { clipboardData: null }]) {
            const other = { target: input, clipboardData: { getData: () => 'Lost your temper\nA brooding silence' }, preventDefault: jest.fn(), ...patch };
            listeners.paste(other);
            expect(other.preventDefault).not.toHaveBeenCalled();
        }
        const outsideGetData = jest.fn(() => 'Lost your temper\nA brooding silence');
        const outsidePaste = { target: fakeElement({ 'data-role': 'trope-guard-enabled' }), clipboardData: { getData: outsideGetData }, preventDefault: jest.fn() };
        listeners.paste(outsidePaste);
        expect(outsideGetData).not.toHaveBeenCalled();
        expect(outsidePaste.preventDefault).not.toHaveBeenCalled();
    });

    test('the Quick add toggle click opens and closes it without reaching outer handlers', () => {
        const listeners = {};
        installTropeGuardControls({ addEventListener: (type, listener) => { listeners[type] = listener; } });
        const composer = fakeComposer();
        const summary = toggle(composer);
        summary.closest = selector => selector === '[data-trope-action]' ? summary : composer;
        const press = () => {
            const event = { target: summary, preventDefault: jest.fn(), stopPropagation: jest.fn() };
            listeners.click(event);
            return event;
        };
        expect(press().preventDefault).toHaveBeenCalledTimes(1);
        expect(composer.querySelector('[data-trope-quick]').open).toBe(true);
        press();
        expect(composer.querySelector('[data-trope-quick]').open).toBe(false);
    });

    test('sync reports an open Quick add and follows a target that is no longer available', () => {
        const composer = fakeComposer({ target: 'chat', available: ['global'] });
        composer.querySelector('[data-trope-quick]').open = true;
        syncTropeGuardComposer(composer);
        expect(toggle(composer).getAttribute('aria-expanded')).toBe('true');
        expect(composer.dataset.tropeTarget).toBe('global');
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
        // Keyboard focus moves on to the next tag, or to the add field of that list when none is left.
        expect(remove.focus).not.toHaveBeenCalled();
        expect(typed(composer, 'global').focus).toHaveBeenCalledTimes(1);
        const last = fakeElement({ 'data-trope-action': 'remove', 'data-trope-scope': 'global', 'data-trope-tag': 'Pet names' });
        last.composer = composer;
        handleTropeGuardControlClick(last);
        expect(typed(composer, 'global').focus).toHaveBeenCalledTimes(2);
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
    });

    test('a save becomes the baseline so a later redraw keeps unsaved edits', () => {
        const list = fakeElement({ 'data-role': 'trope-guard-tropes', 'data-plot-scope': 'global', 'data-plot-saved-value': '' });
        list.value = 'Amnesia';
        const auto = fakeElement({ 'data-role': 'trope-guard-auto-rewrite', 'data-plot-saved-value': 'true' }, { checked: false });
        markTropeGuardControlsSaved([list, auto, typed(fakeComposer(), 'global'), { dataset: { role: 'trope-guard-save' } }]);
        expect(list.dataset.plotSavedValue).toBe('Amnesia');
        expect(auto.dataset.plotSavedValue).toBe('false');
        expect(typed(fakeComposer(), 'global').dataset.plotSavedValue).toBeUndefined();
        expect(() => markTropeGuardControlsSaved(undefined)).not.toThrow();
    });

    test('the view state keeps trope fields and switches across a redraw, and leaves the add field alone', () => {
        const reconcile = vm.runInNewContext(`${viewState.match(/^function reconcilePlotObjective\([\s\S]*?^}/m)[0]}\nreconcilePlotObjective`);
        const edited = { dataset: { role: 'trope-guard-tropes', plotSavedValue: 'Amnesia' }, value: 'Amnesia\nUnsaved' };
        reconcile(edited, { value: 'Amnesia' });
        expect(edited.value).toBe('Amnesia\nUnsaved');
        const untouched = { dataset: { role: 'trope-guard-auto-rewrite', plotSavedValue: 'true' }, checked: true };
        reconcile(untouched, { checked: false });
        expect(untouched.checked).toBe(false);
        const addField = { dataset: { role: 'trope-guard-add' }, value: 'Half typed' };
        reconcile(addField, { value: '' });
        expect(addField.value).toBe('Half typed');
        expect(addField.dataset.plotSavedValue).toBeUndefined();
    });
});

describe('Trope Guard add styles', () => {
    const styleCss = readFileSync(new URL('../public/scripts/extensions/in-chat-agents/style.css', import.meta.url), 'utf8');
    const rule = selector => styleCss.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';

    test('the Add button is the accent fill with contrast-matched ink and no fixed colour', () => {
        const base = rule('body.neconyan .ica--trope-add');
        expect(base).toContain('background: var(--neco-ginger);');
        expect(base).toContain('color: var(--neco-on-accent);');
        const fixedColour = /:\s*(?:#[0-9a-f]{3,8}\b|white\b|black\b)/;
        for (const state of ['', ':hover', ':focus-visible', ':disabled']) {
            const selector = `body.neconyan .ica--trope-add${state}`;
            expect(rule(selector)).not.toBe('');
            expect(`${selector} {${rule(selector)}}`).not.toMatch(fixedColour);
        }
    });

    test('hovering Add changes its edge and keeps the fill, because the hover accent can be much paler', () => {
        const hover = rule('body.neconyan .ica--trope-add:hover');
        expect(hover).toContain('border-color: var(--neco-ginger-hover);');
        expect(hover).not.toMatch(/background/);
    });
});
