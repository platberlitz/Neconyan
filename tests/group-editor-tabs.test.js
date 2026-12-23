import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSource = (...parts) => readFileSync(path.join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');
const groupsSource = readSource('public', 'scripts', 'group-chats.js');
const indexHtml = readSource('public', 'index.html');
const groupsCss = readSource('public', 'css', 'neconyan-groups.css');
const lifecycleSource = readSource('public', 'scripts', 'mobile-shell-lifecycle', 'index.js');

const editor = indexHtml.slice(indexHtml.indexOf('<div name="Group Chat Edit Panel" id="rm_group_chats_block"'), indexHtml.indexOf('<div id="sb_group_commit_bar"'));
const panel = name => editor.slice(editor.indexOf(`<section id="rm_group_panel_${name}"`), editor.indexOf('</section>', editor.indexOf(`<section id="rm_group_panel_${name}"`)));

function cssRule(selector) {
    const start = groupsCss.indexOf(`${selector} {`);
    return start === -1 ? '' : groupsCss.slice(start, groupsCss.indexOf('}', start));
}

/** Small stand-in for jQuery: enough of attr, each, toggleClass and focus for the tab functions. */
function fakeDom(tabs, panels) {
    const wrap = elements => ({
        each(callback) { elements.forEach(element => callback.call(element)); return this; },
    });
    const $ = target => {
        if (typeof target === 'string') return wrap(target.includes('[role="tab"]') ? tabs : panels);
        return {
            attr(name, value) {
                if (typeof name === 'object') { Object.assign(target.attrs, name); return this; }
                return value === undefined ? target.attrs[name] : (target.attrs[name] = value, this);
            },
            toggleClass(name, on) { target.hidden = on; return this; },
        };
    };
    return $;
}

describe('group editor tab row', () => {
    test('four labelled tabs control four panels, and the tab row scrolls sideways on phones', () => {
        const row = editor.slice(editor.indexOf('<div id="rm_group_editor_tabs"'), editor.indexOf('<section id="rm_group_panel_cast"'));
        expect(row).toContain('<div id="rm_group_editor_tabs" class="sb-group-editor-tabs" role="tablist"');
        const tabs = [...row.matchAll(/<button type="button" id="rm_group_tab_(\w+)" class="sb-group-editor-tab" role="tab" data-tab="(\w+)" aria-selected="(\w+)" aria-controls="rm_group_panel_(\w+)" tabindex="(-?\d)"><span data-i18n="([^"]+)">/g)]
            .map(match => ({ id: match[1], tab: match[2], selected: match[3], controls: match[4], tabindex: match[5], label: match[6] }));
        // Cast reuses Catelier's scoped key, so its English never becomes a page-wide exact caption.
        expect(tabs.map(tab => tab.label)).toEqual(['scoped.cast.title', 'scoped.group_editor.turns', 'Opening', 'Fine-tuning']);
        expect(tabs.every(tab => tab.id === tab.tab && tab.controls === tab.tab)).toBe(true);
        expect(tabs.map(tab => tab.selected)).toEqual(['true', 'false', 'false', 'false']);
        expect(tabs.map(tab => tab.tabindex)).toEqual(['0', '-1', '-1', '-1']);
        for (const name of ['cast', 'turns', 'opening', 'fine']) {
            expect(editor).toContain(`<section id="rm_group_panel_${name}" class="sb-group-editor-panel${name === 'cast' ? '' : ' displayNone'}" role="tabpanel" data-tab="${name}" aria-labelledby="rm_group_tab_${name}">`);
        }
        expect(lifecycleSource).toContain('\'#rm_group_editor_tabs\',');
        const rowRule = cssRule('#right-nav-panel #rm_group_chats_block > .sb-group-editor-tabs');
        expect(rowRule).toContain('touch-action: pan-x;');
        expect(rowRule).toContain('overflow-x: auto;');
    });

    test('existing controls keep their ids and move into the panels', () => {
        const cast = panel('cast');
        for (const id of ['groupCurrentMemberListToggle', 'groupCurrentMemberPopoutButton', 'rm_group_members_filter', 'rm_group_members', 'groupAddMemberListToggle', 'rm_group_filter', 'rm_group_quick_create', 'rm_group_add_members']) {
            expect(cast).toContain(`id="${id}"`);
        }
        const turns = panel('turns');
        for (const id of ['rm_group_buttons', 'rm_group_activation_strategy', 'rm_group_director_profile', 'rm_group_director_timeout', 'rm_group_list_rotate', 'rm_group_talk_burst']) {
            expect(turns).toContain(`id="${id}"`);
        }
        expect(turns).toContain('data-i18n="Who answers">Who answers</span>');
        expect(panel('opening')).toContain('id="rm_group_opening"');
        const fine = panel('fine');
        for (const id of ['rm_group_card_handling', 'rm_group_generation_mode', 'rm_group_generation_mode_join_prefix', 'rm_group_generation_mode_join_suffix',
            'GroupFavDelOkBack', 'rm_group_restore_avatar', 'rm_group_hidemutedsprites', 'rm_group_allow_self_responses', 'rm_group_keep_own_lines',
            'rm_group_hear_reply_target', 'rm_group_ensemble_replies', 'group_open_media_overrides']) {
            expect(fine).toContain(`id="${id}"`);
        }
        expect(editor).not.toContain('id="groupControlsToggle"');
    });

    test('touch targets are 44px on phones and 36px on desktop, and the selected tab is marked by fill, edge and underline', () => {
        expect(cssRule('#right-nav-panel #rm_group_chats_block > .sb-group-editor-tabs > [role="tab"]')).toContain('min-height: 44px;');
        const desktop = groupsCss.slice(groupsCss.indexOf('#right-nav-panel #rm_group_chats_block > .sb-group-editor-tabs > [role="tab"],\n'));
        expect(desktop.slice(0, desktop.indexOf('}'))).toContain('min-height: 36px;');
        const selected = cssRule('#right-nav-panel #rm_group_chats_block > .sb-group-editor-tabs > [role="tab"][aria-selected="true"]');
        expect(selected).toContain('background: color-mix(in srgb, var(--neco-ginger, var(--SmartThemeQuoteColor)) 22%, var(--neco-surface, var(--SmartThemeBlurTintColor)));');
        expect(selected).toContain('border-color: var(--neco-ginger, var(--SmartThemeQuoteColor));');
        expect(selected).toContain('box-shadow: inset 0 -3px 0 var(--neco-ginger, var(--SmartThemeQuoteColor));');
    });

    test('selecting a tab shows its panel and arrow keys move the selection round the row', () => {
        const tabs = ['cast', 'turns', 'opening', 'fine'].map(tab => ({ attrs: { 'data-tab': tab }, focused: false, focus() { this.focused = true; } }));
        const panels = ['cast', 'turns', 'opening', 'fine'].map(tab => ({ attrs: { 'data-tab': tab }, hidden: false }));
        const context = vm.createContext({ $: fakeDom(tabs, panels) });
        const start = groupsSource.indexOf('const GROUP_EDITOR_TABS');
        vm.runInContext(groupsSource.slice(start, groupsSource.indexOf('function ensureGroupEditorLayout()')), context);
        context.selectGroupEditorTab('opening');
        expect(tabs.map(tab => tab.attrs['aria-selected'])).toEqual(['false', 'false', 'true', 'false']);
        expect(tabs.map(tab => tab.attrs.tabindex)).toEqual(['-1', '-1', '0', '-1']);
        expect(panels.map(item => item.hidden)).toEqual([true, true, false, true]);
        const press = (index, key) => {
            let prevented = false;
            context.onGroupEditorTabKeydown.call(tabs[index], { key, preventDefault: () => { prevented = true; } });
            return prevented;
        };
        expect(press(2, 'ArrowRight')).toBe(true);
        expect(tabs[3].attrs['aria-selected']).toBe('true');
        expect(tabs[3].focused).toBe(true);
        press(3, 'ArrowRight');
        expect(tabs[0].attrs['aria-selected']).toBe('true');
        press(0, 'ArrowLeft');
        expect(tabs[3].attrs['aria-selected']).toBe('true');
        press(3, 'Home');
        expect(tabs[0].attrs['aria-selected']).toBe('true');
        press(0, 'End');
        expect(tabs[3].attrs['aria-selected']).toBe('true');
        expect(press(3, 'Enter')).toBe(false);
        context.selectGroupEditorTab('nonsense');
        expect(tabs[0].attrs['aria-selected']).toBe('true');
    });

    test('a new group starts on Cast; an existing group keeps the last tab', () => {
        expect(groupsSource).toContain('selectGroupEditorTab(group ? groupEditorTab : \'cast\');');
        expect(groupsSource).toContain('$(\'#rm_group_editor_tabs\').on(\'keydown\', \'[role="tab"]\', onGroupEditorTabKeydown);');
    });
});
