import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { syncEditorMultiPicker } from '../public/scripts/extensions/in-chat-agents/editor-multi-picker.js';

const readText = relativePath => readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8');

const editorHtml = readText('../public/scripts/extensions/in-chat-agents/editor.html');
const settingsHtml = readText('../public/scripts/extensions/in-chat-agents/settings.html');
const indexJs = readText('../public/scripts/extensions/in-chat-agents/index.js');
const quickSettingsJs = readText('../public/scripts/extensions/in-chat-agents/quick-settings.js');
const styleCss = readText('../public/scripts/extensions/in-chat-agents/style.css');
const toolTourJs = readText('../public/scripts/neconyan-tool-tour.js');

/**
 * Minimal DOM shim for testing syncEditorMultiPicker without browser/jsdom globals.
 */
function createMiniDom() {
    class MiniEvent {
        constructor(type, init = {}) {
            this.type = type;
            this.bubbles = Boolean(init.bubbles);
        }
    }

    class MiniClassList {
        constructor(el) {
            this._set = new Set();
            this._el = el;
        }
        add(...names) { names.forEach(n => this._set.add(n)); }
        remove(...names) { names.forEach(n => this._set.delete(n)); }
        toggle(name, force) {
            if (force === undefined) {
                if (this._set.has(name)) { this._set.delete(name); return false; }
                this._set.add(name); return true;
            }
            if (force) this._set.add(name);
            else this._set.delete(name);
            return Boolean(force);
        }
        contains(name) { return this._set.has(name); }
    }

    class MiniElement {
        constructor(tagName, ownerDocument) {
            this.tagName = tagName.toUpperCase();
            this.ownerDocument = ownerDocument;
            this.children = [];
            this.parentNode = null;
            this.attributes = new Map();
            this.dataset = {};
            this.classList = new MiniClassList(this);
            this._listeners = new Map();
            this._textContent = '';
            this.hidden = false;
            this.disabled = false;
            this.checked = false;
            this.selected = false;
            this.value = '';
            this.type = '';
            this.id = '';
            this.className = '';
        }

        get textContent() { return this._textContent; }
        set textContent(val) {
            this._textContent = String(val ?? '');
            if (this._textContent === '') this.children = [];
        }

        get options() {
            return this.children.filter(c => c.tagName === 'OPTION');
        }

        get parentElement() { return this.parentNode; }

        setAttribute(name, value) {
            this.attributes.set(name, String(value));
            if (name === 'id') this.id = String(value);
            if (name === 'class') {
                this.className = String(value);
                this.classList = new MiniClassList(this);
                this.className.split(/\s+/).filter(Boolean).forEach(c => this.classList.add(c));
            }
        }

        getAttribute(name) { return this.attributes.get(name) ?? null; }

        append(...nodes) {
            for (const node of nodes) {
                node.parentNode = this;
                this.children.push(node);
            }
        }

        appendChild(node) {
            this.append(node);
            return node;
        }

        addEventListener(type, fn) {
            if (!this._listeners.has(type)) this._listeners.set(type, []);
            this._listeners.get(type).push(fn);
        }

        dispatchEvent(event) {
            const list = this._listeners.get(event.type) || [];
            for (const fn of list) fn(event);
            if (event.bubbles && this.parentNode) this.parentNode.dispatchEvent(event);
            return true;
        }

        querySelector(selector) {
            return this.querySelectorAll(selector)[0] || null;
        }

        querySelectorAll(selector) {
            const results = [];
            const visit = node => {
                for (const child of node.children) {
                    if (matchesSimpleSelector(child, selector)) results.push(child);
                    visit(child);
                }
            };
            visit(this);
            return results;
        }
    }

    function matchesSimpleSelector(el, selector) {
        if (selector.includes('[data-ica-picker-for="')) {
            const match = selector.match(/\[data-ica-picker-for="([^"]+)"\]/);
            return Boolean(match && el.getAttribute('data-ica-picker-for') === match[1]);
        }
        if (selector.startsWith('.')) {
            return el.className.split(/\s+/).includes(selector.slice(1)) || el.classList.contains(selector.slice(1));
        }
        return el.tagName === selector.toUpperCase();
    }

    const doc = {
        createElement: tag => new MiniElement(tag, doc),
        querySelector: selector => root.querySelector(selector),
    };
    const root = new MiniElement('div', doc);

    return { doc, root, MiniEvent };
}

describe('Phase 5: Full Editor rebalance, multi-pickers, Cancel guard and Quick settings alignment', () => {
    test('Editor Cancel guard marks draft dirty after AI Refine, Tracker Builder and Companion Maker using styled Popup', () => {
        const openStart = indexJs.indexOf('async function openEditor(');
        const openEnd = indexJs.indexOf('async function openPathfinderEditor(', openStart);
        const openBody = indexJs.slice(openStart, openEnd);

        const dirtyDeclIdx = openBody.indexOf('let editorDirty = false;');
        const markDirtyIdx = openBody.indexOf('const markEditorDirty = () => {');
        const trackerIdx = openBody.indexOf('editorEl.find(\'#ica--tracker-builder-generate\').on(\'click\'');
        const makerIdx = openBody.indexOf('editorEl.find(\'#ica--editor-companion-maker\').on(\'click\'');
        const refineIdx = openBody.indexOf('editorEl.find(\'#ica--editor-refine\').on(\'click\'');

        expect(dirtyDeclIdx).toBeGreaterThan(-1);
        expect(markDirtyIdx).toBeGreaterThan(dirtyDeclIdx);
        expect(dirtyDeclIdx).toBeLessThan(trackerIdx);
        expect(dirtyDeclIdx).toBeLessThan(makerIdx);
        expect(dirtyDeclIdx).toBeLessThan(refineIdx);

        // Each AI generator marks the draft dirty so Cancel prompts before discarding
        const trackerSlice = openBody.slice(trackerIdx, makerIdx);
        const makerSlice = openBody.slice(makerIdx, refineIdx);
        const refineSlice = openBody.slice(refineIdx, openBody.indexOf('const popup = new Popup(', refineIdx));

        expect(trackerSlice).toContain('markEditorDirty();');
        expect(makerSlice).toContain('markEditorDirty();');
        expect(refineSlice).toContain('markEditorDirty();');

        // Picker changes also mark dirty
        expect(openBody).toContain('editorEl.on(\'ica:picker-change\', markEditorDirty);');

        // Uses Neconyan Popup confirmation, never window.confirm
        expect(openBody).toMatch(/Popup\.show\.confirm\(\s*'Discard changes\?'/);
        expect(openBody).not.toContain('window.confirm(');
    });

    test('replacement checkbox/chip multi-select picker preserves saved values, toggles selections, clears and filters', () => {
        const origEvent = global.Event;
        const { doc, root, MiniEvent } = createMiniDom();
        global.Event = MiniEvent;

        try {
            const select = doc.createElement('select');
            select.setAttribute('id', 'ica--editor-companion-batchAgentIds');
            const picker = doc.createElement('div');
            picker.className = 'ica--multi-picker';
            picker.setAttribute('data-ica-picker-for', 'ica--editor-companion-batchAgentIds');
            root.append(select, picker);

            const names = ['Mood Ring', 'Scene Notes', 'Inventory', 'Plot Compass', 'Director', 'Chatroom'];
            for (let i = 0; i < names.length; i++) {
                const opt = doc.createElement('option');
                opt.value = `agent-${i}`;
                opt.textContent = names[i];
                opt.selected = i === 1 || i === 4;
                select.append(opt);
            }

            const firedEvents = [];
            select.addEventListener('change', () => firedEvents.push('change'));
            select.addEventListener('ica:picker-change', () => firedEvents.push('ica:picker-change'));

            syncEditorMultiPicker(select);

            const checkboxes = picker.querySelectorAll('input');
            const optionCheckboxes = checkboxes.filter(el => el.type === 'checkbox');
            expect(optionCheckboxes).toHaveLength(6);
            expect(optionCheckboxes.filter(cb => cb.checked).map(cb => cb.value)).toEqual(['agent-1', 'agent-4']);

            // Status count reflects 2 selected
            const status = picker.querySelector('.ica--multi-picker-count');
            expect(status.textContent).toBe('2 selected');

            // Search filter appears when > 5 options
            const filter = picker.querySelector('.ica--multi-picker-search');
            expect(filter).not.toBeNull();
            filter.value = 'mood';
            filter.dispatchEvent(new MiniEvent('input'));
            const visibleOptions = picker.querySelectorAll('.ica--multi-picker-option').filter(el => !el.classList.contains('displayNone'));
            expect(visibleOptions).toHaveLength(1);

            // Toggling an option updates the backing <select> and fires both events
            optionCheckboxes[0].checked = true;
            optionCheckboxes[0].dispatchEvent(new MiniEvent('change'));
            expect(select.options.filter(o => o.selected).map(o => o.value)).toEqual(['agent-0', 'agent-1', 'agent-4']);
            expect(status.textContent).toBe('3 selected');
            expect(firedEvents).toEqual(['change', 'ica:picker-change']);

            // Clear button empties selection on the backing <select>
            const clearBtn = picker.querySelector('.ica--multi-picker-clear');
            expect(clearBtn.hidden).toBe(false);
            clearBtn.dispatchEvent(new MiniEvent('click'));
            expect(select.options.filter(o => o.selected)).toEqual([]);
            expect(status.textContent).toBe('0 selected');
            expect(clearBtn.hidden).toBe(true);
        } finally {
            global.Event = origEvent;
        }
    });

    test('multi-picker rows with a picture show it between the checkbox and the label and drop it when it fails to load', () => {
        const origEvent = global.Event;
        const { doc, root, MiniEvent } = createMiniDom();
        global.Event = MiniEvent;

        try {
            const select = doc.createElement('select');
            select.setAttribute('id', 'ica--editor-chatroom-extra-character-avatars');
            const picker = doc.createElement('div');
            picker.className = 'ica--multi-picker';
            picker.setAttribute('data-ica-picker-for', 'ica--editor-chatroom-extra-character-avatars');
            root.append(select, picker);

            const withPicture = doc.createElement('option');
            withPicture.value = 'Zoë & the Cat (100%).png';
            withPicture.textContent = 'Zoë (Zoë & the Cat (100%).png)';
            withPicture.dataset.icaOptionAvatarSrc = '/thumbnail?type=avatar&file=Zo%C3%AB%20%26%20the%20Cat%20(100%25).png';
            const withoutPicture = doc.createElement('option');
            withoutPicture.value = 'missing.png';
            withoutPicture.textContent = 'Missing or active: missing.png';
            const emptyPicture = doc.createElement('option');
            emptyPicture.value = 'blank.png';
            emptyPicture.textContent = 'Blank (blank.png)';
            emptyPicture.dataset.icaOptionAvatarSrc = '   ';
            select.append(withPicture, withoutPicture, emptyPicture);

            syncEditorMultiPicker(select);

            const [pictureRow, plainRow, blankRow] = picker.querySelectorAll('label');
            expect(pictureRow.children.map(el => el.tagName)).toEqual(['INPUT', 'IMG', 'SPAN']);
            expect(pictureRow.classList.contains('has-avatar')).toBe(true);
            const picture = pictureRow.children[1];
            expect(picture.src).toBe('/thumbnail?type=avatar&file=Zo%C3%AB%20%26%20the%20Cat%20(100%25).png');
            expect(picture.alt).toBe('');
            expect(picture.className).toBe('ica--multi-picker-option-avatar');
            expect(pictureRow.children[2].className).toBe('ica--multi-picker-option-label');
            expect(pictureRow.children[2].textContent).toBe('Zoë (Zoë & the Cat (100%).png)');

            expect(plainRow.children.map(el => el.tagName)).toEqual(['INPUT', 'SPAN']);
            expect(plainRow.classList.contains('has-avatar')).toBe(false);
            expect(blankRow.children.map(el => el.tagName)).toEqual(['INPUT', 'SPAN']);

            picture.dispatchEvent(new MiniEvent('error'));
            expect(picture.classList.contains('is-broken')).toBe(true);
            expect(pictureRow.classList.contains('has-avatar')).toBe(false);
            expect(pictureRow.children.map(el => el.tagName)).toEqual(['INPUT', 'IMG', 'SPAN']);
        } finally {
            global.Event = origEvent;
        }
    });

    test('multi-picker row rules outrank the stacked editor label rule and size the picture like Meower', () => {
        const css = styleCss;

        // Both selectors rank (0, 1, 1), so the row rule wins by coming later in the sheet.
        const stackedIndex = css.indexOf('.ica--editor-row label {');
        const rowSelectorIndex = css.indexOf('label.ica--multi-picker-option {');
        expect(stackedIndex).toBeGreaterThan(-1);
        expect(rowSelectorIndex).toBeGreaterThan(stackedIndex);

        const ruleBody = selector => {
            const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
            return match ? match[1] : '';
        };
        const row = ruleBody('label.ica--multi-picker-option');
        expect(row).toContain('flex-direction: row');
        expect(row).toContain('align-items: center');
        expect(ruleBody('label.ica--multi-picker-option.has-avatar')).toContain('flex: 1 1 100%');
        const avatar = ruleBody('.ica--multi-picker-option-avatar');
        expect(avatar).toContain('flex: 0 0 auto');
        expect(avatar).toMatch(/width: 2rem/);
        expect(avatar).toMatch(/height: 2rem/);
        expect(avatar).toContain('border-radius: 50%');
        expect(avatar).toContain('object-fit: cover');
        expect(css).not.toMatch(/^\s*\.ica--multi-picker-option\s*\{/m);

        for (const guard of ['@media (prefers-reduced-motion: reduce) {\n    label.ica--multi-picker-option {', 'body.reduced-motion label.ica--multi-picker-option {']) {
            expect(css).toContain(guard);
        }

        // The address is read from the running context; a named import from script.js breaks partial mocks.
        expect(indexJs).toMatch(/\.attr\('data-ica-option-avatar-src', getChatroomOptionAvatarSrc\(character\.avatar\)\)/);
        expect(indexJs).toContain('context?.getThumbnailUrlForViewport');
        const scriptImport = indexJs.match(/import \{([^}]*)\} from '\.\.\/\.\.\/\.\.\/script\.js';/);
        expect(scriptImport).not.toBeNull();
        expect(scriptImport[1]).not.toMatch(/\bgetThumbnailUrl(ForViewport)?\b/);
    });

    test('all 5 editor multi-selects are backed by touch-friendly pickers and prompt toolbar labels stay visible', () => {
        const expectedPickerIds = [
            'ica--editor-chatroom-extra-character-avatars',
            'ica--editor-companion-batchAgentIds',
            'ica--editor-companion-contextRecipientAgentIds',
            'ica--editor-companion-dependencies',
            'ica--editor-pp-companionTargets',
        ];
        for (const id of expectedPickerIds) {
            expect(editorHtml).toContain(`id="${id}" class="text_pole ica--multi-select-backing" multiple`);
            expect(editorHtml).toContain(`data-ica-picker-for="${id}"`);
        }

        // Prompt toolbar buttons keep readable text labels (not display: none)
        expect(editorHtml).toContain('<span>Preview</span>');
        expect(editorHtml).toContain('<span>Refine</span>');
        expect(editorHtml).toContain('<span>Fullscreen</span>');
        expect(styleCss).not.toMatch(/#ica--editor-preview-prompt,\s*#ica--editor-refine,\s*#ica--editor-fullscreen\)\s*>\s*span\s*\{\s*display:\s*none;/);
    });

    test('Quick settings and Full Editor share aligned labels and single-agent checkbox toggles', () => {
        const sharedLabels = [
            'Use default connection',
            'Recent messages to read',
            'Skip user messages',
            'Sent to the main chat model',
            'How it runs',
            'Shares one request with',
            'Sends notes to',
            'Runs after',
            'Wait for linked companions',
        ];
        for (const label of sharedLabels) {
            expect(editorHtml).toContain(label);
            expect(quickSettingsJs).toContain(label);
        }
        expect(editorHtml).toContain('Use the connection\'s model');
        expect(quickSettingsJs).toContain('Use the connection\\\'s model');

        // Quick settings uses checkboxes in single-agent mode and selects in bulk mode
        expect(quickSettingsJs).toContain('const addToggle = (section, key, label, value, companion = false) => (bulk');
        expect(quickSettingsJs).toContain(': addCheckbox(section, key, label, value, companion));');
    });

    test('Connections heading drops box border, jargon is cleaned, and Taro tour matches current layout', () => {
        expect(styleCss).toContain('#ica--settings .ica--view-panel .ica--subview-heading h3 {');
        expect(editorHtml).not.toContain('Generate Kit');
        expect(editorHtml).toContain('Build tracker');
        expect(editorHtml).toContain('Before main reply');
        expect(editorHtml).toContain('After main reply (before showing)');
        expect(settingsHtml).not.toContain('Injection Role');
        expect(settingsHtml).toContain('Sent as');
        expect(toolTourJs).not.toContain('**More actions** holds **Quick settings**');
        expect(toolTourJs).toContain('**Quick settings** opens a short form with the most common options');
    });
});
