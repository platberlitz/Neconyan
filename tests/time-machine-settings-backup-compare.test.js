import { beforeEach, expect, jest, test } from '@jest/globals';

const extension_settings = {};

await jest.unstable_mockModule('../public/script.js', () => ({
    chat_metadata: {},
    getRequestHeaders: jest.fn(() => ({})),
    saveSettingsDebounced: jest.fn(),
    substituteParams: value => value,
}));
await jest.unstable_mockModule('../public/scripts/extensions.js', () => ({
    extension_settings,
    saveMetadataDebounced: jest.fn(),
}));
await jest.unstable_mockModule('../public/scripts/popup.js', () => ({
    Popup: class Popup {},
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
    SlashCommandParser: class SlashCommandParser {},
}));
await jest.unstable_mockModule('../public/scripts/extensions/quick-reply/src/QuickReply.js', () => ({
    QuickReply: class QuickReply {},
}));
await jest.unstable_mockModule('../public/scripts/utils.js', () => ({
    debounceAsync: fn => fn,
    getSortableDelay: jest.fn(() => 0),
}));

const { QuickReplySet } = await import('../public/scripts/extensions/quick-reply/src/QuickReplySet.js');
const { QuickReplySettings } = await import('../public/scripts/extensions/quick-reply/src/QuickReplySettings.js');
const { canonicalJson, diffFields } = await import('../public/scripts/extensions/third-party/Neconyan-Time-Machine/src/core.js');

const backup = () => ({
    isEnabled: false,
    isCombined: false,
    isPopout: false,
    showPopoutButton: true,
    config: { setList: [{ set: 'Default', isVisible: true }] },
    characterConfigs: { 'Nova.png': { setList: [{ set: 'Default', isVisible: false }] } },
});

/** Loads Quick Reply the way its loadSettings does: from the live settings block. */
function loadQuickReply() {
    const set = QuickReplySet.from({ name: 'Default' });
    // A rendered reply keeps its row, and jQuery's sortable stores data on that row which points back to itself.
    const sortableItem = {};
    sortableItem.element = [{ jQueryData: { uiSortable: sortableItem } }];
    set.qrList = [{ id: 1, label: 'Hello', settingsDom: { jQueryData: { sortableItem } } }];
    QuickReplySet.list = [set];
    extension_settings.quickReplyV2 = backup();
    return QuickReplySettings.from(extension_settings.quickReplyV2);
}

beforeEach(() => {
    QuickReplySet.list = [];
});

test('loaded Quick Reply settings match the backup they came from', () => {
    loadQuickReply();
    expect(diffFields(extension_settings.quickReplyV2, backup())).toEqual([]);
});

test('Quick Reply settings still compare after Quick Reply has saved them', () => {
    const settings = loadQuickReply();
    settings.save();
    expect(diffFields(extension_settings.quickReplyV2, backup())).toEqual([]);

    settings.config.setList[0].isVisible = false;
    settings.save();
    expect(diffFields(extension_settings.quickReplyV2, backup()).map(row => row.key)).toEqual(['config']);
});

test('data that could not be saved either is still refused', () => {
    const loop = {};
    loop.self = loop;
    expect(() => canonicalJson(loop)).toThrow('Cannot serialize circular data');
});
