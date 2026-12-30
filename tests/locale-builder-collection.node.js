import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { load } from 'cheerio';

const root = fileURLToPath(new URL('../', import.meta.url));

// `--list` prints the collected keys and exits before anything is written or translated.
let collected;
function collectedKeys() {
    if (!collected) {
        const run = spawnSync(process.execPath, ['scripts/build-interface-locales.js', '--list'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NECONYAN_TRANSLATION_COMMAND: '' } });
        assert.equal(run.status, 0, run.stderr);
        collected = JSON.parse(run.stdout);
    }
    return collected;
}

// Keys with touching placeholders, like 'Group: ${0}${1}', cannot be translated safely: at run time the
// localiser cannot tell where one value ends and the next begins. The list is frozen so no new one appears; it
// only shrinks.
const adjacentPlaceholders = /\$\{\d+\}\s*\$\{\d+\}/;
const adjacentKeys = keys => keys.filter(key => adjacentPlaceholders.test(key));

// Fails, naming the key, when a collected adjacent-placeholder key is not allow-listed. Returns the allow-listed
// keys that are no longer collected, which are not a failure: the list is shrunk deliberately.
function checkAdjacentKeys(keys, allowed) {
    const unlisted = adjacentKeys(keys).filter(key => !allowed.includes(key));
    assert.deepEqual(unlisted, [], `adjacent placeholders cannot be translated safely; put a word between them:\n${unlisted.map(key => JSON.stringify(key)).join('\n')}`);
    return allowed.filter(key => !keys.includes(key));
}

const allowList = JSON.parse(readFileSync(new URL('./fixtures/adjacent-placeholder-keys.json', import.meta.url), 'utf8'));

test('the checkpoint tooltip is collected under its full multiline key', () => {
    const key = 'Open checkpoint chat\nShift+Click to replace the existing checkpoint with a new one';
    const $ = load(readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'));
    assert.equal($('#message_template .mes_bookmark').attr('data-tooltip'), key);
    const keys = collectedKeys();
    assert.ok(keys.includes(key));
    assert.ok(!keys.includes(`[data-tooltip]${key}`));
});

test('the Structured Prefill slot hint is collected as a complete paragraph', () => {
    const key = 'Use [[keep]] to keep the following text visible. [[end]] ends the reply at that point. [[pg]] inserts text from the starter model below.';
    const oldKey = '] keeps the following text visible. [[end]] ends the reply at that point. [[pg]] inserts text from the starter model below.';
    const $ = load(readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'));
    const hint = $('#structured-prefill-settings summary[data-i18n="Template slots"]').parent().find('p[data-i18n]');
    assert.equal(hint.text(), key);
    assert.equal(hint.attr('data-i18n'), key);
    const keys = collectedKeys();
    assert.ok(keys.includes(key));
    assert.deepEqual(keys.filter(entry => entry.startsWith(']')), []);
    const english = JSON.parse(readFileSync(new URL('../public/locales/neconyan/en.json', import.meta.url), 'utf8'));
    assert.equal(english[key], key);
    assert.ok(!Object.hasOwn(english, oldKey));
});

test('M145 Scratchpad change captions, draft words and validation frames are collected', () => {
    const keys = new Set(collectedKeys());
    const english = JSON.parse(readFileSync(new URL('../public/locales/neconyan/en.json', import.meta.url), 'utf8'));
    const frames = [
        'Rewrite message #${0}',
        'Hide message #${0}',
        'Show message #${0} again',
        'Delete message #${0}',
        'Add a message after #${0}',
        'After message #${0}',
        'Message #${0} from ${1}',
        'Create note \'${0}\'',
        'Add to note \'${0}\'',
        'Change note section \'${0}\'',
        'Change note passage \'${0}\'',
        'Change note properties \'${0}\'',
        'Publish note to lore \'${0}\'',
        'New lorebook entry in ${0}',
        'New lorebook entry \'${0}\' in ${1}',
        'Persona ${0}',
        'Scratchpad request failed (${0}).',
    ];
    const apiAndPersonaFrames = [
        'Scratchpad could not reach the server. Check your connection and try again.',
        'Several replies could not be confirmed. Reload the page and check those sessions before sending more.',
        'Scratchpad could not confirm the reply. Try sending again to check the original request.',
        'Check the earlier image jobs before submitting more images.',
        'The image acceptance could not be confirmed. Retry to check the original request.',
        'Use a JSON object for the new persona or Scenario Note.',
        'Use a saved Scenario Note portrait or remove its avatar.',
        'Use a supported persona field and text up to 200000 characters.',
        'Use a persona name between 1 and 200 characters.',
        'Return to the original account and Scratchpad context before saving.',
        'This creation needs its original Scratchpad message.',
        'This persona no longer exists. Ask for a fresh suggestion.',
        'The draft must be valid JSON. Check its quotes and commas.',
        'The default persona portrait could not be read.',
        'The new persona portrait could not be saved.',
        'The creation was not saved. Review it again before retrying.',
        'Keep the original persona selected and shared. Ask again if it has been renamed.',
        'The account changed. Reopen the persona review.',
        'This Scenario Note no longer exists or its ID is ambiguous. Ask for a fresh suggestion.',
        'Use a persona avatar review to replace the portrait.',
        'This persona changed while the review was open. Ask for a fresh suggestion.',
        'The persona was not saved. Reload and review it again.',
        'The persona was not restored. Reload and try again.',
    ];
    for (const frame of [...frames, ...apiAndPersonaFrames]) {
        assert.ok(keys.has(frame), `missing Scratchpad frame ${frame}`);
        assert.equal(english[frame], frame, `missing English catalogue frame ${frame}`);
    }
    const scoped = {
        'scoped.scratchpad.lore_draft_title': 'Title:',
        'scoped.scratchpad.lore_draft_keys': 'Keys:',
        'scoped.scratchpad.lore_draft_active': 'Always active:',
        'scoped.scratchpad.lore_draft_yes': 'yes',
        'scoped.scratchpad.lore_draft_no': 'no',
        'scoped.scratchpad.where_book_entry': '${0}, entry ${1}',
        'scoped.scratchpad.character_number': 'Use a number from ${0} to ${1} for ${2}.',
        'scoped.scratchpad.character_number_whole': 'Use a whole number from ${0} to ${1} for ${2}.',
        'scoped.scratchpad.lorebook_range_default': 'Lorebook ${0} must be a whole number from ${1} to ${2}, or null for the book default.',
        'scoped.scratchpad.lorebook_range_off': 'Lorebook ${0} must be a whole number from ${1} to ${2}, or null for off.',
        'scoped.scratchpad.persona_field_title': 'title',
        'scoped.scratchpad.persona_field_avatar': 'avatar',
    };
    for (const [key, value] of Object.entries(scoped)) {
        assert.ok(keys.has(key), `missing scoped key ${key}`);
        assert.equal(english[key], value, `missing English scoped value ${key}`);
    }
    // The draft words stay scoped: a plain short key would rename visible text elsewhere.
    for (const plain of ['Title:', 'Keys:', 'Always active:', 'yes', 'no']) {
        assert.ok(!keys.has(plain), `draft token leaked as an ordinary key: ${plain}`);
        assert.ok(!Object.hasOwn(english, plain), `draft token leaked into en.json: ${plain}`);
    }
});

test('the catalogue does not collect HTTP header names', () => {
    const keys = new Set(collectedKeys());
    // Header names are protocol values read with response.headers.get(...), not captions.
    for (const header of ['Content-Disposition', 'Content-Encoding', 'Content-Length', 'X-Character-Revision', 'X-Custom-Content-Type', 'X-Generation-Status', 'X-Generation-Status-Text', 'X-Neconyan-Account', 'X-Neconyan-Roleplay', 'X-World-Info-Revision']) {
        assert.ok(!keys.has(header), `header name collected as a caption: ${header}`);
    }
});

test('captions inside event callbacks and helpers named like string methods are collected', () => {
    const scratch = makeFixtureTree({
        'public/scripts/callbacks.js': [
            'button.addEventListener(\'click\', () => { status.value = busy ? \'Saving from a callback...\' : \'\'; });',
            'replace(\'Passed to a helper called replace.\');',
            '\'a\'.replace(\'Some words\', \'Other words\');',
        ].join('\n'),
    });
    try {
        const keys = listFixture(scratch);
        assert.ok(keys.has('Saving from a callback...'));
        assert.ok(keys.has('Passed to a helper called replace.'));
        assert.ok(!keys.has('Some words'));
        assert.ok(!keys.has('Other words'));
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
});

test('a scoped caption does not also collect its legacy fallback lookup key', () => {
    const keys = new Set(collectedKeys());
    assert.ok(keys.has('scoped.ica.panel_empty_auto'));
    assert.ok(!keys.has('No state yet. It will appear after the next reply.'));
});

test('no catalogue key has adjacent placeholders beyond the frozen allow-list', t => {
    assert.equal(allowList.length, 39, 'adjacent-placeholder allow-list reflects M102a retirement of Lorebook and Pawthfinder adjacent keys');
    assert.ok(allowList.length > 0 && allowList.every(key => adjacentPlaceholders.test(key)), 'the allow-list holds only adjacent-placeholder keys');
    for (const key of checkAdjacentKeys(collectedKeys(), allowList)) t.diagnostic(`no longer collected, can leave the allow-list: ${JSON.stringify(key)}`);
});

test('the adjacent-placeholder check names a new key and tolerates a retired one', () => {
    const allowed = ['Group: ${0}${1}', 'Retired: ${0}${1}'];
    const keys = ['Group: ${0}${1}', 'Apart: ${0} of ${1}', 'Plain caption'];
    assert.deepEqual(adjacentKeys([...keys, 'Spaced: ${0} ${1}']), ['Group: ${0}${1}', 'Spaced: ${0} ${1}']);
    // An allow-listed key that is gone is reported, not failed.
    assert.deepEqual(checkAdjacentKeys(keys, allowed), ['Retired: ${0}${1}']);
    // A planted adjacent key that is not allow-listed fails, and the message names it.
    assert.throws(() => checkAdjacentKeys([...keys, 'Planted: ${0}${1}'], allowed), error => error.message.includes('"Planted: ${0}${1}"'));
    assert.throws(() => checkAdjacentKeys([...keys, 'Planted: ${0}\n${1}'], allowed), assert.AssertionError);
    assert.deepEqual(checkAdjacentKeys([...keys, 'Planted: ${0}${1}'], [...allowed, 'Planted: ${0}${1}']), ['Retired: ${0}${1}']);
});

const builderScript = join(root, 'scripts', 'build-interface-locales.js');

function writeFixtureFile(scratch, file, text) {
    mkdirSync(dirname(join(scratch, file)), { recursive: true });
    writeFileSync(join(scratch, file), text);
}

function makeFixtureTree(files) {
    const scratch = mkdtempSync(join(tmpdir(), 'neconyan-l10n-collect-'));
    writeFixtureFile(scratch, 'public/locales/lang.json', JSON.stringify([{ lang: 'xx-yy', display: 'Test language' }]));
    writeFixtureFile(scratch, 'public/locales/xx-yy.json', '{}');
    writeFixtureFile(scratch, 'default/content/assistants/manifest.json', JSON.stringify({ personalities: [] }));
    for (const [file, text] of Object.entries(files)) {
        writeFixtureFile(scratch, file, text);
    }
    return scratch;
}

function listFixture(scratch) {
    const run = spawnSync(process.execPath, [builderScript, '--list'], {
        cwd: scratch,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, NECONYAN_TRANSLATION_COMMAND: '' },
    });
    assert.equal(run.status, 0, run.stderr);
    return new Set(JSON.parse(run.stdout));
}

test('scoped punctuation frames retain their numbered slots without creating ordinary matches', () => {
    const expected = {
        'scoped.creator.characters_and_tokens': '${0} · ${1}',
        'scoped.log.section_tokens': '${0}: ${1}',
        'scoped.games.chess_result_reason': '${0}. ${1}',
        'scoped.games.chess_result': '${0}.',
    };
    const files = {
        'public/scripts/controls.js': [
            'translate(\'${0} · ${1}\', \'ordinary.frame\');',
            'translate(\' · \', \'scoped.fixture.punctuation\');',
            'translate(\'${}\', \'scoped.fixture.empty_slot\');',
            'translate(\'${name}\', \'scoped.fixture.named_slot\');',
            'translate(\'Result\', \'scoped.fixture.result\');',
        ].join('\n'),
    };
    for (const file of ['creator/fields.js', 'extensions/third-party/Neconyan-Prompting-Lab/src/ui/log-tab.js', 'neconyan-conversation/games/captions.js']) {
        const path = 'public/scripts/' + file;
        files[path] = readFileSync(join(root, path), 'utf8');
    }
    const scratch = makeFixtureTree(files);
    try {
        const run = spawnSync(process.execPath, [builderScript, '--write-catalogue'], {
            cwd: scratch, encoding: 'utf8', env: { ...process.env, NECONYAN_TRANSLATION_COMMAND: '' },
        });
        assert.equal(run.status, 0, run.stderr);
        const result = JSON.parse(readFileSync(join(scratch, 'public/locales/neconyan/en.json'), 'utf8'));
        for (const [key, value] of Object.entries(expected)) {
            assert.equal(result[key], value, key);
            assert.ok(!Object.hasOwn(result, value), value);
        }
        for (const key of ['ordinary.frame', 'scoped.fixture.punctuation', 'scoped.fixture.empty_slot', 'scoped.fixture.named_slot']) {
            assert.ok(!Object.hasOwn(result, key), key);
        }
        assert.equal(result['scoped.fixture.result'], 'Result');
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
});

test('slash command help is collected from return values, arguments and choices', () => {
    // The texts start in lower case, so that no other rule can collect them.
    const scratch = makeFixtureTree({
        'public/scripts/commands.js': [
            'SlashCommandParser.addCommandObject(SlashCommand.fromProps({ name: \'one\', returns: \' the fixture return value \', unnamedArgumentList: [',
            '    new SlashCommandArgument(\'a fixture with {{input}} in braces\', [ARGUMENT_TYPE.STRING]),',
            '    new SlashCommandArgument(\'number\', [ARGUMENT_TYPE.NUMBER]),',
            '    new SlashCommandArgument(\'1 x 2\', [ARGUMENT_TYPE.NUMBER]),',
            '], namedArgumentList: [',
            '    new SlashCommandNamedArgument(\'fixture name\', \'a fixture named argument\', [ARGUMENT_TYPE.STRING], false, false, \'a fixture default\'),',
            '    new SlashCommandNamedArgument(\'flag\', \'true | false\', [ARGUMENT_TYPE.BOOLEAN]),',
            '], enumList: [new SlashCommandEnumValue(\'gt value\', \'fixture a > b (numbers)\')] }));',
            'SlashCommand.fromProps({ name: \'two\', returns: \'string\' });',
            'const elsewhere = { returns: \'a fixture property elsewhere\' };',
            'Tool.fromProps({ returns: \'a fixture tool result\' });',
        ].join('\n'),
        'public/scripts/extensions/third-party/Neconyan-Story-Mode/commands.js': [
            'SlashCommand.fromProps({ name: \'three\', returns: \'a fixture story result\', unnamedArgumentList: [new SlashCommandArgument(\'a fixture story argument\')] });',
            'const sentinel = \'Story fixture sentinel.\';',
        ].join('\n'),
    });
    try {
        const keys = listFixture(scratch);
        for (const key of ['the fixture return value', 'a fixture with {{input}} in braces', 'a fixture named argument', 'fixture a > b (numbers)', 'Story fixture sentinel.']) {
            assert.ok(keys.has(key), `missing command help: ${key}`);
        }
        for (const key of ['number', '1 x 2', 'fixture name', 'a fixture default', 'true | false', 'gt value', 'string', 'a fixture property elsewhere',
            'a fixture tool result', 'a fixture story result', 'a fixture story argument']) {
            assert.ok(!keys.has(key), `collected as command help: ${key}`);
        }
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
});

test('scoped keys are collected from hostTranslate and context.translate calls', () => {
    const scratch = makeFixtureTree({
        'public/scripts/scoped-calls.js': [
            'hostTranslate(\'Fixture more\', \'scoped.terminal.more\', { fallbackKey: \'Fixture more\' });',
            'const flat = ctx.translate?.(\'Fixture flat\', \'scoped.fixture.flat\', { fallbackKey: \'Fixture flat\' }) ?? \'\';',
            'hostTranslate(\'plain host words\', \'fixture.host\');',
            'ctx.translate(\'plain context words\', \'fixture.context\');',
            'hostTranslate(words, \'scoped.fixture.computed\');',
        ].join('\n'),
    });
    try {
        const keys = listFixture(scratch);
        for (const key of ['scoped.terminal.more', 'scoped.fixture.flat']) assert.ok(keys.has(key), `missing scoped key: ${key}`);
        for (const key of ['Fixture more', 'Fixture flat', 'fixture.host', 'fixture.context', 'plain host words', 'plain context words', 'scoped.fixture.computed']) {
            assert.ok(!keys.has(key), `unexpected key: ${key}`);
        }
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
});

test('model-only assistant knowledge files are excluded while quiet-context UI strings and AutoComplete counts remain', () => {
    const keys = new Set(collectedKeys());
    const en = JSON.parse(readFileSync(new URL('../public/locales/neconyan/en.json', import.meta.url), 'utf8'));
    for (const excluded of [
        'Schedules, reminders and quiet hours',
        'Memory Shard and hiding summarised messages',
        'First paws tour',
        'No matching verified section is available for this turn. Ask for the feature name or clarify the task before giving undocumented app instructions.',
    ]) {
        assert.ok(!keys.has(excluded), `model-only key leaked into --list: ${excluded}`);
        assert.ok(!Object.hasOwn(en, excluded), `model-only key leaked into en.json: ${excluded}`);
    }
    for (const retained of [
        'The account reset is complete.',
        'Connection profile reloaded',
        'Restore page-tour invitations you hid or already tried.',
    ]) {
        assert.ok(keys.has(retained), `expected UI key missing from --list: ${retained}`);
        assert.ok(Object.hasOwn(en, retained), `expected UI key missing from en.json: ${retained}`);
    }
    for (const [key, english] of Object.entries({
        'scoped.count.matches_one': '${0} match',
        'scoped.count.matches_other': '${0} matches',
    })) {
        assert.ok(keys.has(key), `missing autocomplete count in --list: ${key}`);
        assert.equal(en[key], english);
    }
    for (const legacy of ['1 match', '${0} matches']) {
        assert.ok(!keys.has(legacy), `autocomplete count collected as an ordinary caption: ${legacy}`);
    }

    const scratch = makeFixtureTree({
        'public/scripts/neconyan-assistant-knowledge/sample.js': 'export const topic = { title: \'Model only topic title\', content: \'Use <tag>fragment text\' };\n',
        'public/scripts/neconyan-assistant-knowledge.js': 'export const fallback = \'\\nModel fallback sentence.\';\n',
        'public/scripts/ui.js': 'export const dialog = { title: \'Visible dialog title\' };\n',
    });
    try {
        const fixtureKeys = listFixture(scratch);
        assert.ok(!fixtureKeys.has('Model only topic title'));
        assert.ok(!fixtureKeys.has('fragment text'));
        assert.ok(!fixtureKeys.has('Model fallback sentence.'));
        assert.ok(fixtureKeys.has('Visible dialog title'));
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
});

test('Regex Agent Themes style tokens are excluded at their source while visible captions remain', () => {
    // Frozen from the f6027086 inventory: 88 theme tokens and three renderer font stacks.
    const measured = [
        '#1f4fa8', '#3cf0dc', '#50ff8c', '#6a3fb8', '#8fd3ff', '#9cc3e6', '#9eff8a', '#c4ff4d', '#cfe8d6',
        '#cfe9ea', '#d2e8ee', '#d4e3ec', '#d5dde4', '#d6dccb', '#d9ebe8', '#dde6d5', '#e2ddd3', '#ead9c6',
        '#eadcc5', '#eadccb', '#ecdcd2', '#ece2ff', '#f0dfe0', '#f3dde6', '#f5e0dc', '#f7dfe5', '#ff5a4f',
        '#ff6fae', '#ff8a3d', '#ff944d', '#ff9a4d', '#ff9ce0', '#ff9fbd', '#ffae57', '0 0 16px 16px',
        '0 2px 6px rgba(80,70,0,0.10)', '0 3px 0 rgba(170,130,0,0.12)', '0 4px 0 rgba(20,2,8,0.35)',
        '0 6px 16px rgba(180,79,42,0.08)', '14px 0 14px 0', '18px 18px 40px 40px', '22px', '24px',
        '4px 4px 14px 14px', '4px 4px 16px 16px', '5px 5px 0 #ffd600', '6px 20px 6px 20px',
        '6px 6px 18px 18px', '8px 22px 8px 22px', 'Georgia,\'Times New Roman\',serif',
        'Impact,\'Arial Black\',sans-serif', 'Tahoma,sans-serif', 'rgba(0,0,0,0.14)', 'rgba(0,0,0,0.18)',
        'rgba(0,115,158,0.16)', 'rgba(10,122,154,0.18)', 'rgba(110,70,10,0.18)', 'rgba(124,196,255,0.24)',
        'rgba(124,214,200,0.22)', 'rgba(143,211,255,0.18)', 'rgba(154,95,0,0.16)', 'rgba(156,195,230,0.16)',
        'rgba(160,100,210,0.20)', 'rgba(169,214,140,0.20)', 'rgba(170,130,0,0.22)', 'rgba(176,102,255,0.30)',
        'rgba(178,66,14,0.16)', 'rgba(178,79,44,0.20)', 'rgba(180,79,42,0.16)', 'rgba(182,214,102,0.18)',
        'rgba(184,51,106,0.16)', 'rgba(190,132,255,0.24)', 'rgba(214,180,106,0.22)', 'rgba(217,162,115,0.20)',
        'rgba(217,169,95,0.22)', 'rgba(232,193,120,0.24)', 'rgba(255,111,174,0.22)', 'rgba(255,122,176,0.22)',
        'rgba(255,138,61,0.20)', 'rgba(255,159,189,0.22)', 'rgba(255,174,87,0.18)', 'rgba(255,255,255,0.10)',
        'rgba(31,111,176,0.16)', 'rgba(31,122,90,0.22)', 'rgba(31,79,168,0.22)', 'rgba(47,74,38,0.20)',
        'rgba(60,110,200,0.28)', 'rgba(60,160,255,0.20)', 'rgba(63,122,36,0.16)', 'rgba(72,226,196,0.20)',
        'rgba(80,255,140,0.18)',
    ];
    const keys = new Set(collectedKeys());
    assert.equal(new Set(measured).size, 91);
    assert.deepEqual(measured.filter(key => keys.has(key)), []);
    for (const caption of ['Cute & Soft', 'Marshmallow', 'Strawberry Milk']) assert.ok(keys.has(caption), caption);

    const source = 'public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src';
    const scratch = makeFixtureTree({
        [source + '/themes/sample.js']: [
            'const tokens = { ink: { label: \'Ink sample\', body: \'Shared caption\' }, line: { body: \'Line sample\' },',
            '    shadow: { body: \'Shadow sample\' }, radius: { body: \'22px\' } };',
            'const dialog = { body: \'Dialog body\', label: \'Visible tooltip\' };',
            'const family = { label: \'Cute & Soft\' };',
            'const explicit = { ink: { body: translate(\'English with ${0}\', \'scoped.fixture.kept\') }, line: { body: t`Tagged caption` } };',
        ].join('\n'),
        [source + '/render/chatroom.js']: 'const GEORGIA = \'Font stack one\', IMPACT = \'Font stack two\'; const css = { \'font-family\': \'Font stack three\' };',
        'public/scripts/dialog.js': 'const dialog = { body: \'Shared caption\' };',
    });
    try {
        const fixture = listFixture(scratch);
        for (const key of ['Ink sample', 'Line sample', 'Shadow sample', '22px', 'Font stack one', 'Font stack two', 'Font stack three', 'English with ${0}']) {
            assert.ok(!fixture.has(key), key);
        }
        for (const key of ['Dialog body', 'Visible tooltip', 'Cute & Soft', 'Shared caption', 'scoped.fixture.kept', 'Tagged caption']) {
            assert.ok(fixture.has(key), key);
        }
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
});

test('sortable and CSS-class placeholders are excluded while hyphenated UI placeholders and sortable error messages remain', () => {
    const keys = new Set(collectedKeys());
    const en = JSON.parse(readFileSync(new URL('../public/locales/neconyan/en.json', import.meta.url), 'utf8'));
    for (const excluded of [
        'ica--agent-card-placeholder',
        'ica--cdash-row-placeholder',
        'ica--tpanel-agent-placeholder',
        'neconyan-rail-placeholder',
    ]) {
        assert.ok(!keys.has(excluded), `CSS placeholder leaked into --list: ${excluded}`);
        assert.ok(!Object.hasOwn(en, excluded), `CSS placeholder leaked into en.json: ${excluded}`);
    }
    assert.ok(keys.has('The new order could not be saved. Try again.'));
    assert.ok(Object.hasOwn(en, 'The new order could not be saved. Try again.'));

    const scratch = makeFixtureTree({
        'public/scripts/sortable-ui.js': [
            'rows.sortable({ placeholder: \'my-slot-placeholder extra-class\', stop: () => toastr.error(err || \'Sortable error message.\') });',
            'const indirect = { placeholder: \'custom--drag-placeholder\', hint: \'Sortable file parsed sentinel.\' };',
            'const inputs = [{ placeholder: \'e-mail\' }, { placeholder: \'read-only\' }, { placeholder: \'Search items...\' }];',
        ].join('\n'),
    });
    try {
        const fixtureKeys = listFixture(scratch);
        assert.ok(!fixtureKeys.has('my-slot-placeholder extra-class'));
        assert.ok(!fixtureKeys.has('custom--drag-placeholder'));
        assert.ok(fixtureKeys.has('Sortable error message.'));
        assert.ok(fixtureKeys.has('Sortable file parsed sentinel.'));
        assert.ok(fixtureKeys.has('e-mail'));
        assert.ok(fixtureKeys.has('read-only'));
        assert.ok(fixtureKeys.has('Search items...'));
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
});

test('keyboard key lists are excluded while theme names and standalone labels remain', () => {
    const keys = new Set(collectedKeys());
    const en = JSON.parse(readFileSync(new URL('../public/locales/neconyan/en.json', import.meta.url), 'utf8'));
    for (const excluded of ['Escape', 'End']) {
        assert.ok(!keys.has(excluded), `keyboard key leaked into --list: ${excluded}`);
        assert.ok(!Object.hasOwn(en, excluded), `keyboard key leaked into en.json: ${excluded}`);
    }
    for (const retained of ['Amber Dusk', 'Witching Hour', 'Home']) {
        assert.ok(keys.has(retained), `expected UI key missing from --list: ${retained}`);
        assert.ok(Object.hasOwn(en, retained), `expected UI key missing from en.json: ${retained}`);
    }

    const scratch = makeFixtureTree({
        'public/scripts/keys-ui.js': [
            'const NAV = new Set([\'Escape\', \'Enter\', \'ArrowDown\', \'End\']);',
            'const PAGING = [\'PageUp\', \'PageDown\', \'Home\'];',
            'const THEMES = new Set([\'Amber Dusk\', \'Witching Hour\']);',
            'const LABELS = [\'Home\', \'Help\'];',
            'export const sentinel = \'Keyboard fixture sentinel.\';',
        ].join('\n'),
    });
    try {
        const fixtureKeys = listFixture(scratch);
        for (const excluded of ['Escape', 'End', 'PageUp', 'PageDown']) {
            assert.ok(!fixtureKeys.has(excluded), `unexpected keyboard key in fixture: ${excluded}`);
        }
        for (const retained of ['Amber Dusk', 'Witching Hour', 'Home', 'Help', 'Keyboard fixture sentinel.']) {
            assert.ok(fixtureKeys.has(retained), `missing positive sentinel in fixture: ${retained}`);
        }
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
});
