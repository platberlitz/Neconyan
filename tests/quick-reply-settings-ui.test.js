import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

await jest.unstable_mockModule('../public/script.js', () => ({
    getRequestHeaders: jest.fn(() => ({})),
    substituteParams: value => value,
}));

await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    getCurrentLocale: () => 'en',
    localizeMessage: text => text,
    t: (strings, ...values) => strings.reduce((text, part, index) => text + values[index - 1] + part),
    translate: text => text,
}));

await jest.unstable_mockModule('../public/scripts/popup.js', () => ({
    Popup: { show: { confirm: jest.fn(), input: jest.fn() } },
    POPUP_RESULT: { AFFIRMATIVE: 1 },
    POPUP_TYPE: { CONFIRM: 1 },
}));

await jest.unstable_mockModule('../public/scripts/slash-commands.js', () => ({
    executeSlashCommandsOnChatInput: jest.fn(),
    executeSlashCommandsWithOptions: jest.fn(),
}));

await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandScope.js', () => ({
    SlashCommandScope: class SlashCommandScope {},
}));

await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandParser.js', () => ({
    SlashCommandParser: class SlashCommandParser {
        parse() {
            return {
                execute: jest.fn(async () => ({ pipe: undefined })),
                scope: { setMacro: jest.fn() },
            };
        }
    },
}));

await jest.unstable_mockModule('../public/scripts/utils.js', () => ({
    debounceAsync: jest.fn(fn => fn),
    escapeHtml: str => String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;'),
    getSortableDelay: jest.fn(() => 0),
}));

await jest.unstable_mockModule('../public/scripts/extensions/quick-reply/src/QuickReply.js', () => ({
    QuickReply: class QuickReply {
        static from(props) {
            return Object.assign(new this(), props);
        }

        renderSettings() {
            return {};
        }
    },
}));

await jest.unstable_mockModule('../public/scripts/extensions/quick-reply/src/QuickReplySettings.js', () => ({
    QuickReplySettings: class QuickReplySettings {},
}));

const { Popup } = await import('../public/scripts/popup.js');
const { debounceAsync } = await import('../public/scripts/utils.js');
const { SettingsUi } = await import('../public/scripts/extensions/quick-reply/src/ui/SettingsUi.js');
const { QuickReplySet } = await import('../public/scripts/extensions/quick-reply/src/QuickReplySet.js');
const { getUniqueQuickReplySetsByName } = await import('../public/scripts/extensions/quick-reply/src/quick-reply-set-list.js');

function createLink(name) {
    return { set: { name } };
}

describe('Quick Reply settings deletion', () => {
    test('purges matching links by normalized set name across every active scope', async () => {
        const settings = {
            config: {
                setList: [
                    createLink('Memory Sharding'),
                    createLink(' memory sharding '),
                    createLink('Global Other'),
                ],
            },
            chatConfig: {
                setList: [
                    createLink('MEMORY SHARDING'),
                    createLink('Chat Other'),
                ],
            },
            charConfig: {
                setList: [
                    createLink('Memory Sharding'),
                    createLink('Character Other'),
                ],
            },
            save: jest.fn(),
        };
        const deletedSet = {
            name: 'Memory Sharding',
            delete: jest.fn(async () => true),
        };

        const ui = new SettingsUi(settings);
        await ui.doDeleteQrSet(deletedSet);

        expect(deletedSet.delete).toHaveBeenCalledTimes(1);
        expect(settings.config.setList).toEqual([createLink('Global Other')]);
        expect(settings.chatConfig.setList).toEqual([createLink('Chat Other')]);
        expect(settings.charConfig.setList).toEqual([createLink('Character Other')]);
        expect(settings.save).toHaveBeenCalledTimes(1);
    });

    test('keeps active links when set deletion fails', async () => {
        const settings = {
            config: {
                setList: [
                    createLink('Memory Sharding'),
                    createLink('Global Other'),
                ],
            },
            chatConfig: {
                setList: [
                    createLink('Memory Sharding'),
                    createLink('Chat Other'),
                ],
            },
            charConfig: {
                setList: [
                    createLink('Memory Sharding'),
                    createLink('Character Other'),
                ],
            },
            save: jest.fn(),
        };
        const deletedSet = {
            name: 'Memory Sharding',
            delete: jest.fn(async () => false),
        };

        const ui = new SettingsUi(settings);
        await expect(ui.doDeleteQrSet(deletedSet)).resolves.toBe(false);

        expect(deletedSet.delete).toHaveBeenCalledTimes(1);
        expect(settings.config.setList).toEqual([createLink('Memory Sharding'), createLink('Global Other')]);
        expect(settings.chatConfig.setList).toEqual([createLink('Memory Sharding'), createLink('Chat Other')]);
        expect(settings.charConfig.setList).toEqual([createLink('Memory Sharding'), createLink('Character Other')]);
        expect(settings.save).not.toHaveBeenCalled();
    });
});

describe('Quick Reply set names in questions', () => {
    const name = '<img src="x"> & \'Co\'';
    const escapedName = '&lt;img src=&quot;x&quot;&gt; &amp; &#39;Co&#39;';

    test('escapes the name before asking to delete or replace a set', async () => {
        const qrs = { name };
        QuickReplySet.list.push(qrs);
        Popup.show.confirm.mockReset().mockResolvedValue(false);
        Popup.show.input.mockReset().mockResolvedValue(name);
        try {
            const ui = new SettingsUi({});
            ui.currentQrSet = qrs;
            await ui.deleteQrSet();
            await ui.addQrSet();

            const questions = Popup.show.confirm.mock.calls.map(call => call[1]);
            expect(questions).toHaveLength(2);
            for (const question of questions) {
                expect(question).toContain(`"${escapedName}"`);
                expect(question).not.toContain('<img');
            }
            expect(qrs.name).toBe(name);
        } finally {
            QuickReplySet.list.splice(QuickReplySet.list.indexOf(qrs), 1);
        }
    });
});

describe('Quick Reply builder set guards', () => {
    function createGuardedSet(name, options) {
        return { name, disableSend: false, injectInput: false, addQuickReply: jest.fn(), save: jest.fn(), ...options };
    }

    test.each([
        ['disableSend', 'only puts text in the message box'],
        ['injectInput', 'adds what you typed to every button'],
    ])('refuses command-style buttons in a set with %s on', async (option, warning) => {
        const qrs = createGuardedSet(`Guarded ${option}`, { [option]: true });
        QuickReplySet.list.push(qrs);
        global.toastr = { warning: jest.fn(), success: jest.fn() };
        try {
            const ui = new SettingsUi({});
            for (const mode of ['box', 'direct', 'ask', 'command']) {
                await expect(ui.addBuiltQuickReply({ label: 'Go', mode, text: 'x', setName: qrs.name })).resolves.toBe(false);
            }
            expect(qrs.addQuickReply).not.toHaveBeenCalled();
            expect(global.toastr.warning).toHaveBeenCalledTimes(4);
            expect(global.toastr.warning.mock.calls[0][0]).toContain(warning);
        } finally {
            QuickReplySet.list.splice(QuickReplySet.list.indexOf(qrs), 1);
            delete global.toastr;
        }
    });
});

describe('Quick Reply set rename', () => {
    function createOptionsCollection(items) {
        return {
            length: items.length,
            [Symbol.iterator]: () => items[Symbol.iterator](),
        };
    }

    beforeEach(() => {
        Popup.show.input.mockReset();
    });

    test('updates dropdown option when old name contains quotes, backslashes, or selector characters', async () => {
        const oldName = 'Quote "and" \\ [bracket]';
        const newName = 'Renamed "set" \\ [ok]';
        const currentQrSet = { name: oldName, save: jest.fn(async () => {}) };
        QuickReplySet.list.push(currentQrSet);
        Popup.show.input.mockResolvedValue(newName);

        const settings = {
            config: { setList: [createLink(oldName), createLink('Global Other')] },
            chatConfig: { setList: [createLink(oldName), createLink('Chat Other')] },
            charConfig: { setList: [createLink(oldName), createLink('Character Other')] },
            save: jest.fn(),
        };

        const optionItems = [
            { value: oldName, textContent: oldName },
            { value: 'Other Set', textContent: 'Other Set' },
        ];
        const currentSet = {
            options: createOptionsCollection(optionItems),
            value: oldName,
            querySelector: jest.fn(() => {
                throw new SyntaxError('Unescaped selector should not be called');
            }),
        };

        const ui = new SettingsUi(settings);
        ui.currentQrSet = currentQrSet;
        ui.currentSet = currentSet;
        ui.onQrSetChange = jest.fn();
        ui.prepareGlobalSetList = jest.fn();
        ui.prepareChatSetList = jest.fn();
        ui.prepareCharacterSetList = jest.fn();

        const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
        try {
            await expect(ui.renameQrSet()).resolves.toBeUndefined();

            expect(currentSet.querySelector).not.toHaveBeenCalled();
            expect(optionItems[0]).toEqual({ value: newName, textContent: newName });
            expect(optionItems[1]).toEqual({ value: 'Other Set', textContent: 'Other Set' });
            expect(currentSet.value).toBe(newName);
            expect(currentQrSet.name).toBe(newName);
            expect(currentQrSet.save).toHaveBeenCalledTimes(1);
            expect(settings.save).toHaveBeenCalledTimes(1);
            expect(settings.config.setList).toEqual([createLink(newName), createLink('Global Other')]);
            expect(settings.chatConfig.setList).toEqual([createLink(newName), createLink('Chat Other')]);
            expect(settings.charConfig.setList).toEqual([createLink(newName), createLink('Character Other')]);
            expect(ui.onQrSetChange).toHaveBeenCalledTimes(1);
            expect(ui.prepareGlobalSetList).toHaveBeenCalledTimes(1);
            expect(ui.prepareChatSetList).toHaveBeenCalledTimes(1);
            expect(ui.prepareCharacterSetList).toHaveBeenCalledTimes(1);
        } finally {
            infoSpy.mockRestore();
            QuickReplySet.list.splice(QuickReplySet.list.indexOf(currentQrSet), 1);
        }
    });

    test('completes rename and list refreshes when matching option is absent', async () => {
        const oldName = 'Quote "and" \\ [bracket]';
        const newName = 'Renamed "set" \\ [ok]';
        const currentQrSet = { name: oldName, save: jest.fn(async () => {}) };
        QuickReplySet.list.push(currentQrSet);
        Popup.show.input.mockResolvedValue(newName);

        const settings = {
            config: { setList: [createLink(oldName)] },
            chatConfig: { setList: [] },
            charConfig: { setList: [] },
            save: jest.fn(),
        };

        const optionItems = [{ value: 'Other Set', textContent: 'Other Set' }];
        const currentSet = {
            options: createOptionsCollection(optionItems),
            value: oldName,
            querySelector: jest.fn(() => {
                throw new SyntaxError('Unescaped selector should not be called');
            }),
        };

        const ui = new SettingsUi(settings);
        ui.currentQrSet = currentQrSet;
        ui.currentSet = currentSet;
        ui.onQrSetChange = jest.fn();
        ui.prepareGlobalSetList = jest.fn();
        ui.prepareChatSetList = jest.fn();
        ui.prepareCharacterSetList = jest.fn();

        const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
        try {
            await expect(ui.renameQrSet()).resolves.toBeUndefined();

            expect(currentSet.querySelector).not.toHaveBeenCalled();
            expect(optionItems[0]).toEqual({ value: 'Other Set', textContent: 'Other Set' });
            expect(currentSet.value).toBe(newName);
            expect(ui.onQrSetChange).toHaveBeenCalledTimes(1);
            expect(ui.prepareGlobalSetList).toHaveBeenCalledTimes(1);
            expect(ui.prepareChatSetList).toHaveBeenCalledTimes(1);
            expect(ui.prepareCharacterSetList).toHaveBeenCalledTimes(1);
        } finally {
            infoSpy.mockRestore();
            QuickReplySet.list.splice(QuickReplySet.list.indexOf(currentQrSet), 1);
        }
    });
});

describe('Quick Reply set colour', () => {
    // Like the real picker, reports every colour it is given, including ones set by the app.
    function createPicker() {
        const listeners = [];
        const report = rgba => {
            const detail = { rgba, rgb: rgba.replace(/^rgba\((.*), 1\)$/, 'rgb($1)') };
            listeners.forEach(listener => listener({ detail }));
        };
        return {
            addEventListener: (_type, listener) => listeners.push(listener),
            set color(value) {
                report(value === 'transparent' ? 'rgba(0, 0, 0, 0)' : value.replace(/^rgb\((.*)\)$/, 'rgba($1, 1)'));
            },
            pick: report,
        };
    }

    function openEditor(color) {
        const qrs = Object.assign(new QuickReplySet(), {
            name: 'Coloured set', color, save: jest.fn(), updateColor: jest.fn(), renderSettings: jest.fn(),
        });
        QuickReplySet.list.push(qrs);
        const picker = createPicker();
        const elements = { '#qr--color': picker };
        const ui = new SettingsUi({});
        ui.dom = {
            closest: () => ({}),
            querySelector: selector => elements[selector] ??= { addEventListener: jest.fn(), append: jest.fn() },
        };
        elements['#qr--set'] = { value: qrs.name, addEventListener: jest.fn(), append: jest.fn() };
        global.$ = () => ({ sortable: jest.fn() });
        global.document = { createElement: () => ({ setAttribute: jest.fn() }) };
        ui.prepareQrEditor();
        // The picker reports its colour once more when it is attached to the page.
        picker.color = color;
        return { ui, qrs, picker };
    }

    afterEach(() => {
        QuickReplySet.list.length = 0;
        delete global.$;
        delete global.document;
    });

    test.each(['rgba(108, 32, 32, 1)', 'rgb(108, 32, 32)', 'rgba(0, 0, 0, 0)'])('showing a set saved as %s does not save it again', color => {
        const { ui, qrs } = openEditor(color);
        ui.onQrSetChange();
        expect(qrs.save).not.toHaveBeenCalled();
        expect(qrs.color).toBe(color);
    });

    test('a newly picked colour is saved once', () => {
        const { qrs, picker } = openEditor('rgba(108, 32, 32, 1)');
        picker.pick('rgba(20, 120, 200, 1)');
        expect(qrs.color).toBe('rgb(20, 120, 200)');
        expect(qrs.save).toHaveBeenCalledTimes(1);
        expect(qrs.updateColor).toHaveBeenCalledTimes(1);
    });
});

describe('Quick Reply import, replace, and delete race', () => {
    let originalFetch;

    function createDeferred() {
        let resolve;
        let reject;
        const promise = new Promise((res, rej) => {
            resolve = res;
            reject = rej;
        });
        return { promise, resolve, reject };
    }

    async function flushMicrotasks(count = 12) {
        for (let i = 0; i < count; i++) {
            await Promise.resolve();
        }
    }

    function createFakeElement(tag) {
        const el = {
            tagName: String(tag).toUpperCase(),
            children: [],
            parentElement: null,
            attributes: {},
            style: { setProperty: jest.fn() },
            classList: {
                add: jest.fn(),
                remove: jest.fn(),
                contains: jest.fn(() => false),
                toggle: jest.fn(),
            },
            setAttribute: jest.fn((name, value) => {
                el.attributes[name] = value;
            }),
            append: jest.fn((...nodes) => {
                for (const node of nodes) {
                    if (node && typeof node === 'object') {
                        node.parentElement = el;
                        el.children.push(node);
                    }
                }
            }),
            remove: jest.fn(() => {
                if (!el.parentElement) return;
                const idx = el.parentElement.children.indexOf(el);
                if (idx > -1) {
                    el.parentElement.children.splice(idx, 1);
                }
                el.parentElement = null;
            }),
            insertAdjacentElement: jest.fn((position, newEl) => {
                if (position === 'beforebegin' && el.parentElement && newEl && typeof newEl === 'object') {
                    const idx = el.parentElement.children.indexOf(el);
                    if (idx > -1) {
                        newEl.parentElement = el.parentElement;
                        el.parentElement.children.splice(idx, 0, newEl);
                    }
                }
            }),
            addEventListener: jest.fn(),
            innerHTML: '',
            value: '',
            textContent: '',
        };
        return el;
    }

    function createJsonFile(name, data) {
        return {
            name,
            text: jest.fn(async () => JSON.stringify(data)),
        };
    }

    function createImportTestUi(settingsOverrides = {}) {
        global.document = { createElement: jest.fn(tag => createFakeElement(tag)) };
        global.$ = () => ({ sortable: jest.fn() });
        global.toastr = { error: jest.fn(), warning: jest.fn(), success: jest.fn() };

        const settings = {
            config: { setList: [], hasSet: jest.fn(() => false), addSet: jest.fn() },
            chatConfig: { setList: [] },
            charConfig: { setList: [] },
            save: jest.fn(),
            ...settingsOverrides,
        };

        const ui = new SettingsUi(settings);
        const currentSet = createFakeElement('select');
        Object.defineProperty(currentSet, 'options', {
            get: () => currentSet.children,
        });

        ui.currentSet = currentSet;
        ui.disableSend = { checked: false };
        ui.placeBeforeInput = { checked: false };
        ui.injectInput = { checked: false };
        ui.color = { color: 'transparent' };
        ui.onlyBorderColor = { checked: false };
        ui.qrList = { innerHTML: '', append: jest.fn() };
        ui.prepareGlobalSetList = jest.fn();
        ui.prepareChatSetList = jest.fn();
        ui.prepareCharacterSetList = jest.fn();
        ui.rerender = jest.fn(() => {
            currentSet.children = [];
            getUniqueQuickReplySetsByName(QuickReplySet.list)
                .toSorted((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
                .forEach(qrs => {
                    const opt = global.document.createElement('option');
                    opt.value = qrs.name;
                    opt.textContent = qrs.name;
                    opt.setAttribute('translate', 'no');
                    currentSet.append(opt);
                });
            currentSet.value = currentSet.children[0]?.value ?? '';
            ui.onQrSetChange();
        });
        ui.rerender();

        return { ui, settings, currentSet };
    }

    beforeEach(() => {
        originalFetch = global.fetch;
        QuickReplySet.list.length = 0;
        Popup.show.confirm.mockReset();
        Popup.show.input.mockReset();
    });

    afterEach(() => {
        QuickReplySet.list.length = 0;
        global.fetch = originalFetch;
        delete global.document;
        delete global.$;
        delete global.toastr;
    });

    test('import-replace switches currentQrSet and editor controls before qrs.save() resolves', async () => {
        const oldQrs = Object.assign(new QuickReplySet(), { name: 'Alpha', disableSend: false });
        QuickReplySet.list.push(oldQrs);
        const { ui } = createImportTestUi();

        const saveDeferred = createDeferred();
        global.fetch = jest.fn(async url => {
            if (url === '/api/quick-replies/delete') return { ok: true };
            if (url === '/api/quick-replies/save') return saveDeferred.promise;
            throw new Error(`Unexpected fetch: ${url}`);
        });

        Popup.show.confirm.mockResolvedValueOnce(true);
        const importedData = {
            version: 2,
            name: 'Alpha',
            disableSend: true,
            placeBeforeInput: false,
            injectInput: false,
            color: 'transparent',
            onlyBorderColor: false,
            qrList: [{ id: 1, label: 'Hi', message: '/echo hi' }],
            idIndex: 2,
        };

        const importPromise = ui.importSingleQrSet(createJsonFile('Alpha.json', importedData));
        await flushMicrotasks();

        expect(global.fetch).toHaveBeenCalledWith('/api/quick-replies/save', expect.any(Object));
        expect(oldQrs.isDeleted).toBe(true);
        expect(QuickReplySet.list).toHaveLength(1);
        expect(ui.currentQrSet).toBe(QuickReplySet.list[0]);
        expect(ui.currentQrSet).not.toBe(oldQrs);
        expect(ui.currentSet.value).toBe('Alpha');
        expect(ui.disableSend.checked).toBe(true);
        expect(ui.rerender).toHaveBeenCalledTimes(2);

        saveDeferred.resolve({ ok: true });
        await importPromise;
    });

    test('delete during in-flight qrs.save() removes the new set cleanly and never deletes oldQrs twice', async () => {
        const oldQrs = Object.assign(new QuickReplySet(), { name: 'Alpha', disableSend: false });
        const otherQrs = Object.assign(new QuickReplySet(), { name: 'Beta', disableSend: false });
        QuickReplySet.list.push(oldQrs, otherQrs);
        const { ui } = createImportTestUi();

        const saveDeferred = createDeferred();
        const fetchCalls = [];
        global.fetch = jest.fn(url => {
            fetchCalls.push(url);
            if (url === '/api/quick-replies/save') return saveDeferred.promise;
            return Promise.resolve({ ok: true });
        });

        Popup.show.confirm.mockResolvedValueOnce(true);
        const importedData = {
            version: 2,
            name: 'Alpha',
            disableSend: true,
            placeBeforeInput: false,
            injectInput: false,
            color: 'transparent',
            onlyBorderColor: false,
            qrList: [],
            idIndex: 0,
        };

        const importPromise = ui.importSingleQrSet(createJsonFile('Alpha.json', importedData));
        await flushMicrotasks();

        const newQrs = ui.currentQrSet;
        expect(newQrs).not.toBe(oldQrs);
        expect(fetchCalls).toEqual(['/api/quick-replies/delete', '/api/quick-replies/save']);

        Popup.show.confirm.mockResolvedValueOnce(true);
        const deletePromise = ui.deleteQrSet();
        await flushMicrotasks();

        expect(fetchCalls).toEqual(['/api/quick-replies/delete', '/api/quick-replies/save']);

        saveDeferred.resolve({ ok: true });
        await Promise.all([importPromise, deletePromise]);

        expect(fetchCalls).toEqual([
            '/api/quick-replies/delete',
            '/api/quick-replies/save',
            '/api/quick-replies/delete',
        ]);
        expect(newQrs.isDeleted).toBe(true);
        expect(QuickReplySet.list).toEqual([otherQrs]);
        expect(ui.currentQrSet).toBe(otherQrs);
    });

    test('delete during 200 ms debounce window prevents /save and removes the new set cleanly', async () => {
        const pendingTimers = [];
        debounceAsync.mockImplementation(fn => () => new Promise((resolve, reject) => {
            pendingTimers.push(async () => {
                try {
                    resolve(await fn());
                } catch (err) {
                    reject(err);
                }
            });
        }));

        try {
            const oldQrs = Object.assign(new QuickReplySet(), { name: 'Alpha', disableSend: false });
            QuickReplySet.list.push(oldQrs);
            const { ui } = createImportTestUi();

            const fetchCalls = [];
            global.fetch = jest.fn(async url => {
                fetchCalls.push(url);
                return { ok: true };
            });

            Popup.show.confirm.mockResolvedValueOnce(true);
            const importedData = {
                version: 2,
                name: 'Alpha',
                disableSend: true,
                placeBeforeInput: false,
                injectInput: false,
                color: 'transparent',
                onlyBorderColor: false,
                qrList: [],
                idIndex: 0,
            };

            const importPromise = ui.importSingleQrSet(createJsonFile('Alpha.json', importedData));
            await flushMicrotasks();

            const newQrs = ui.currentQrSet;
            expect(newQrs).not.toBe(oldQrs);
            expect(pendingTimers).toHaveLength(1);
            expect(fetchCalls).toEqual(['/api/quick-replies/delete']);

            Popup.show.confirm.mockResolvedValueOnce(true);
            await ui.deleteQrSet();

            expect(newQrs.isDeleted).toBe(true);
            expect(QuickReplySet.list).toEqual([]);
            expect(ui.currentQrSet).not.toBe(newQrs);

            await pendingTimers[0]();
            await importPromise;

            expect(fetchCalls).toEqual(['/api/quick-replies/delete', '/api/quick-replies/delete']);
        } finally {
            debounceAsync.mockImplementation(fn => fn);
        }
    });

    test('overlapping performSave() calls serialize and delete() waits for the save chain', async () => {
        const qrs = Object.assign(new QuickReplySet(), { name: 'Alpha' });
        QuickReplySet.list.push(qrs);

        const d1 = createDeferred();
        const fetchCalls = [];
        global.fetch = jest.fn(url => {
            fetchCalls.push(url);
            if (url === '/api/quick-replies/save') return d1.promise;
            return Promise.resolve({ ok: true });
        });

        const save1 = qrs.performSave();
        const save2 = qrs.performSave();
        const del = qrs.delete();
        await flushMicrotasks();

        expect(fetchCalls).toEqual(['/api/quick-replies/save']);

        d1.resolve({ ok: true });
        const [r1, r2, rd] = await Promise.all([save1, save2, del]);

        expect(r1).toBe(true);
        expect(r2).toBe(false);
        expect(rd).toBe(true);
        expect(fetchCalls).toEqual(['/api/quick-replies/save', '/api/quick-replies/delete']);
    });

    test('delete() still deletes the set when _inFlightSave rejects', async () => {
        const qrs = Object.assign(new QuickReplySet(), { name: 'Alpha' });
        QuickReplySet.list.push(qrs);

        const d1 = createDeferred();
        global.fetch = jest.fn(url => (
            url === '/api/quick-replies/save' ? d1.promise : Promise.resolve({ ok: true })
        ));

        const save1 = qrs.performSave();
        const del = qrs.delete();
        await flushMicrotasks();

        d1.reject(new Error('network down'));

        await expect(save1).rejects.toThrow('network down');
        await expect(del).resolves.toBe(true);
        expect(qrs.isDeleted).toBe(true);
        expect(QuickReplySet.list).toEqual([]);
        expect(global.fetch).toHaveBeenCalledWith('/api/quick-replies/delete', expect.any(Object));
    });

    test('failed doDeleteQrSet(oldQrs) aborts replace in importSingleQrSet and addQrSet', async () => {
        const oldQrs = Object.assign(new QuickReplySet(), { name: 'Alpha' });
        QuickReplySet.list.push(oldQrs);
        const { ui } = createImportTestUi();

        global.fetch = jest.fn(async () => ({ ok: false }));
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            Popup.show.confirm.mockResolvedValueOnce(true);
            await ui.importSingleQrSet(createJsonFile('Alpha.json', {
                version: 2,
                name: 'Alpha',
                qrList: [],
            }));

            expect(QuickReplySet.list).toEqual([oldQrs]);
            expect(ui.currentQrSet).toBe(oldQrs);
            expect(global.fetch).toHaveBeenCalledTimes(1);
            expect(global.fetch).not.toHaveBeenCalledWith('/api/quick-replies/save', expect.any(Object));

            Popup.show.input.mockResolvedValueOnce('Alpha');
            Popup.show.confirm.mockResolvedValueOnce(true);
            await ui.addQrSet();

            expect(QuickReplySet.list).toEqual([oldQrs]);
            expect(ui.currentQrSet).toBe(oldQrs);
            expect(global.fetch).toHaveBeenCalledTimes(2);
            expect(global.fetch).not.toHaveBeenCalledWith('/api/quick-replies/save', expect.any(Object));
        } finally {
            warnSpy.mockRestore();
        }
    });

    test('failed delete() resets isDeleting on HTTP error and rejection so retries succeed', async () => {
        const qrs = Object.assign(new QuickReplySet(), { name: 'Alpha' });
        QuickReplySet.list.push(qrs);

        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            global.fetch = jest.fn(async () => ({ ok: false }));
            await expect(qrs.delete()).resolves.toBe(false);
            expect(qrs.isDeleting).toBe(false);
            expect(qrs.isDeleted).toBe(false);

            global.fetch = jest.fn(async () => {
                throw new Error('delete failed');
            });
            await expect(qrs.delete()).rejects.toThrow('delete failed');
            expect(qrs.isDeleting).toBe(false);
            expect(qrs.isDeleted).toBe(false);

            global.fetch = jest.fn(async () => ({ ok: true }));
            await expect(qrs.delete()).resolves.toBe(true);
            expect(qrs.isDeleting).toBe(false);
            expect(qrs.isDeleted).toBe(true);
        } finally {
            warnSpy.mockRestore();
        }
    });

    test.each([
        ['replace', true],
        ['non-replace', false],
    ])('rejected qrs.save() in %s importSingleQrSet shows error and keeps list and UI consistent', async (_label, isReplace) => {
        if (isReplace) {
            QuickReplySet.list.push(Object.assign(new QuickReplySet(), { name: 'Alpha' }));
            Popup.show.confirm.mockResolvedValueOnce(true);
        }
        const { ui } = createImportTestUi();

        global.fetch = jest.fn(async url => {
            if (url === '/api/quick-replies/delete') return { ok: true };
            if (url === '/api/quick-replies/save') throw new Error('save failed');
            throw new Error(`Unexpected fetch: ${url}`);
        });

        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            await ui.importSingleQrSet(createJsonFile('Alpha.json', {
                version: 2,
                name: 'Alpha',
                disableSend: true,
                qrList: [],
            }));

            const saveCalls = global.fetch.mock.calls.filter(([url]) => url === '/api/quick-replies/save');
            expect(saveCalls).toHaveLength(1);
            expect(global.toastr.error).toHaveBeenCalledTimes(1);
            expect(global.toastr.error.mock.calls[0][0]).toContain('save failed');
            expect(QuickReplySet.list).toHaveLength(1);
            expect(ui.currentSet.value).toBe('Alpha');
            expect(ui.currentQrSet).toBe(QuickReplySet.list[0]);
        } finally {
            warnSpy.mockRestore();
        }
    });

    test('non-replace importSingleQrSet updates currentSet and currentQrSet before qrs.save() resolves', async () => {
        const { ui } = createImportTestUi();
        const saveDeferred = createDeferred();
        global.fetch = jest.fn(() => saveDeferred.promise);

        const importPromise = ui.importSingleQrSet(createJsonFile('Beta.json', {
            version: 2,
            name: 'Beta',
            disableSend: true,
            qrList: [],
        }));
        await flushMicrotasks();

        expect(ui.currentSet.value).toBe('Beta');
        expect(ui.currentQrSet.name).toBe('Beta');
        expect(QuickReplySet.list.map(s => s.name)).toEqual(['Beta']);

        saveDeferred.resolve({ ok: true });
        await importPromise;
    });

    test('deleteQrSet() guards missing, nameless, isDeleted, and isDeleting sets and deletes captured qrs', async () => {
        const { ui } = createImportTestUi();
        global.fetch = jest.fn(async () => ({ ok: true }));

        ui.currentQrSet = null;
        await ui.deleteQrSet();

        ui.currentQrSet = new QuickReplySet();
        await ui.deleteQrSet();

        ui.currentQrSet = Object.assign(new QuickReplySet(), { name: 'Deleted', isDeleted: true });
        await ui.deleteQrSet();

        ui.currentQrSet = Object.assign(new QuickReplySet(), { name: 'Deleting', isDeleting: true });
        await ui.deleteQrSet();

        expect(Popup.show.confirm).not.toHaveBeenCalled();

        const captured = Object.assign(new QuickReplySet(), { name: 'Captured' });
        const reassigned = Object.assign(new QuickReplySet(), { name: 'Reassigned' });
        QuickReplySet.list.push(captured, reassigned);
        ui.rerender();
        ui.currentSet.value = 'Captured';
        ui.onQrSetChange();

        const confirmDeferred = createDeferred();
        Popup.show.confirm.mockReturnValueOnce(confirmDeferred.promise);
        const deletePromise = ui.deleteQrSet();
        await flushMicrotasks();

        ui.currentQrSet = reassigned;
        confirmDeferred.resolve(true);
        await deletePromise;

        expect(captured.isDeleted).toBe(true);
        expect(reassigned.isDeleted).toBe(false);
        expect(QuickReplySet.list).toEqual([reassigned]);
    });
});
