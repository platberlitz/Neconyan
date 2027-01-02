import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { claimChatOpenRequest, followRenamedCharacter } from '../public/scripts/chat-open-requests.js';
import { normalizeCharacterChatName } from '../public/scripts/character-chat-resolver.js';
import { formatLocaleSlots } from '../public/scripts/localization-format.js';
import { uiText } from '../public/scripts/ui-text.js';
import * as thumbnailVersions from '../public/scripts/thumbnail-versions.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(path.join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');
const html = read('public', 'index.html');
const script = read('public', 'script.js');
const groups = read('public', 'scripts', 'group-chats.js');
const tabs = read('public', 'scripts', 'neconyan-tabs.js');
const styles = read('public', 'css', 'neconyan.css');
const emptyBlock = read('public', 'scripts', 'templates', 'emptyBlock.html');
const powerUser = read('public', 'scripts', 'power-user.js');

function loadFunctions(context, source, names) {
    for (const name of names) {
        const body = source.match(new RegExp(`^(?:export )?(?:async )?function ${name}\\([\\s\\S]*?^}`, 'm'))?.[0];
        if (!body) throw new Error(`Missing function ${name}`);
        vm.runInContext(body.replace(/^export /, ''), context);
    }
}

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

function saveContext() {
    class HTMLElement {}
    const status = Object.assign(new HTMLElement(), { dataset: {}, dispatchEvent: jest.fn() });
    const timers = new Map();
    let timerId = 0;
    const context = vm.createContext({
        ...thumbnailVersions,
        HTMLElement, document: { getElementById: () => status }, startupCharacterListPromise: null,
        $: () => ({ attr: () => 'editcharacter' }),
        console: { warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
        setTimeout: callback => { timers.set(++timerId, callback); return timerId; },
        clearTimeout: id => timers.delete(id),
        DEFAULT_SAVE_EDIT_TIMEOUT: 1,
        captureChatRenderValidity: () => () => true,
        drainDebouncedChatSave: jest.fn(async () => true),
        hasPendingMetadataSave: () => false, debouncedChatSave: null,
        createOrEditCharacter: jest.fn(async () => true),
        translate: text => text,
    });
    vm.runInContext(script.slice(script.indexOf('let pendingCharacterSaveTimer ='), script.indexOf('/**\n * Prints the character list')).replace(/^export /gm, ''), context);
    return { context, status, timers };
}

// Character opens whose chat loads finish when the test says so. Like the real getChat, each load
// claims a new chat generation at once and reports false when a newer open replaced it.
function characterOpenContext() {
    const loads = [];
    const poles = [];
    const context = vm.createContext({
        characters: [{ name: 'Alice', avatar: 'alice.png', chat: 'chat-a' }, { name: 'Bob', avatar: 'bob.png', chat: 'chat-b' }],
        this_chid: 0,
        chatGeneration: 0,
        selected_group: null,
        selected_button: 'characters',
        is_group_generating: false,
        is_send_press: false,
        chat_metadata: {},
        flushPendingChatSavesForNavigation: jest.fn(async () => true),
        claimChatOpenRequest, followRenamedCharacter,
        setCharacterId: jest.fn(id => { context.this_chid = id; }),
        setCharacterName: jest.fn(),
        resetSelectedGroup: jest.fn(),
        clearChat: jest.fn(async () => { context.chatGeneration++; }),
        cancelTtsPlay: jest.fn(),
        getChat: jest.fn(() => {
            const generation = ++context.chatGeneration;
            const characterId = context.this_chid;
            const load = deferred();
            loads.push(load);
            return load.promise.then(ok => ok && context.this_chid === characterId && context.chatGeneration === generation);
        }),
        syncCharacterMenuActiveEntity: jest.fn(),
        updateRemoteChatName: jest.fn(async () => {}),
        normalizeCharacterChatName,
        window: { dispatchEvent: jest.fn() },
        CustomEvent: class CustomEvent {},
        $: jest.fn(() => ({ val: value => poles.push(value) })),
    });
    loadFunctions(context, script, ['selectCharacterById', 'openSavedCharacterChat', 'openCharacterChat', 'recordOpenedChat']);
    return { context, loads, poles };
}

describe('Neconyan save behaviour', () => {
    test('keeps character actions beside the identity in Basics across repeated layout setup', () => {
        class HTMLElement {
            children = [];
            parentElement = null;
            selectors = {};
            append(child) {
                if (child.parentElement) {
                    child.parentElement.children = child.parentElement.children.filter(node => node !== child);
                }
                this.children.push(child);
                child.parentElement = this;
            }
            prepend(child) {
                this.append(child);
                this.children.unshift(this.children.pop());
            }
            querySelector(selector) { return this.selectors[selector] ?? null; }
        }
        const ids = Object.fromEntries([
            'form_create', 'sb_character_editor_panel_char_info', 'sb_character_editor_panel_metadata',
            'sb_character_commit_bar', 'descriptionWrapper', 'personality_div', 'tags_div',
            'character-editor-pinned-actions', 'create_button_label', 'rm_button_back',
        ].map(id => [id, new HTMLElement()]));
        const basics = ids.sb_character_editor_panel_char_info;
        const identity = new HTMLElement();
        const overrides = new HTMLElement();
        const commitActions = new HTMLElement();
        basics.append(identity);
        basics.append(overrides);
        basics.selectors['.sb-character-editor-prompt-overrides'] = overrides;
        identity.append(ids['character-editor-pinned-actions']);
        ids['character-editor-pinned-actions'].append(ids.create_button_label);
        ids['character-editor-pinned-actions'].append(ids.rm_button_back);
        ids.sb_character_commit_bar.selectors['.sb-character-commit-actions'] = commitActions;
        const context = vm.createContext({
            HTMLElement,
            document: { getElementById: id => ids[id] },
            createElement: () => new HTMLElement(),
        });
        loadFunctions(context, tabs, ['ensureCharacterEditorLayout']);
        context.ensureCharacterEditorLayout();
        context.ensureCharacterEditorLayout();
        expect(ids['character-editor-pinned-actions'].parentElement).toBe(identity);
        expect(identity.parentElement).toBe(basics);
        expect(ids.descriptionWrapper.parentElement).toBe(basics);
        expect(ids.personality_div.parentElement).toBe(basics);
        expect(overrides.parentElement).toBe(ids.sb_character_editor_panel_metadata);
        expect(commitActions.children).toEqual([ids.rm_button_back, ids.create_button_label]);
    });

    test('spoiler mode hides definition fields moved into otherwise visible editor sections', () => {
        class HTMLElement {}
        const active = Object.assign(new HTMLElement(), { dataset: { sbCharacterEditorPanel: 'char-info' } });
        const form = Object.assign(new HTMLElement(), { dataset: {}, querySelector: () => active });
        const visibility = new Map();
        const context = vm.createContext({
            HTMLElement, document: { getElementById: () => form, querySelectorAll: () => [] },
            $: selector => ({ toggle: visible => visibility.set(selector, visible), toggleClass() { return this; } }),
            characterSpoilerFreePanelSelector: '', showCharacterEditorMetadataPanel() {}, syncActiveCharacterEditorPanel() {},
        });
        loadFunctions(context, powerUser, ['setCharacterSpoilerFreeFieldsHidden']);
        const fields = '#form_create #descriptionWrapper, #form_create #personality_div, #form_create .sb-character-editor-prompt-overrides';
        context.setCharacterSpoilerFreeFieldsHidden(true);
        expect(visibility.get(fields)).toBe(false);
        expect(form.dataset.sbSpoilerFreeFieldsHidden).toBe('true');
        context.setCharacterSpoilerFreeFieldsHidden(false);
        expect(visibility.get(fields)).toBe(true);
        context.setCharacterSpoilerFreeFieldsHidden();
        expect(visibility.get(fields)).toBe(true);
        expect(visibility.get('#creators_note_desc_hidden')).toBe(false);
        expect(form.dataset.sbSpoilerFreeFieldsHidden).toBe('false');
    });

    test('drains edits typed during an in-flight character save and exposes a failed result', async () => {
        const { context, timers } = saveContext();
        const first = deferred();
        context.createOrEditCharacter.mockReturnValueOnce(first.promise).mockResolvedValueOnce(false);
        context.saveCharacterDebounced();
        const flush = context.flushCharacterSaveDebounced();
        await tick();
        expect(context.createOrEditCharacter).toHaveBeenCalledTimes(1);
        context.saveCharacterDebounced();
        first.resolve(true);
        await expect(flush).resolves.toBe(false);
        expect(context.createOrEditCharacter).toHaveBeenCalledTimes(2);
        expect(timers.size).toBe(0);
        await expect(context.flushCharacterSaveDebounced()).resolves.toBe(false);
    });

    for (const saved of [true, false]) {
        test(`character navigation waits for the save and respects success=${saved}`, async () => {
            const { context } = saveContext();
            const pending = deferred();
            Object.assign(context, {
                characters: [{ avatar: 'a.png' }, { avatar: 'b.png' }], this_chid: 0, chatGeneration: 0,
                selected_group: null, selected_button: 'characters', is_group_generating: false, is_send_press: false,
                hasPendingChatSave: () => false, waitForQueuedChatSaves: jest.fn(), waitForQueuedGroupChatSaves: jest.fn(),
                getPendingChatNameCommit: () => null, claimChatOpenRequest, followRenamedCharacter,
                toastr: { error: jest.fn() }, t: strings => strings.join(''),
                setCharacterId: jest.fn(id => { context.this_chid = id; }), setCharacterName: jest.fn(),
                resetSelectedGroup: jest.fn(), clearChat: jest.fn(), cancelTtsPlay: jest.fn(), getChat: jest.fn(),
                window: { dispatchEvent: jest.fn() }, CustomEvent: class CustomEvent {}, syncCharacterMenuActiveEntity: jest.fn(),
            });
            loadFunctions(context, script, ['flushPendingChatSavesForNavigation', 'selectCharacterById']);
            context.createOrEditCharacter.mockReturnValueOnce(pending.promise);
            context.saveCharacterDebounced();
            const navigation = context.selectCharacterById(1);
            await tick();
            expect(context.setCharacterId).not.toHaveBeenCalled();
            pending.resolve(saved);
            await expect(navigation).resolves.toBe(saved);
            expect(context.this_chid).toBe(saved ? 1 : 0);
            expect(context.getChat).toHaveBeenCalledTimes(saved ? 1 : 0);
        });
    }

    test('selectCharacterById rolls back selection state when getChat returns false', async () => {
        const { context } = saveContext();
        Object.assign(context, {
            characters: [{ avatar: 'a.png', chat: 'chat-a' }, { avatar: 'b.png', chat: 'chat-b' }],
            this_chid: 0,
            chatGeneration: 0,
            selected_group: null,
            selected_button: 'characters',
            is_group_generating: false,
            is_send_press: false,
            chat_metadata: { stale: true },
            hasPendingChatSave: () => false,
            waitForQueuedChatSaves: jest.fn(),
            waitForQueuedGroupChatSaves: jest.fn(),
            getPendingChatNameCommit: () => null,
            claimChatOpenRequest, followRenamedCharacter,
            toastr: { error: jest.fn() },
            t: strings => strings.join(''),
            setCharacterId: jest.fn(id => { context.this_chid = id; }),
            setCharacterName: jest.fn(),
            resetSelectedGroup: jest.fn(),
            clearChat: jest.fn(),
            cancelTtsPlay: jest.fn(),
            getChat: jest.fn(async () => {
                context.chatGeneration++;
                context.characters[1].chat = 'mutated-b';
                return false;
            }),
            window: { dispatchEvent: jest.fn() },
            CustomEvent: class CustomEvent {},
            syncCharacterMenuActiveEntity: jest.fn(),
        });
        loadFunctions(context, script, ['flushPendingChatSavesForNavigation', 'selectCharacterById']);
        await expect(context.selectCharacterById(1)).resolves.toBe(false);
        expect(context.this_chid).toBeUndefined();
        expect(context.selected_button).toBe('characters');
        expect(context.characters[1].chat).toBe('chat-b');
        expect(context.chat_metadata).toEqual({});
        expect(context.window.dispatchEvent).not.toHaveBeenCalled();

        context.getChat.mockResolvedValueOnce(true);
        await expect(context.selectCharacterById(1)).resolves.toBe(true);
        expect(context.this_chid).toBe(1);
    });

    test('openSavedCharacterChat and openCharacterChat roll back selection when loading fails', async () => {
        const context = vm.createContext({
            characters: [{ name: 'Alice', avatar: 'alice.png', chat: 'chat-a' }],
            this_chid: undefined,
            selected_group: null,
            chatGeneration: 0,
            is_send_press: false,
            is_group_generating: false,
            chat_metadata: { old: true },
            flushPendingChatSavesForNavigation: jest.fn(async () => true),
            claimChatOpenRequest, followRenamedCharacter,
            setCharacterId: jest.fn(id => { context.this_chid = id; }),
            setCharacterName: jest.fn(),
            resetSelectedGroup: jest.fn(),
            clearChat: jest.fn(async () => {}),
            cancelTtsPlay: jest.fn(),
            getChat: jest.fn(async () => {
                context.chatGeneration++;
                return false;
            }),
            syncCharacterMenuActiveEntity: jest.fn(),
            updateRemoteChatName: jest.fn(),
            $: jest.fn(() => ({ val: jest.fn() })),
        });
        loadFunctions(context, script, ['openSavedCharacterChat', 'openCharacterChat', 'recordOpenedChat']);

        await expect(context.openSavedCharacterChat('alice.png', 'chat-other')).resolves.toBe(false);
        expect(context.this_chid).toBeUndefined();
        expect(context.chat_metadata).toEqual({});

        context.this_chid = 0;
        await context.openCharacterChat('chat-failed');
        expect(context.characters[0].chat).toBe('chat-a');
        expect(context.this_chid).toBeUndefined();
        expect(context.syncCharacterMenuActiveEntity).toHaveBeenCalled();
    });

    for (const order of ['the old chat fails first', 'the new character opens first']) {
        test(`a failed openCharacterChat leaves a character picked during its load selected (${order})`, async () => {
            const { context, loads, poles } = characterOpenContext();
            const opening = context.openCharacterChat('chat-a2');
            await tick();
            const selecting = context.selectCharacterById(1);
            await tick();
            expect(loads).toHaveLength(2);
            if (order === 'the old chat fails first') {
                loads[0].resolve(false);
                await opening;
                loads[1].resolve(true);
            } else {
                loads[1].resolve(true);
                await selecting;
                loads[0].resolve(false);
                await opening;
            }
            await expect(selecting).resolves.toBe(true);
            expect(context.this_chid).toBe(1);
            expect(context.characters[1].chat).toBe('chat-b');
            expect(context.characters[0].chat).toBe('chat-a');
            expect(poles).toEqual(['chat-a2']);
        });
    }

    for (const [first, second] of [['chat-x', 'chat-y'], ['chat-x', 'chat-x']]) {
        for (const order of ['older load ends first', 'older load ends last']) {
            test(`a superseded openCharacterChat leaves the newer open of the same character alone (${first} then ${second}, ${order})`, async () => {
                const { context, loads, poles } = characterOpenContext();
                const older = context.openCharacterChat(first);
                await tick();
                const newer = context.openCharacterChat(second);
                await tick();
                expect(loads).toHaveLength(2);
                if (order === 'older load ends first') {
                    loads[0].resolve(true);
                    await older;
                    loads[1].resolve(true);
                    await newer;
                } else {
                    loads[1].resolve(true);
                    await newer;
                    loads[0].resolve(true);
                    await older;
                }
                expect(context.this_chid).toBe(0);
                expect(context.characters[0].chat).toBe(second);
                expect(poles.at(-1)).toBe(second);
            });
        }
    }

    test('a character open replaced by a chat of the same character does not undo that chat', async () => {
        const { context, loads } = characterOpenContext();
        const selecting = context.selectCharacterById(1);
        await tick();
        const opening = context.openCharacterChat('chat-b2');
        await tick();
        expect(loads).toHaveLength(2);
        loads[0].resolve(true);
        // null: the newer chat open took over, so the replaced open did not fail.
        await expect(selecting).resolves.toBeNull();
        loads[1].resolve(true);
        await opening;
        expect(context.this_chid).toBe(1);
        expect(context.characters[1].chat).toBe('chat-b2');
        expect(context.selected_button).toBe('character_edit');
    });

    test('a repeated openSavedCharacterChat keeps the newer open when the older load ends', async () => {
        const { context, loads } = characterOpenContext();
        const older = context.openSavedCharacterChat('bob.png', 'chat-b2');
        await tick();
        const newer = context.openSavedCharacterChat('bob.png', 'chat-b2');
        await tick();
        expect(loads).toHaveLength(2);
        loads[1].resolve(true);
        await expect(newer).resolves.toBe(true);
        loads[0].resolve(true);
        await expect(older).resolves.toBe(false);
        expect(context.this_chid).toBe(1);
    });

    test('reopening after a failed save shows the existing form without reloading or resetting it', async () => {
        const { context, status } = saveContext();
        Object.assign(context, {
            nnState: { characterDrawer: { lastTab: 'editor', navigationEpoch: 0 } },
            getSillyTavernContext: () => ({ characterId: 0, characters: [{ avatar: 'a.png' }] }),
            getOneCharacter: jest.fn(), hasActiveCharacterChat: () => true,
            selectRightMenuWithAnimation: jest.fn(), setCharacterPanelMenuType: jest.fn(), getCharacterPanel: () => ({}),
            setCharacterEditorEmptyState: jest.fn(), setCharacterPersonaPanelVisible: jest.fn(),
            setCharacterImportPanelVisible: jest.fn(), setCharacterWorldInfoPanelVisible: jest.fn(), syncCharacterShellTabs: jest.fn(),
        });
        loadFunctions(context, tabs, [
            'advanceCharacterDrawerNavigationEpoch',
            'isCharacterDrawerNavigationCurrent',
            'refreshActiveCharacterBeforeEditorOpen',
            'showActiveCharacterEditor',
        ]);
        context.createOrEditCharacter.mockResolvedValue(false);
        context.saveCharacterDebounced();
        await expect(context.showActiveCharacterEditor()).resolves.toBe(true);
        expect(context.getOneCharacter).not.toHaveBeenCalled();
        expect(status.dispatchEvent).not.toHaveBeenCalled();
        expect(context.selectRightMenuWithAnimation).toHaveBeenCalledWith('rm_ch_create_block');
    });

    test('switching to another character tab while the editor refreshes does not revert back to the editor', async () => {
        const { context, status } = saveContext();
        const refreshGate = deferred();
        const showCharacterEditorEmptyState = jest.fn();
        Object.assign(context, {
            nnState: { characterDrawer: { lastTab: 'characters', navigationEpoch: 0 } },
            getSillyTavernContext: () => ({ characterId: 0, characters: [{ avatar: 'a.png' }] }),
            getOneCharacter: jest.fn(() => refreshGate.promise),
            hasActiveCharacterChat: () => true,
            selectRightMenuWithAnimation: jest.fn(),
            setCharacterPanelMenuType: jest.fn(),
            getCharacterPanel: () => ({ dataset: { menuType: 'world-info' } }),
            setCharacterEditorEmptyState: jest.fn(),
            setCharacterPersonaPanelVisible: jest.fn(),
            setCharacterImportPanelVisible: jest.fn(),
            setCharacterWorldInfoPanelVisible: jest.fn(),
            syncCharacterShellTabs: jest.fn(),
            showCharacterEditorEmptyState,
        });
        loadFunctions(context, tabs, [
            'advanceCharacterDrawerNavigationEpoch',
            'isCharacterDrawerNavigationCurrent',
            'refreshActiveCharacterBeforeEditorOpen',
            'showActiveCharacterEditor',
            'openCharacterEditorTab',
        ]);

        const openingEditor = context.openCharacterEditorTab();
        await tick();
        expect(context.getOneCharacter).toHaveBeenCalledWith('a.png');

        // User switches to another tab (for example Lorebooks) before getOneCharacter finishes.
        context.advanceCharacterDrawerNavigationEpoch();
        refreshGate.resolve();

        await expect(openingEditor).resolves.toBe(false);
        expect(status.dispatchEvent).not.toHaveBeenCalled();
        expect(context.setCharacterPanelMenuType).not.toHaveBeenCalled();
        expect(context.selectRightMenuWithAnimation).not.toHaveBeenCalled();
        expect(context.syncCharacterShellTabs).not.toHaveBeenCalled();
        expect(showCharacterEditorEmptyState).not.toHaveBeenCalled();
    });

    test('topbar Edit card shortcut opens the editor tab and sets character_edit without cancelling itself', async () => {
        const { context, status } = saveContext();
        const frames = [];
        const panel = { dataset: { menuType: 'characters' } };
        let panelOpen = false;
        const setCharacterPanelMenuType = jest.fn((target, menuType) => {
            target.dataset.menuType = menuType;
        });
        Object.assign(context, {
            nnState: { characterDrawer: { lastTab: 'characters', navigationEpoch: 0 } },
            MouseEvent: class MouseEvent {
                constructor(type, init) {
                    this.type = type;
                    this.init = init;
                }
            },
            window: { requestAnimationFrame: fn => { frames.push(fn); return frames.length; } },
            getSillyTavernContext: () => ({ characterId: 0, characters: [{ avatar: 'a.png' }] }),
            getOneCharacter: jest.fn(async () => {}),
            hasActiveCharacterChat: () => true,
            normalizeCharacterPanelTab: tabId => tabId,
            setCharacterEditorFullscreenState: jest.fn(),
            preloadPanelStylesheets: jest.fn(),
            isCharacterPanelOpen: () => panelOpen,
            toggleCharacterPanel: jest.fn(() => { panelOpen = true; }),
            getCharacterPanel: () => panel,
            setCharacterPanelMenuType,
            selectRightMenuWithAnimation: jest.fn(),
            setCharacterEditorEmptyState: jest.fn(),
            setCharacterPersonaPanelVisible: jest.fn(),
            setCharacterImportPanelVisible: jest.fn(),
            setCharacterWorldInfoPanelVisible: jest.fn(),
            syncCharacterShellTabs: jest.fn(),
            showCharacterEditorEmptyState: jest.fn(),
        });
        loadFunctions(context, tabs, [
            'advanceCharacterDrawerNavigationEpoch',
            'isCharacterDrawerNavigationCurrent',
            'openCharacterPanelTab',
            'openCharacterEditorTab',
            'refreshActiveCharacterBeforeEditorOpen',
            'showActiveCharacterEditor',
        ]);

        const editCardMatch = tabs.match(/id: 'sb-topbar-edit-card',[\s\S]*?\},\s*(\(\) => \{[\s\S]*?\n {8}\}),\s*\);/);
        expect(editCardMatch).not.toBeNull();
        const onEditCardClick = vm.runInContext(`(${editCardMatch[1]})`, context);

        onEditCardClick();
        expect(context.toggleCharacterPanel).toHaveBeenCalledWith({ restoreView: false });
        expect(frames).toHaveLength(1);
        expect(context.getOneCharacter).not.toHaveBeenCalled();

        // Flush both animation frames scheduled by openCharacterPanelTab.
        frames.shift()();
        expect(frames).toHaveLength(1);
        frames.shift()();

        expect(panel.dataset.menuType).toBe('character_edit');
        await tick();
        await tick();
        expect(context.getOneCharacter).toHaveBeenCalledTimes(1);
        expect(context.getOneCharacter).toHaveBeenCalledWith('a.png');
        expect(setCharacterPanelMenuType).toHaveBeenCalledWith(panel, 'character_edit');
        expect(status.dispatchEvent).toHaveBeenCalledTimes(1);
        expect(context.syncCharacterShellTabs).toHaveBeenCalledWith('editor');
    });

    test('a library refresh inside a character save does not wait on itself or reset the form', async () => {
        const { context } = saveContext();
        Object.assign(context, {
            characters: [{ avatar: 'a.png' }], this_chid: 0, selected_group: null,
            getRequestHeaders: () => ({}), DOMPurify: { sanitize: value => value },
            fetch: async () => ({ ok: true, json: async () => [{ avatar: 'a.png', name: 'Mira' }] }),
            setCharacterId: id => { context.this_chid = id; },
            selectCharacterById: jest.fn(), getGroups: jest.fn(), printCharacters: jest.fn(),
        });
        loadFunctions(context, script, ['readCharacterName', 'getCharacters']);
        context.createOrEditCharacter.mockImplementation(async () => {
            await context.getCharacters();
            return true;
        });
        context.saveCharacterDebounced();
        await expect(context.flushCharacterSaveDebounced()).resolves.toBe(true);
        expect(context.selectCharacterById).not.toHaveBeenCalled();
        expect(context.printCharacters).toHaveBeenCalledWith(true);
    });

    test('Edit card for the current character opens the recovery editor without selecting again', async () => {
        const row = {};
        const shell = { openTab: jest.fn() };
        const selectCharacterById = jest.fn(async () => false);
        const source = script.match(/\$\(document\)\.on\('click', '\.character_select', (async function \(event\) \{[\s\S]*?^ {4}\})\);/m)?.[1];
        expect(source).toBeDefined();
        const handler = vm.runInNewContext(`(${source})`, {
            $: target => target === row ? { attr: () => '0' } : { closest: () => ({ length: 1, attr: () => 'edit-card' }) },
            this_chid: 0, selected_group: null, NeconyanShell: shell, selectCharacterById,
        });
        await handler.call(row, { target: {}, preventDefault() {}, stopImmediatePropagation() {} });
        expect(shell.openTab).toHaveBeenCalledWith('characters', 'editor');
        expect(selectCharacterById).not.toHaveBeenCalled();
    });

    for (const [name, generating] of [['', false], ['   ', false], ['Mira', true]]) {
        test(`invalid creation stays a draft: name=${name} generating=${generating}`, async () => {
            const context = vm.createContext({
                settingsReady: true, characterSaveRevision: 0, fav_ch_checked: false,
                is_group_generating: generating, is_send_press: false,
                FormData: class FormData extends Map {}, CustomEvent: class CustomEvent {},
                $: () => ({ html() {}, get() {}, attr: () => 'createcharacter', val: () => name }),
                setCharacterSaveStatus: jest.fn(), toastr: { error: jest.fn() }, t: strings => strings.join(''), fetch: jest.fn(),
            });
            loadFunctions(context, script, ['createOrEditCharacter']);
            await expect(context.createOrEditCharacter()).resolves.toBe(false);
            expect(context.setCharacterSaveStatus).toHaveBeenCalledWith('draft', 0);
            expect(context.setCharacterSaveStatus).not.toHaveBeenCalledWith('saving', 0);
            expect(context.fetch).not.toHaveBeenCalled();
        });
    }

    function groupContext() {
        const { context, status, timers } = saveContext();
        Object.assign(context, {
            groups: [{ id: 'a', name: 'First' }, { id: 'b', name: 'Second' }],
            formatLocaleSlots, uiText, openGroupId: 'a', groupSaveStates: new Map(), groupMetadataSaveQueue: Promise.resolve(), pendingGroupMetadataSaves: new Map(),
            GROUP_SAVE_STATUS_COPY: { draft: 'Draft, not saved', unsaved: 'Unsaved changes', saving: 'Saving...', saved: 'Saved', error: 'Could not save' },
            getRequestHeaders: () => ({}), getCharacters: jest.fn(), printCharacters: jest.fn(), fetch: jest.fn(async () => ({ ok: true })),
            debounce_timeout: { relaxed: 1 },
            structuredClone, groupReadEvidence: new WeakMap(), getCurrentUserHandle: () => 'alice', roleplayAccountStamp: () => ({ account: {} }),
            groupBackgroundState: new WeakMap(), queuedGroupMetadataById: new Map(),
            uuidv4: () => 'group-key', beginRoleplaySave: () => ({}), finishRoleplaySave: async () => {}, refreshCsrfToken: async () => {},
            fetchWithCsrfRetry: async (url, build) => context.fetch(url, await build()),
            sendRoleplaySave: async (_token, payload, send) => {
                const response = await send(JSON.stringify(payload), { owner: 'alice' });
                return { ok: response.ok, data: { roleplay: { source: {} } } };
            },
        });
        context.openingGroupChats = new Map();
        loadFunctions(context, groups, ['setGroupSaveStatus', 'markGroupSaveDirty', 'snapshotGroupMetadata', 'saveGroupDebounced', '_save', 'editGroup']);
        return { context, status, timers };
    }

    test('serialises group snapshots and does not let older saves report success', async () => {
        const { context, status } = groupContext();
        const first = deferred();
        const second = deferred();
        context.fetch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
        const older = context.editGroup('a', true, false);
        await tick();
        context.groups[0].name = 'Latest';
        const newer = context.editGroup('a', true, false);
        await tick();
        expect(context.fetch).toHaveBeenCalledTimes(1);
        expect(status.dataset.saveStatus).toBe('unsaved');
        first.resolve({ ok: true });
        await older;
        await tick();
        expect(context.fetch).toHaveBeenCalledTimes(2);
        expect(context.fetch.mock.calls.map(([, options]) => JSON.parse(options.body).name)).toEqual(['First', 'Latest']);
        expect(status.dataset.saveStatus).toBe('saving');
        second.resolve({ ok: true });
        await newer;
        expect(status.dataset.saveStatus).toBe('saved');
    });

    test('keeps debounced saves for separate groups and cancels an older timer before an immediate save', async () => {
        const { context, timers } = groupContext();
        await context.editGroup('a', false, false);
        await context.editGroup('b', false, false);
        expect(timers.size).toBe(2);
        context.groups[0].name = 'Latest';
        await context.editGroup('a', true, false);
        expect(timers.size).toBe(1);
        for (const [id, callback] of timers) { timers.delete(id); callback(); }
        await context.groupMetadataSaveQueue;
        expect(context.fetch.mock.calls.map(([, options]) => JSON.parse(options.body).name)).toEqual(['Latest', 'Second']);
    });

    test('a failed group save rejects its caller without blocking the next save', async () => {
        const { context } = groupContext();
        context.fetch.mockResolvedValueOnce({ ok: false });
        await expect(context.editGroup('a', true, false)).rejects.toThrow('Could not save group a');
        await expect(context.editGroup('a', true, false)).resolves.toBeUndefined();
        expect(context.fetch).toHaveBeenCalledTimes(2);
    });

    test('refreshes the library from local group state after saving', async () => {
        const { context } = groupContext();
        await context.editGroup('a', true);
        expect(context.printCharacters).toHaveBeenCalledTimes(1);
        expect(context.getCharacters).not.toHaveBeenCalled();
    });

    test('another group save does not invalidate the visible group save status', async () => {
        const { context, status } = groupContext();
        const first = deferred();
        context.fetch.mockReturnValueOnce(first.promise);
        const visible = context.editGroup('a', true, false);
        await tick();
        const background = context.editGroup('b', true, false);
        first.resolve({ ok: true });
        await Promise.all([visible, background]);
        expect(status.dataset.saveStatus).toBe('saved');
    });

    test('reopening a group during a save preserves Saving and reports a later failure', async () => {
        const { context, status } = groupContext();
        const controls = {};
        for (const method of ['empty', 'append', 'val', 'trigger', 'prop', 'attr', 'show', 'hide', 'find', 'text', 'addClass', 'removeClass', 'toggleClass', 'css', 'toggle', 'children']) {
            controls[method] = () => controls;
        }
        Object.assign(context, {
            $: () => controls,
            group_activation_strategy: { NATURAL: 0, DIRECTOR: 4 }, group_generation_mode: { SWAP: 0 }, syncGroupDirectorProfileBlock() {},
            ensureGroupEditorLayout() {}, setMenuType() {}, getGroupAvatar() {}, applyTagsOnGroupSelect() {},
            printGroupCandidates() {}, printGroupMembers() {}, toggleHiddenControls() {}, isValidImageUrl() {},
            isExternalMediaAllowed() {}, updateFavButtonState() {}, updateGroupSpeakerControls() {},
            syncGroupListRotateBlock() {}, isListRotateEnabled: group => group?.list_rotate === true,
            syncGroupGreetingMode() {}, getGroupGreetingMode: () => 'member', selectGroupEditorTab() {}, groupEditorTab: 'cast', syncGroupReplyOrderCards() {},
            isHearReplyTargetEnabled: group => group?.hear_reply_target !== false,
            getGroupActivationStrategy: group => Number(group?.activation_strategy ?? 4),
            CSS: { supports: () => true }, eventSource: { emit() {} }, t: strings => strings.join(''),
        });
        loadFunctions(context, groups, ['select_group_chats']);
        const pending = deferred();
        context.fetch.mockReturnValueOnce(pending.promise);
        const save = context.editGroup('a', true, false);
        await tick();
        context.select_group_chats('b', true);
        context.select_group_chats('a', true);
        expect(status.dataset.saveStatus).toBe('saving');
        pending.resolve({ ok: false });
        await expect(save).rejects.toThrow('Could not save group a');
        expect(status.dataset.saveStatus).toBe('error');
        context.select_group_chats('b', true);
        context.select_group_chats('a', true);
        expect(status.dataset.saveStatus).toBe('error');
        const drawer = new context.HTMLElement();
        const header = Object.assign(new context.HTMLElement(), { closest: () => drawer });
        context.document.getElementById = id => id === 'groupAddMemberListToggle' ? header : status;
        context.toggleDrawer = jest.fn();
        context.select_group_chats(null, true);
        expect(context.toggleDrawer).toHaveBeenCalledWith(drawer, true);
        expect(status.dataset.saveStatus).toBe('draft');
    });

    test('new groups leave first-chat creation to the existing first-open path', async () => {
        const request = jest.fn(async () => ({ ok: true, json: async () => ({ id: 'new-group' }) }));
        const context = vm.createContext({
            $: selector => {
                const control = { val: () => selector === '#rm_group_chat_name' ? 'New group' : '0', prop: () => false, attr: () => '', find: () => control };
                return control;
            },
            newGroupMembers: ['mira.png'], characters: [{ avatar: 'mira.png', name: 'Mira' }], onlyUnique: () => true,
            findGroupByMembers: () => null, isValidImageUrl: () => false, default_avatar: 'default.png',
            getGroupDirectorTimeoutSeconds: () => 30,
            getGroupTalkBurstCount: () => 3,
            getGroupActivationStrategy: group => Number(group?.activation_strategy ?? 4),
            group_activation_strategy: { NATURAL: 0 }, group_generation_mode: { SWAP: 0 }, hideMutedSprites: false,
            GROUP_MEMBER_MODELS_KEY: 'member_models', GROUP_MEMBER_PROFILES_KEY: 'member_profiles', fav_grp_checked: false, getRequestHeaders: () => ({}), fetch: request,
            createTagMapFromList() {}, getCharacters: async () => {}, select_rm_info() {},
            uuidv4: () => 'key', sendRoleplayLifecycle: (_url, body, _key, send) => send(JSON.stringify(body)),
        });
        loadFunctions(context, groups, ['createGroup']);
        await expect(context.createGroup()).resolves.toBe(true);
        const payload = JSON.parse(request.mock.calls[0][1].body);
        expect(payload.chat_id).toBe('');
        expect(payload.chats).toEqual([]);
        expect(payload.members).toEqual(['mira.png']);
    });
});

describe('Neconyan character and group workflows', () => {
    test('keeps the editor form contract while exposing named sections and a persistent save bar', () => {
        expect(html).toContain('id="form_create"');
        expect(html).toContain('id="create_button_label"');
        expect(html).toContain('id="rm_button_back"');
        expect(html).toContain('id="sb_character_commit_bar"');
        expect(html).toContain('data-i18n="Basics"');
        expect(html).toContain('data-i18n="Definition"');
        expect(html).toContain('data-i18n="Advanced"');
        expect(tabs).toContain('function ensureCharacterEditorLayout()');
        expect(tabs).toContain('advanced.prepend(promptOverrides);');
        expect(tabs).toContain('commitActions.append(createButton);');
    });

    test('renders deterministic empty states and explicit entity actions', () => {
        expect(script).toContain('t`No characters yet`');
        expect(script).toContain('t`No groups yet`');
        expect(script).toContain('t`No matches`');
        expect(script).toContain('img/neconyan/curious-search.webp');
        expect(script).toContain('img/neconyan/cozy-library.webp');
        expect(emptyBlock).toContain('src="{{illustration}}"');
        expect(emptyBlock).toContain('data-empty-action="create-character"');
        expect(emptyBlock).toContain('data-empty-action="clear-search"');
        expect(html).toContain('data-entity-action="open-chat"');
        expect(html).toContain('data-entity-action="edit-card"');
        expect(html).toContain('data-entity-action="edit-group"');
        expect(script).toContain('globalThis.NeconyanShell?.closeWorkspace?.();');
        expect(script).toContain('globalThis.NeconyanShell?.openTab?.(\'characters\', \'editor\');');
    });

    test('guards group creation from the member array and returns to the groups library', () => {
        expect(groups).toContain('if (members.length === 0)');
        expect(groups).toContain('Add at least one character before creating a group.');
        expect(groups).toContain('globalThis.NeconyanShell?.openTab?.(\'characters\', \'groups\');');
        // Both member lists sit in one grid inside the editor's Cast tab.
        const castPanel = html.slice(html.indexOf('<section id="rm_group_panel_cast"'), html.indexOf('<section id="rm_group_panel_turns"'));
        expect(castPanel).toContain('<div class="sb-group-members-grid">');
        expect(castPanel.indexOf('id="groupCurrentMemberListToggle"')).toBeLessThan(castPanel.indexOf('id="groupAddMemberListToggle"'));
        expect(html).toContain('id="sb_group_commit_bar"');
    });

    test('gates stale character saves and hides one page of pagination', () => {
        expect(script).toContain('let characterSaveRevision = 0;');
        expect(script).toContain('if (revision !== characterSaveRevision)');
        expect(script).toContain('clearTimeout(pendingCharacterSaveTimer);');
        expect(script).toContain('paginationNav.hidden = entities.length <= pageSize;');
        expect(groups).toContain('const groupSaveStates = new Map();');
        expect(groups).toContain('if (revision !== (state?.revision ?? 0))');
    });

    test('keeps primary library actions and member controls touch safe', () => {
        expect(tabs).toContain('sb-character-library-primary-actions');
        expect(tabs).toContain('sb-character-library-secondary-actions');
        expect(styles).toContain('min-height: 44px;');
        // Two columns only when both member lists fit, so a pinned panel and a phone stack them.
        expect(styles).toContain('.sb-group-members-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));');
        expect(styles).not.toContain('.sb-group-members-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }');
    });

    test('keeps the Import tab and empty-list import action visible on desktop', () => {
        expect(html).toContain('id="sb_character_tab_import"');
        expect(tabs).toContain('importTab.addEventListener(\'click\', () => openCharacterImportTab());');
        expect(styles).not.toMatch(/#sb_character_tab_import\s*[,{]/);
        expect(styles).not.toMatch(/\[data-empty-action='import-character'\]\s*\{\s*display:\s*none/);
    });
});
