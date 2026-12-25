/* global document, window */
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

const read = file => readFile(new URL(`../public/${file}`, import.meta.url), 'utf8');

// Run the production renderers with a diagnostic dictionary, controlled input and real DOM.
// Where the shell keeps a renderer private, copy its declaration without replacing its body.
async function renderers(page, file, names, { declarations = false, setup = '' } = {}) {
    const source = (await read(`scripts/${file}.js`)).replaceAll('\r\n', '\n');
    const code = declarations ? names.map(name => {
        const declaration = source.match(new RegExp(`^(?:export )?(?:async )?function ${name}\\([^]*?^}`, 'm'));
        if (!declaration) throw new Error(`Missing ${file} renderer ${name}`);
        return declaration[0];
    }).join('\n') : source.replace(/^import [^;]*?;$/gm, '');
    await page.addScriptTag({ content: `(() => { ${setup}\n${code.replace(/^export /gm, '')}\nObject.assign(window, { ${names.join(', ')} }); })();` });
}

test.beforeEach(async ({ page }) => {
    await page.route('http://caption.test/', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }));
    await page.goto('http://caption.test/');
    await renderers(page, 'localization-format', ['formatInterfaceCount', 'formatLocaleSlots']);
    await renderers(page, 'ui-localization', ['localizeControls']);
    await renderers(page, 'notebooks/dom', ['h']);
    await page.evaluate(() => {
        window.dictionary = {
            'scoped.key.tab': 'KEY', 'scoped.autocomplete.scoped_optional': '${2} maybe ${0} in ${1}',
            'scoped.autocomplete.scoped_required': '${1} needs ${2} for ${0}', 'scoped.autocomplete.scoped_content': 'emphasis',
            'scoped.creator.characters_and_tokens': '${1} / ${0}', 'scoped.log.section_tokens': '${1} / ${0}',
            'scoped.tags.select_entity': '${0} choose', 'scoped.tags.remove_chip': '${0} detach',
            'scoped.tags.remove_named_tag': 'untag ${0}', 'scoped.scratchpad.source_line': '${0} line',
            'scoped.scratchpad.feedback_tone': '${1} with ${0}', Nicer: 'gentle',
        };
        window.translate = (english, key) => window.dictionary[key || english] ??
            (key?.startsWith('scoped.count.') ? `${key.slice('scoped.count.'.length)} [\${0}]` : english);
        window.t = (parts, ...values) => window.formatLocaleSlots(window.translate(
            parts.reduce((s, part, index) => s + part + (index < values.length ? '$' + '{' + index + '}' : ''), '')), ...values);
        window.i18n = { getCurrentLocale: () => 'ru', translate: window.translate, t: window.t };
        window.SillyTavern = { getContext: () => window.i18n };
        window.relocalize = () => {
            const ordinary = { Recap: 'wrong name', Tab: 'wrong tab', 'Select ${0}': 'wrong ${0}', 'Remove ${0}': 'wrong ${0}',
                'emphasis': 'wrong emphasis', '${0} line': 'wrong line ${0}', KEY: 'wrong key', 'queue_files_one [21]': 'wrong files' };
            window.localizeControls(document.body, ordinary);
            window.localizeControls(document.body, ordinary);
        };
    });
});

test('expanded editor counts UTF-16 characters and tokens, and rejects stale token results', async ({ page }) => {
    await page.route('**/tokenizers.js', route => route.fulfill({ contentType: 'text/javascript',
        body: 'export function getTokenCountAsync(value) { return new Promise((resolve, reject) => window.tokenRequests.push({ value, resolve, reject })); }' }));
    await renderers(page, 'creator/fields', ['expandField']);
    await page.evaluate(() => {
        window.tokenRequests = [];
        const panel = document.createElement('div');
        panel.id = 'sb_character_creator_panel';
        const input = document.createElement('textarea');
        input.value = '😸';
        panel.append(input);
        document.body.append(panel);
        window.expandField(input, 'Draft');
    });
    const output = page.locator('dialog output');
    await expect(output).toHaveText('creator_characters_few [2]');
    const count = page.getByRole('button', { name: 'Count tokens' });
    const requestedTexts = () => page.evaluate(() => window.tokenRequests.map(request => request.value));
    await count.click();
    await expect.poll(requestedTexts).toEqual(['😸']);
    await page.evaluate(() => window.tokenRequests[0].resolve(21));
    await expect(output).toHaveText('tokens_approx_one [21] / creator_characters_few [2]');
    await count.click();
    await expect.poll(requestedTexts).toEqual(['😸', '😸']);
    await page.locator('dialog textarea').fill('x');
    await page.evaluate(() => window.tokenRequests[1].resolve(7));
    await expect(count).toBeEnabled();
    await expect(output).toHaveText('creator_characters_one [1]');
    await count.click();
    await expect.poll(requestedTexts).toEqual(['😸', '😸', 'x']);
    await page.evaluate(() => window.tokenRequests[2].reject(new Error('Unavailable')));
    await expect(output).toHaveText('Token count unavailable. Your text is unchanged.');
    await expect(count).toBeEnabled();
});

test('queue, tone, source labels and links keep names and the actual URL fallback', async ({ page }) => {
    await renderers(page, 'scratchpad/tone-slider', ['feedbackToneLabel'], { declarations: true, setup: 'const normaliseFeedbackTone = tone => tone;' });
    await renderers(page, 'scratchpad/index', ['renderFollowUpItem', 'renderFeedbackTone'], { declarations: true, setup: `
        const iconButton = () => document.createElement('button');
        const app = { source: {}, el: { feedbackTone: { setTone() {}, setDisabled() {} }, toneOverrides: document.createElement('span') } };
        app.el.toneOverrides.setAttribute('data-i18n-ignore', '');
        document.body.append(app.el.toneOverrides);
        const sharedFeedbackTone = () => 'neutral', pendingReply = () => null;
        const feedbackToneOverrides = () => [{ id: 'kit', tone: 'nicer' }];
        const assistantInfo = () => ({ name: 'Recap $& <i>' });` });
    await renderers(page, 'scratchpad/web-search', ['safeWebUrl', 'renderWebSearchSources'], { declarations: true });
    await renderers(page, 'scratchpad/source-findings', ['renderSourceLookup'], { declarations: true,
        setup: 'const SOURCE_FILE = /^(.+):(\\d{1,7})-(\\d{1,7})$/;' });
    const result = await page.evaluate(() => {
        window.renderFeedbackTone({});
        const web = window.renderWebSearchSources({ webSearch: { sources: [
            { title: 'Recap', url: 'https://example.org/title' }, { url: 'https://example.org/path' }, { url: '' },
        ] } });
        const source = window.renderSourceLookup({ sourceLookup: { files: ['Recap $& <i>:07-07', 'code.js:10-12'] } });
        const queued = text => window.renderFollowUpItem({ id: 1, text, attachments: Array(21).fill({}) });
        document.body.append(web, source, queued(''), queued('Recap'));
        window.relocalize();
        const queue = [...document.querySelectorAll('.scratchpad-queue-item')];
        return {
            links: [...web.querySelectorAll('a')].map(a => [a.textContent, a.href]),
            lines: [...source.querySelectorAll('li')].map(li => [li.firstChild.textContent, li.lastChild.textContent]),
            queue: queue.map(li => [li.firstChild.textContent, li.querySelector('.scratchpad-queue-files')?.title ?? null,
                li.querySelector('.sr-only')?.textContent ?? null, li.querySelector('.scratchpad-queue-files span[aria-hidden]')?.textContent ?? null]),
            tone: document.querySelector('main + span').textContent,
        };
    });
    expect(result.links).toEqual([['Recap', 'https://example.org/title'], ['https://example.org/path', 'https://example.org/path']]);
    expect(result.lines).toEqual([['Recap $& <i>', '07 line'], ['code.js', 'Lines 10 to 12']]);
    expect(result.queue).toEqual([['queue_files_one [21]', null, null, null], ['Recap', 'queue_files_one [21]', 'queue_files_one [21]', '21']]);
    expect(result.tone).toBe('gentle with Recap $& <i>');
});

test('macro details keep both literal code elements and reordered emphasis for required and optional content', async ({ page }) => {
    await renderers(page, 'autocomplete/EnhancedMacroAutoCompleteOption', ['EnhancedMacroAutoCompleteOption'], { setup: `
        class AutoCompleteOption {}
        const MACRO_VARIABLE_SHORTHAND_PATTERN = /\\w+/;
        const enumIcons = { macro: '' };
        const uiText = text => text;
        const MacroFlagType = {};
        const renderMacroDetails = () => document.createElement('div');` });
    const rendered = await page.evaluate(() => [false, true].map(optional => {
        const name = 'x$&<i>';
        const macro = { name, minArgs: 0, maxArgs: 0, list: null };
        const option = new window.EnhancedMacroAutoCompleteOption(macro, { args: [], isInScopedContent: true,
            isScopedContentOptional: optional, scopedMacroName: name });
        const host = document.createElement('section');
        host.append(option.renderDetails());
        document.body.append(host);
        window.relocalize();
        const caption = host.querySelector('.macro-ac-scoped-info > span:last-child');
        return [caption.textContent, [...caption.children].map(node => [node.tagName, node.textContent]), caption.querySelectorAll('i').length];
    }));
    const open = '{{x$&<i>}}', close = '{{/x$&<i>}}';
    expect(rendered).toEqual([
        [`${open} needs ${close} for emphasis`, [['CODE', open], ['CODE', close], ['STRONG', 'emphasis']], 0],
        [`${close} maybe emphasis in ${open}`, [['CODE', close], ['STRONG', 'emphasis'], ['CODE', open]], 0],
    ]);
});

test('slash command filters, autocomplete matches and the keyboard legend read their own captions', async ({ page }) => {
    await renderers(page, 'slash-commands/SlashCommandBrowser', ['SlashCommandBrowser'], { setup: `
        const commands = Object.fromEntries(['cat','calico','dog'].map(name => [name, {
            name, aliases: [], helpString: '', namedArgumentList: [], unnamedArgumentList: [],
            renderHelpItem: () => document.createElement('div'),
        }]));
        const SlashCommandParser = { commands }, escapeRegex = text => text;` });
    await renderers(page, 'autocomplete/AutoComplete', ['AutoComplete'], { setup: 'const debounce = fn => fn; class BlankAutoCompleteOption {}' });
    await page.evaluate(() => {
        const browser = new window.SlashCommandBrowser();
        browser.renderInto(document.body);
        const input = document.createElement('textarea');
        document.body.append(input);
        const complete = new window.AutoComplete(input, () => true, () => null);
        document.body.append(complete.domWrap);
        complete.result = [{ type: 'command' }, { type: 'command' }];
        complete.updateHeaderState();
        window.complete = complete;
        window.relocalize();
    });
    const count = page.locator('.nn-scb-count');
    await expect(count).toHaveText('commands_few [3]');
    await page.locator('.slashCommandBrowser .searchInput').fill('cat');
    await expect(count).toHaveText('1 of 3');
    await page.locator('.slashCommandBrowser .searchInput').fill('nosuchcommand');
    await expect(count).toHaveText('No matches');
    await expect(page.locator('.nn-ac-count')).toHaveText('matches_few [2]');
    await expect(page.locator('kbd')).toHaveText(['↑↓', 'KEY', 'Ctrl+Space']);
    await page.evaluate(() => { window.complete.result = []; window.complete.updateHeaderState(); });
    await expect(page.locator('.nn-ac-count')).toHaveText('No matches');
});

test('tag summaries, selections, chip labels and the bulk badge survive repeated localisation', async ({ page }) => {
    await page.addScriptTag({ content: await read('lib/jquery-3.5.1.min.js') });
    await renderers(page, 'tags', ['appendTagManagerEntityRow', 'updateTagManagerSummary', 'updateTagManagerModeBars', 'updateTagManagerEntitySelectionUi'], {
        declarations: true, setup: `
            const tags = [{ id: '1', name: 'Recap', folder: true }, { id: '2', name: 'Extra' }];
            const tagManagerState = { selectedTagIds: new Set(['1','2']), selectedEntityKeys: new Set(['char']),
                visibleEntityKeys: ['char'], openEntityNoteKeys: new Set() };
            const getTagManagerRoot = () => $(document.body);
            const isBogusFolder = tag => tag.folder, getTagNote = () => null;
            const getTagManagerEntityAvatarUrl = () => '', getEntityOrganizerNote = () => '';
            const groups = [], characters = [], power_user = {};
            const updateTagManagerAssignButtons = () => {}, renderTagManagerUndoBar = () => {};`,
    });
    await renderers(page, 'BulkEditOverlay', ['BulkEditOverlay'], { setup: 'const event_types = {}, eventSource = { on() {} };' });
    await page.evaluate(() => {
        const ids = ['neconyan_tag_manager_summary', 'neconyan_tag_merge_count', 'neconyan_tag_bulk_delete_count',
            'neconyan_tag_char_selection_count', 'bulkSelectedCount'];
        for (const id of ids) document.body.append(window.h('span', { id }));
        const record = { key: 'char', name: 'Recap $& <i>', tagIds: ['1'], assignedTags: [{ id: '1', name: 'Recap' }], folderTags: [] };
        window.appendTagManagerEntityRow(window.$('main'), record);
        window.updateTagManagerSummary();
        window.updateTagManagerModeBars();
        window.updateTagManagerEntitySelectionUi();
        new window.BulkEditOverlay().updateSelectedCount(21);
        document.body.append(window.h('span', { id: 'other', text: 'Not selected' }));
        window.relocalize();
    });
    await expect(page.locator('.neconyan-tag-summary-item')).toHaveText(['tags_few [2]', 'folders_one [1]', 'scratchpad_notes_many [0]']);
    await expect(page.locator('#neconyan_tag_merge_count, #neconyan_tag_bulk_delete_count')).toHaveText(['tags_selected_few [2]', 'tags_selected_few [2]']);
    await expect(page.locator('#neconyan_tag_char_selection_count')).toHaveText('characters_selected_one [1]');
    await expect(page.locator('.neconyan-tag-entity-meta')).toHaveText('tags_one [1]');
    await expect(page.locator('.neconyan-tag-entity-select')).toHaveAccessibleName('\'Recap $& <i>\' choose');
    await expect(page.locator('.neconyan-tag-entity-name')).toHaveText('Recap $& <i>');
    await expect(page.locator('.neconyan-tag-entity-name i')).toHaveCount(0);
    await expect(page.locator('.neconyan-tag-entity-chip-name')).toHaveText('Recap');
    await expect(page.locator('.neconyan-tag-chip-remove')).toHaveAccessibleName('untag Recap');
    await expect(page.locator('.neconyan-tag-chip-remove')).toHaveAttribute('title', '\'Recap\' detach');
    await expect(page.locator('#bulkSelectedCount')).toHaveAttribute('title', 'characters_selected_one [21]');
    await expect(page.locator('#bulkSelectedCount')).toHaveText('21');
    await expect(page.locator('#other')).toHaveText('Not selected');
});

test('swipe picker labels its numeric badge and the Token log localises every count writer', async ({ page }) => {
    await renderers(page, 'swipe-picker', ['openSwipePicker', 'canOpenSwipePickerForMessage', 'canJumpToSwipeForMessage', 'createSwipeAction'], {
        declarations: true, setup: `
            const chat = [{ swipes: ['a','b'], swipe_id: 0 }];
            const ensureSwipes = () => false, isSwipingAllowed = () => false, getTokenCountAsync = () => 0;
            const getChatExportOwnerKey = () => 'owner', getCurrentChatId = () => 'chat', getChatGeneration = () => 1;
            const clamp = (n, min, max) => Math.max(min, Math.min(n, max));
            const POPUP_TYPE = { CONFIRM: 1 }, POPUP_RESULT = { AFFIRMATIVE: 1 };
            class Popup {
                constructor(node) {
                    this.node = node;
                    for (const field of ['dlg','closeButton','okButton','buttonControls']) this[field] = document.createElement('div');
                }
                show() { document.body.append(this.node); return 0; }
            }`,
    });
    const lab = 'extensions/third-party/Neconyan-Prompting-Lab/src';
    await renderers(page, lab + '/dom', ['button', 'element', 'emptyState', 'errorMessage', 'field', 'replace', 'statusRegion']);
    await renderers(page, lab + '/ui/log-tab', ['createLogTab'], { setup: `
        const getContext = () => window.i18n, isSettingsReadOnly = () => true, getSettings = () => ({ logRetention: 20 });
        const isLogRecordingEnabled = () => false;
        const storage = { listLog: async () => [
            { total: 2, estimated: true, characterName: 'Recap', kind: 'normal', sections: [{ id: 'x', label: 'Recap', tokens: 2 }] },
            { total: 4, estimated: false, characterName: 'Recap', kind: 'normal', sections: [{ id: 'x', label: 'Recap', tokens: 4 }] },
        ] };` });
    await page.evaluate(async () => {
        await window.openSwipePicker(0);
        document.body.append(window.createLogTab({ tokenLog: {} }).render());
    });
    await expect(page.locator('.sbpl-log-total')).toHaveCount(2);
    await page.evaluate(() => window.relocalize());
    await expect(page.locator('.swipe_picker_count')).toHaveText('2');
    await expect(page.locator('.swipe_picker_count')).toHaveAttribute('title', 'swipes_few [2]');
    await expect(page.locator('.sbpl-readout-value')).toHaveText(['2', 'tokens_few [3]', 'tokens_avg_few [3]']);
    await expect(page.locator('.sbpl-readout-label').last()).toHaveText('Recap');
    await expect(page.locator('.sbpl-log-name')).toHaveText(['Recap', 'Recap']);
    await expect(page.locator('.sbpl-log-total')).toHaveText(['tokens_estimated_few [2]', 'tokens_few [4]']);
    await expect(page.locator('.sbpl-log-sections li')).toHaveText(['tokens_few [2] / Recap', 'tokens_few [4] / Recap']);
});
