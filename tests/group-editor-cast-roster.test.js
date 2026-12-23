import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { getMemberChattiness, getMemberChattinessOverride } from '../public/scripts/group-chat-options.js';
import { getGroupMemberRole } from '../public/scripts/group-chat-roles.js';
import { describeMemberConnection } from '../public/scripts/chat-request-connection.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSource = (...parts) => readFileSync(path.join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');
const groupsSource = readSource('public', 'scripts', 'group-chats.js');
const indexHtml = readSource('public', 'index.html');
const groupsCss = readSource('public', 'css', 'neconyan-groups.css');

function loadFunctions(context, names) {
    for (const name of names) {
        const body = groupsSource.match(new RegExp(`^(?:export )?(?:async )?function ${name}\\([\\s\\S]*?^}`, 'm'))?.[0];
        if (!body) throw new Error(`Missing function ${name}`);
        vm.runInContext(body.replace(/^export /, ''), context);
    }
}

const t = (strings, ...values) => strings.reduce((text, part, index) => text + part + (index < values.length ? values[index] : ''), '');

function templateBlock(id) {
    const start = indexHtml.indexOf(`<div id="${id}" class="template_element">`);
    return indexHtml.slice(start, indexHtml.indexOf('\n        <div id="', start + 10));
}

describe('cast roster rows', () => {
    test('each row has a grip, avatar, meta button, labelled Mute, a details chevron and the details controls', () => {
        const row = templateBlock('group_roster_member_template');
        expect(row).toContain('<div class="group_member sb-cast-row">');
        expect(row).toContain('<button type="button" class="sb-cast-grip" title="Drag to reorder" data-i18n="[title]Drag to reorder"><i class="fa-solid fa-grip-lines" aria-hidden="true"></i></button>');
        expect(row).toContain('<button type="button" class="sb-cast-meta" data-action="details" aria-expanded="false">');
        expect(row).toContain('<small class="sb-cast-meta-line"></small>');
        expect(row).toContain('<span class="sb-cast-chattiness-bar" aria-hidden="true"><i></i></span>');
        expect(row).toContain('class="menu_button sb-cast-mute" data-action="mute" aria-pressed="false"');
        expect(row).toContain('<button type="button" class="sb-cast-chevron" data-action="details" aria-expanded="false"><i class="fa-solid fa-chevron-down" aria-hidden="true"></i></button>');
        expect(row).toContain('<span data-i18n="Chattiness in this group">Chattiness in this group</span>');
        expect(row).toContain('<input type="range" class="sb-cast-chattiness" min="0" max="100" step="5" value="50" />');
        expect(row).toContain('<button type="button" class="menu_button sb-cast-reset" data-action="chattiness-reset"><span data-i18n="Use card value">Use card value</span></button>');
        expect(row).toContain('data-action="role" data-role="character" aria-pressed="true"><span data-i18n="Character">Character</span>');
        expect(row).toContain('data-action="role" data-role="narrator" aria-pressed="false"><span data-i18n="Narrator / GM">Narrator / GM</span>');
        expect(row).toContain('<label class="sb-cast-connection-label" data-i18n="Connection">Connection</label>');
        expect(row).toContain('<select class="group_member_connection_select text_pole"></select>');
        expect(row).toContain('<span class="sb-cast-connection-hint"></span>');
        expect(row).not.toContain('group_member_model_input');
        const actions = row.slice(row.indexOf('<div class="sb-cast-actions">'));
        expect([...actions.matchAll(/data-action="(\w+)"/g)].map(match => match[1])).toEqual(['up', 'down', 'view', 'remove']);
        for (const label of ['Move up', 'Move down', 'View card', 'Remove']) {
            expect(actions).toContain(`<span data-i18n="${label}">${label}</span>`);
        }
        // The Add Members list keeps its own short row: view and add only.
        const candidate = templateBlock('group_member_template');
        expect([...candidate.matchAll(/data-action="(\w+)"/g)].map(match => match[1])).toEqual(['view', 'add']);
    });

    test('the hint sits above the list and rows are labelled for screen readers by name', () => {
        expect(indexHtml).toContain('<p id="rm_group_members_hint" class="sb-cast-hint" data-i18n="Drag a handle to set the speaking order. Tap a row for chattiness, role and model.">');
        expect(indexHtml.indexOf('id="rm_group_members_hint"')).toBeLessThan(indexHtml.indexOf('id="rm_group_members"'));
        expect(groupsSource).toContain('template.find(\'.sb-cast-grip\').attr(\'aria-label\', t`Drag ${name} to reorder`);');
        expect(groupsSource).toContain('const detailsLabel = formatLocaleSlots(translate(\'Details for ${0}\', \'scoped.group.details_for\'), name);');
        expect(groupsSource).toContain('template.find(\'.sb-cast-chevron\').attr({ \'aria-label\': detailsLabel, \'title\': detailsLabel });');
        expect(groupsSource).toContain('.find(\'span\').text(muted ? translate(\'Muted\', \'scoped.group.member_muted\') : translate(\'Mute\', \'scoped.group.mute_member\'));');
    });

    test('the meta line names the role, the chattiness source and the connection', () => {
        const context = vm.createContext({
            t, getMemberChattiness, getMemberChattinessOverride, getGroupMemberRole, talkativeness_default: 0.5, describeMemberConnection,
            getGroupMemberModel: (group, avatar) => String(group?.member_models?.[avatar] ?? ''),
            getGroupMemberProfile: (group, avatar) => String(group?.member_profiles?.[avatar] ?? ''),
            extension_settings: { connectionManager: { profiles: [{ id: 'fast', name: 'Fast replies', mode: 'cc', api: 'openai', model: 'small' }] } },
            main_api: 'openai',
            CONNECT_API_MAP: { openai: { selected: 'openai', source: 'openai' } },
        });
        vm.runInContext('const toPercent = value => Math.round(Number(value) * 100);', context);
        loadFunctions(context, ['getRosterMetaLine', 'getRosterChattinessHint', 'getGroupMemberConnectionChoice', 'getRosterConnectionLabel']);
        const kit = { avatar: 'kit.png', talkativeness: '0.5' };
        const group = { member_talkativeness: { 'kit.png': 0.7 }, member_roles: { 'kit.png': 'narrator' }, member_models: { 'kit.png': 'small-model' } };
        expect(context.getRosterMetaLine(group, kit)).toBe('Narrator · Chattiness 70% (this group) · small-model');
        // A saved profile is named, not its model id, and wins over a typed model.
        expect(context.getRosterMetaLine({ ...group, member_profiles: { 'kit.png': 'fast' } }, kit)).toBe('Narrator · Chattiness 70% (this group) · Fast replies');
        expect(context.getRosterMetaLine({ member_profiles: { 'kit.png': 'gone' } }, kit)).toBe('Chattiness 50% · Missing profile');
        expect(context.getRosterMetaLine({}, kit)).toBe('Chattiness 50%');
        expect(context.getRosterMetaLine(undefined, kit)).toBe('Chattiness 50%');
        expect(context.getRosterChattinessHint(group, kit)).toBe('Card value is 50%. Used by Natural order.');
        expect(context.getRosterChattinessHint({}, kit)).toBe('Using the card value. Used by Natural order.');
    });
});

describe('dragging the cast', () => {
    test('the roster is a jQuery UI sortable with a grip handle and the shared press delay', () => {
        const init = groupsSource.slice(groupsSource.indexOf('function initGroupRosterSortable()'));
        const body = init.slice(0, init.indexOf('\n}\n'));
        expect(body).toContain('const list = $(\'#rm_group_chats_block #rm_group_members\');');
        expect(body).toContain('handle: \'.sb-cast-grip\',');
        expect(body).toContain('cancel: \'input, textarea, select, option\',');
        expect(body).toContain('delay: getSortableDelay(),');
        expect(body).toContain('stop: () => void onGroupRosterSortStop(),');
        expect(body).toContain('list.sortable(\'option\', \'disabled\', Boolean($(\'#rm_group_members_filter\').val()));');
        expect(groupsSource).toContain('const pageSize = Number(accountStorage.getItem(storageKey)) || 25;');
        const grip = groupsCss.slice(groupsCss.indexOf('#rm_group_members .sb-cast-row .sb-cast-grip {'));
        expect(grip.slice(0, grip.indexOf('}'))).toContain('touch-action: none;');
        expect(grip.slice(0, grip.indexOf('}'))).toContain('width: 32px;');
        expect(grip.slice(0, grip.indexOf('}'))).toContain('height: 44px;');
    });

    test('only the places the visible rows held change, so other pages keep their order', () => {
        const context = vm.createContext({});
        loadFunctions(context, ['reorderVisibleGroupMembers']);
        const members = ['a', 'b', 'c', 'd', 'e'];
        expect(context.reorderVisibleGroupMembers(members, ['e', 'c', 'd'])).toEqual(['a', 'b', 'e', 'c', 'd']);
        expect(context.reorderVisibleGroupMembers(members, ['b', 'a'])).toEqual(['b', 'a', 'c', 'd', 'e']);
        expect(context.reorderVisibleGroupMembers(members, ['a', 'gone', 'b'])).toEqual(members);
        expect(members).toEqual(['a', 'b', 'c', 'd', 'e']);
    });

    test('a drop saves through the same path as Move up and Move down', async () => {
        const group = { id: 'g', members: ['a', 'b', 'c'] };
        const rows = ['c', 'a', 'b'].map(id => ({ id }));
        const context = vm.createContext({
            openGroupId: 'g', groups: [group], newGroupMembers: [],
            $: target => typeof target === 'string' ? { toArray: () => rows } : { data: () => target.id },
            saveGroupMemberOrder: jest.fn(async () => {}),
            eventSource: { emit: jest.fn(async () => {}) }, event_types: { GROUP_UPDATED: 'group_updated' },
        });
        loadFunctions(context, ['reorderVisibleGroupMembers', 'onGroupRosterSortStop']);
        await context.onGroupRosterSortStop();
        expect(group.members).toEqual(['c', 'a', 'b']);
        expect(context.saveGroupMemberOrder).toHaveBeenCalledWith('g', group);
        expect(context.eventSource.emit).toHaveBeenCalledWith('group_updated');
        context.saveGroupMemberOrder.mockClear();
        await context.onGroupRosterSortStop();
        expect(context.saveGroupMemberOrder).not.toHaveBeenCalled();

        const reorder = groupsSource.slice(groupsSource.indexOf('async function reorderGroupMember('));
        expect(reorder.slice(0, reorder.indexOf('\n}\n'))).toContain('await saveGroupMemberOrder(groupId, thisGroup);');
        const save = groupsSource.slice(groupsSource.indexOf('async function saveGroupMemberOrder('));
        expect(save.slice(0, save.indexOf('\n}\n'))).toContain('await editGroup(groupId, false, false);');
    });
});
