import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const worldInfoSource = readFileSync(new URL('../public/scripts/world-info.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const worldInfoCss = readFileSync(new URL('../public/css/world-info.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function extractFunction(source, name) {
    const match = source.match(new RegExp(`^(?:export )?((?:async )?function ${name}\\([\\s\\S]*?^})`, 'm'));
    if (!match) {
        throw new Error(`Could not find ${name}`);
    }
    return match[1];
}

class MockElement {
    constructor({ classes = [], gridTemplateColumns = '540px 520px', clientHeight = 700, scroller = null } = {}) {
        this._classes = new Set(classes);
        this._gridTemplateColumns = gridTemplateColumns;
        this.clientHeight = clientHeight;
        this._scroller = scroller;
        this.scrollIntoView = jest.fn();
        this.classList = {
            contains: name => this._classes.has(name),
            add: name => this._classes.add(name),
            remove: name => this._classes.delete(name),
        };
        const properties = new Map();
        this.style = {
            setProperty: (key, value) => properties.set(key, String(value)),
            removeProperty: key => properties.delete(key),
            getPropertyValue: key => properties.get(key) ?? '',
        };
    }

    closest(selector) {
        if (selector.includes('.scrollableInner')) {
            return this._scroller;
        }
        return null;
    }
}

function createSelectionContext({
    desktopSplit = true,
    gridTemplateColumns = '540px 520px',
    workspaceClasses = [],
    paneClasses = [],
    entries = { 0: { uid: 0, comment: 'Entry 0' }, 5: { uid: 5, comment: 'Entry 5' }, 20: { uid: 20, comment: 'Entry 20' } },
    mountedUids = [0, 5, 20],
    hiddenUids = [],
    initiallySelectedUid = null,
} = {}) {
    const workspaceEl = new MockElement({ classes: workspaceClasses, gridTemplateColumns });
    const paneEl = new MockElement({ classes: paneClasses });
    const entryElements = new Map();
    for (const uid of mountedUids) {
        const classes = ['world_entry'];
        if (uid === initiallySelectedUid) classes.push('world_entry_selected');
        if (hiddenUids.includes(uid)) classes.push('neco-entry-folder-hidden');
        entryElements.set(uid, new MockElement({ classes }));
    }

    const wrapElement = el => ({
        0: el,
        length: el ? 1 : 0,
        hasClass: cls => Boolean(el?._classes.has(cls)),
        addClass: cls => { el?._classes.add(cls); return wrapElement(el); },
        removeClass: cls => { el?._classes.delete(cls); return wrapElement(el); },
        toggleClass: (cls, force) => {
            if (!el) return wrapElement(el);
            const active = force === undefined ? !el._classes.has(cls) : Boolean(force);
            if (active) el._classes.add(cls); else el._classes.delete(cls);
            return wrapElement(el);
        },
    });

    const hostChildren = initiallySelectedUid !== null ? [{}] : [];
    let hostScrollTopValue = 120;
    const host = {
        0: {},
        length: 1,
        children: () => ({
            length: hostChildren.length,
            0: hostChildren[0],
        }),
        scrollTop: value => {
            if (value === undefined) return hostScrollTopValue;
            hostScrollTopValue = value;
            return host;
        },
    };

    const workspace = wrapElement(workspaceEl);
    const pane = wrapElement(paneEl);
    const worldEntriesList = {
        0: {},
        length: 1,
        append: jest.fn(),
        off: () => worldEntriesList,
        on: () => worldEntriesList,
        sortable: arg => arg === 'instance' ? undefined : worldEntriesList,
        find: selector => {
            if (selector === '.world_entry.world_entry_selected') {
                const matched = [...entryElements.values()].filter(el => el._classes.has('world_entry_selected'));
                const listObj = {
                    length: matched.length,
                    not: exclude => {
                        const excludeEl = exclude?.[0];
                        const remaining = matched.filter(el => el !== excludeEl);
                        return {
                            removeClass: cls => {
                                remaining.forEach(el => el._classes.delete(cls));
                                return listObj;
                            },
                        };
                    },
                    removeClass: cls => {
                        matched.forEach(el => el._classes.delete(cls));
                        return listObj;
                    },
                };
                return listObj;
            }
            const uidMatch = selector.match(/^\.world_entry\[uid="([^"]+)"\]$/);
            if (uidMatch) {
                const el = entryElements.get(Number(uidMatch[1])) ?? null;
                return wrapElement(el);
            }
            return wrapElement(null);
        },
    };

    const pager = {
        prop: () => pager,
        pagination: jest.fn(options => {
            options.callback?.(options.dataSource ?? []);
            return pager;
        }),
        find: () => ({}),
    };
    const noopControl = {
        length: 0,
        prop: () => noopControl,
        off: () => noopControl,
        on: () => noopControl,
        html: () => noopControl,
        text: () => noopControl,
        val: () => '',
        find: () => noopControl,
        toggle: () => noopControl,
        attr: () => noopControl,
        data: () => undefined,
        each: () => noopControl,
        removeClass: () => noopControl,
    };

    const renderCalls = [];
    const clearEntryListCalls = [];
    const clearDesktopCalls = [];
    const popoutCalls = [];
    const updateEditor = jest.fn(async () => {});
    const flashHighlight = jest.fn();

    const context = vm.createContext({
        Element: MockElement,
        HTMLElement: MockElement,
        ResizeObserver: undefined,
        document: { getElementById: () => null },
        getComputedStyle: el => ({ gridTemplateColumns: el._gridTemplateColumns }),
        lodash: { isPlainObject: val => Boolean(val) && typeof val === 'object' && !Array.isArray(val) },
        navigation_option: { none: -2000, previous: -1000 },
        PAGINATION_TEMPLATE: '',
        accountStorage: { getItem: () => null, setItem: () => {} },
        worldInfoEditor: { name: 'Book', data: { entries } },
        worldInfoDataSnapshots: new WeakMap(),
        desktopSelectedWorldInfoUid: initiallySelectedUid,
        worldInfoStickyScrollerObserver: null,
        observedWorldInfoStickyScroller: null,
        entryFolderUI: null,
        worldInfoFilter: { applyFilters: list => list },
        filterWorldInfoEntriesByView: list => list,
        sortWorldInfoEntries: list => list,
        hasEditableWorldInfoId: () => true,
        addMissingWorldInfoFields: list => list,
        updateWorldEntryKeyOptionsCache: () => {},
        verifyWorldInfoSearchSortRule: () => {},
        getSortableDelay: () => 0,
        createEntryFolderUI: () => null,
        buildWorldEntry: (_name, _data, entry, opts) => {
            if (opts?.isDesktopSplit && opts?.selectedUid === Number(entry.uid)) {
                hostChildren.push({ uid: entry.uid });
            }
            return { find: () => noopControl };
        },
        isWorldInfoDesktopSplitLayout: () => desktopSplit,
        getWorldInfoDesktopEditorElements: () => ({ workspace, pane, host }),
        syncWorldInfoDesktopEditorPopout: () => {},
        setWorldInfoDesktopEditorPopout: enabled => { popoutCalls.push(enabled); },
        clearWorldInfoDesktopEditor: () => { clearDesktopCalls.push(true); hostChildren.length = 0; },
        clearEntryList: list => {
            clearEntryListCalls.push(list);
            if (list === host) hostChildren.length = 0;
        },
        renderWorldInfoEntryEditor: (name, data, entry, targetOutlet, options) => {
            renderCalls.push({ name, uid: entry.uid, targetOutlet, options });
            hostChildren.push({ uid: entry.uid });
        },
        updateWorldInfoWorkspaceState: () => {},
        updateWorldInfoResultsSummary: () => {},
        flashHighlight,
        updateEditor,
        $: selector => {
            if (selector === '#world_popup_entries_list') return worldEntriesList;
            if (selector === '#world_info_pagination') return pager;
            return noopControl;
        },
    });

    vm.runInContext(extractFunction(worldInfoSource, 'syncWorldInfoStickyEditorHeight'), context);
    vm.runInContext(extractFunction(worldInfoSource, 'isWorldInfoDesktopEditorStacked'), context);
    vm.runInContext(extractFunction(worldInfoSource, 'selectDesktopWorldInfoEntryInPlace'), context);
    vm.runInContext(extractFunction(worldInfoSource, 'selectWorldInfoEntry'), context);
    vm.runInContext(extractFunction(worldInfoSource, 'displayWorldEntries'), context);

    return {
        context,
        workspaceEl,
        paneEl,
        entryElements,
        host,
        getHostScrollTop: () => hostScrollTopValue,
        renderCalls,
        clearEntryListCalls,
        clearDesktopCalls,
        popoutCalls,
        updateEditor,
        flashHighlight,
    };
}

describe('World Info entry selection and sticky scroll behaviour', () => {
    test('isWorldInfoDesktopEditorStacked classifies 2-column, stacked, Focus, and Popout layouts accurately', () => {
        const { context } = createSelectionContext();

        expect(context.isWorldInfoDesktopEditorStacked(new MockElement({ gridTemplateColumns: '540px 520px' }))).toBe(false);
        expect(context.isWorldInfoDesktopEditorStacked(new MockElement({ gridTemplateColumns: 'minmax(0px, 1fr) minmax(0px, 1fr)' }))).toBe(false);
        expect(context.isWorldInfoDesktopEditorStacked(new MockElement({ gridTemplateColumns: 'repeat(2, minmax(0px, 1fr))' }))).toBe(false);
        expect(context.isWorldInfoDesktopEditorStacked(new MockElement({ gridTemplateColumns: '' }))).toBe(false);
        expect(context.isWorldInfoDesktopEditorStacked(new MockElement({ gridTemplateColumns: 'none' }))).toBe(false);
        expect(context.isWorldInfoDesktopEditorStacked(new MockElement({
            classes: ['neco-lore-focus'],
            gridTemplateColumns: '540px 520px',
        }))).toBe(false);
        expect(context.isWorldInfoDesktopEditorStacked(new MockElement({
            classes: ['world_popup_editor_popout'],
            gridTemplateColumns: '480px',
        }))).toBe(false);

        expect(context.isWorldInfoDesktopEditorStacked(new MockElement({ gridTemplateColumns: '480px' }))).toBe(true);
        expect(context.isWorldInfoDesktopEditorStacked(new MockElement({ gridTemplateColumns: 'minmax(0px, 1fr)' }))).toBe(true);
        expect(context.isWorldInfoDesktopEditorStacked(new MockElement({
            classes: ['neco-lore-focus', 'world_popup_has_selection'],
            gridTemplateColumns: '540px 520px',
        }))).toBe(true);
    });

    test('selectDesktopWorldInfoEntryInPlace switches entries in-place without calling updateEditor', () => {
        const state = createSelectionContext({ initiallySelectedUid: 0 });

        expect(state.context.selectDesktopWorldInfoEntryInPlace(20)).toBe(true);
        expect(state.context.desktopSelectedWorldInfoUid).toBe(20);
        expect(state.entryElements.get(0)._classes.has('world_entry_selected')).toBe(false);
        expect(state.entryElements.get(20)._classes.has('world_entry_selected')).toBe(true);
        expect(state.renderCalls).toHaveLength(1);
        expect(state.renderCalls[0]).toMatchObject({ name: 'Book', uid: 20, options: { desktop: true } });
        expect(state.getHostScrollTop()).toBe(0);
        expect(state.updateEditor).not.toHaveBeenCalled();
        expect(state.entryElements.get(20).scrollIntoView).not.toHaveBeenCalled();
        expect(state.paneEl.scrollIntoView).not.toHaveBeenCalled();
    });

    test('selectDesktopWorldInfoEntryInPlace rejects blank or non-numeric UIDs without coercing to 0', () => {
        const state = createSelectionContext();

        for (const badUid of ['', '   ', undefined, false, Number.NaN]) {
            expect(state.context.selectDesktopWorldInfoEntryInPlace(badUid)).toBe(false);
        }
        expect(state.renderCalls).toHaveLength(0);
        expect(state.context.desktopSelectedWorldInfoUid).toBeNull();
    });

    test('re-clicking the already-selected entry skips re-render unless force: true is passed', () => {
        const state = createSelectionContext({ initiallySelectedUid: 5 });

        expect(state.context.selectDesktopWorldInfoEntryInPlace(5)).toBe(true);
        expect(state.renderCalls).toHaveLength(0);

        expect(state.context.selectDesktopWorldInfoEntryInPlace(5, { force: true })).toBe(true);
        expect(state.renderCalls).toHaveLength(1);
        expect(state.renderCalls[0].uid).toBe(5);
    });

    test('scrollList: true scrolls entry into view in both 2-column mode and Popout mode, while default does not', () => {
        const docked = createSelectionContext({ gridTemplateColumns: '540px 520px' });
        expect(docked.context.selectDesktopWorldInfoEntryInPlace(0)).toBe(true);
        expect(docked.entryElements.get(0).scrollIntoView).not.toHaveBeenCalled();
        expect(docked.context.selectDesktopWorldInfoEntryInPlace(20, { scrollList: true })).toBe(true);
        expect(docked.entryElements.get(20).scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });

        const popout = createSelectionContext({
            workspaceClasses: ['world_popup_editor_popout'],
            paneClasses: ['world_popup_editor_pane_popout'],
            gridTemplateColumns: '480px',
        });
        expect(popout.context.selectDesktopWorldInfoEntryInPlace(0, { scrollList: true })).toBe(true);
        expect(popout.entryElements.get(0).scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
        expect(popout.paneEl.scrollIntoView).not.toHaveBeenCalled();
    });

    test('selectWorldInfoEntry falls back to updateEditor for off-page or collapsed-folder entries', () => {
        const unmounted = createSelectionContext({
            entries: { 0: { uid: 0 }, 15: { uid: 15 } },
            mountedUids: [0],
        });
        unmounted.context.selectWorldInfoEntry(15, { scrollList: true });
        expect(unmounted.updateEditor).toHaveBeenCalledWith(15, false);

        const hidden = createSelectionContext({ hiddenUids: [20] });
        hidden.context.selectWorldInfoEntry(20, { scrollList: true });
        expect(hidden.updateEditor).toHaveBeenCalledWith(20, false);
    });

    test('selectDesktopWorldInfoEntryInPlace(null) clears selection and popout without calling updateEditor', () => {
        const state = createSelectionContext({ initiallySelectedUid: 20 });

        expect(state.context.selectDesktopWorldInfoEntryInPlace(null)).toBe(true);
        expect(state.context.desktopSelectedWorldInfoUid).toBeNull();
        expect(state.popoutCalls).toEqual([false]);
        expect(state.clearDesktopCalls).toHaveLength(1);
        expect(state.entryElements.get(20)._classes.has('world_entry_selected')).toBe(false);
        expect(state.updateEditor).not.toHaveBeenCalled();
    });

    test('syncWorldInfoStickyEditorHeight disconnects its observer and clears the property when no scroller ancestor exists', () => {
        const scroller = new MockElement({ clientHeight: 816 });
        let worldInfo = new MockElement({ scroller });
        const workspace = new MockElement();
        const disconnect = jest.fn();
        const observe = jest.fn();
        class FakeResizeObserver {
            observe(target) { observe(target); }
            disconnect() { disconnect(); }
        }

        const context = vm.createContext({
            HTMLElement: MockElement,
            ResizeObserver: FakeResizeObserver,
            worldInfoStickyScrollerObserver: null,
            observedWorldInfoStickyScroller: null,
            document: {
                getElementById: id => id === 'WorldInfo' ? worldInfo : id === 'world_popup_workspace' ? workspace : null,
            },
        });
        vm.runInContext(extractFunction(worldInfoSource, 'syncWorldInfoStickyEditorHeight'), context);

        context.syncWorldInfoStickyEditorHeight();
        expect(workspace.style.getPropertyValue('--sb-world-info-sticky-max-height')).toBe('800px');
        expect(observe).toHaveBeenCalledWith(scroller);

        worldInfo = new MockElement({ scroller: null });
        context.syncWorldInfoStickyEditorHeight();
        expect(disconnect).toHaveBeenCalledTimes(1);
        expect(context.worldInfoStickyScrollerObserver).toBeNull();
        expect(context.observedWorldInfoStickyScroller).toBeNull();
        expect(workspace.style.getPropertyValue('--sb-world-info-sticky-max-height')).toBe('');
    });

    test('displayWorldEntries scrolls element[0] in 2-column split and desktopEditorPane[0] when stacked', async () => {
        const twoColumn = createSelectionContext({ gridTemplateColumns: '540px 520px' });
        await twoColumn.context.displayWorldEntries('Book', { entries: { 5: { uid: 5, key: [], keysecondary: [] } } }, 5, false);
        expect(twoColumn.entryElements.get(5).scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
        expect(twoColumn.paneEl.scrollIntoView).not.toHaveBeenCalled();

        const stacked = createSelectionContext({
            workspaceClasses: ['neco-lore-focus', 'world_popup_has_selection'],
            gridTemplateColumns: '540px 520px',
        });
        await stacked.context.displayWorldEntries('Book', { entries: { 5: { uid: 5, key: [], keysecondary: [] } } }, 5, false);
        expect(stacked.paneEl.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
        expect(stacked.entryElements.get(5).scrollIntoView).not.toHaveBeenCalled();
    });

    test('source contracts keep uid data, switch_input_type_icon initializer/cache refresh, and live keyword sync intact', () => {
        const renderEditorFn = extractFunction(worldInfoSource, 'renderWorldInfoEntryEditor');
        expect(renderEditorFn).toMatch(/\$\('<div class="world_entry world_entry_editor_surface"><\/div>'\)\.attr\('uid', entry\.uid\)\.data\('uid', entry\.uid\)/);
        expect(renderEditorFn).toMatch(/\.switch_input_type_icon'\)\.on\('click',[\s\S]*updateWorldEntryKeyOptionsCache\(keys,\s*\{\s*reset:\s*true\s*\}\)[\s\S]*selectDesktopWorldInfoEntryInPlace\(uid,\s*\{\s*force:\s*true\s*\}\)[\s\S]*\}\)\.each\(\(_, icon\) => \{/);

        const keysHelperFn = extractFunction(worldInfoSource, 'enableKeysInputHelper');
        expect(keysHelperFn).toContain('$(\'#world_popup_entries_list\').find(`.world_entry[uid="${uid}"] textarea[name="comment"]`)');
        expect(keysHelperFn).toContain('setWorldInfoDesktopEditorMeta(data.entries[uid])');
    });

    test('CSS contracts prevent tab/header flex squash, allow sticky inside #world_popup, and bound min-height', () => {
        expect(worldInfoCss).toMatch(/\.neco-lore-entry-tabs\s*\{[^}]*flex:\s*0 0 auto;/);
        expect(worldInfoCss).toMatch(/#world_popup_editor_header\s*\{[^}]*flex:\s*0 0 auto;/);
        expect(worldInfoCss).toMatch(/#WorldInfo\.sb-shell-embedded-content #world_popup\s*\{[^}]*overflow:\s*visible;/);
        expect(worldInfoCss).toMatch(/#WorldInfo\.sb-shell-embedded-content #world_popup_workspace:not\(\.neco-lore-focus\.world_popup_has_selection\):not\(\.world_popup_editor_popout\) > #world_popup_editor_pane:not\(\.world_popup_editor_pane_popout\)\s*\{[^}]*position:\s*sticky;[^}]*min-height:\s*min\(clamp\(360px, 58vh, 820px\), var\(--sb-world-info-sticky-limit\)\);[^}]*max-height:\s*var\(--sb-world-info-sticky-limit\);/);
        expect(worldInfoCss).not.toMatch(/^\s*\/\//m);
    });
});
