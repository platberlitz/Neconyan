import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { settingsToUpdate } from '../public/scripts/chat-preset-mapping.js';
import { compilePromptOptions, normalisePromptOptions, promptOptionsTemplate } from '../public/scripts/prompt-options.js';
import { createMacroEnvironment } from '../src/macros/index.js';
import {
    DEFAULT_PRESET_NAME,
    applyPresetToDefaultSettings,
    diffOaiSettingsKeys,
    formatDefaultSettings,
    resolvePresetSettingPairs,
} from '../scripts/sync-default-chat-preset.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APPROVED_17_SHA256 = '57b4ffb6a7fe22ada7076933bfd0e0a611faea6d92d12f76034f3b6ba88f4da0';
const ARCHIVED_16_SHA256 = '5e9078e68dcb1baa552b6c3b05e54cf83c0cc638c926e5a6edad66a0ea40b91b';
const LIVING_WORLD = [
    '# Living World',
    '- Fill the world with people in the middle of their own day. They run errands, gossip, haggle, complain about the weather, laugh at their own jokes, and carry on with their lives around {{user}}.',
    '- NPCs approach {{user}} for ordinary reasons: small talk, a favour, directions, a compliment, a shared grumble, plain curiosity.',
    '- A mundane encounter is complete in itself. Play it for its warmth, humour, awkwardness, or texture, and keep the plot exactly where it stood.',
    '- Give familiar faces continuity. They remember {{user}}, pick up earlier small talk, and arrive with news of their own day.',
    '- Match these encounters to the place and moment: busy, relaxed settings bring them often, while urgent, private, or isolated scenes keep their focus.',
].join('\n');
const GENRE_ID = 'b9ad318c-2c1a-4eab-8295-9d9501ad2812';
const VOICE_ID = '6ae1f674-9137-45d7-a7c0-4c9f17e8ebe4';
const WRITEFOR_ID = '009f404c-8b9b-41b7-a3c2-e3c6ce64a433';
const LENGTH_ID = '812bbbda-19be-4693-902f-a34a39857d93';

function sha256(filePath) {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function readJson(relPath) {
    return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8'));
}

function findPrompt(preset, identifier) {
    const prompt = preset.prompts.find(p => p.identifier === identifier);
    assert.ok(prompt, `Missing prompt ${identifier}`);
    return prompt;
}

function evaluatePuraFlow(preset, { legacy, genreOn, paceOn, voiceOn, customOn }) {
    const env = createMacroEnvironment({
        names: { char: 'Alex', user: 'Jordan' },
        variables: { local: new Map(), global: new Map() },
        chat: [],
        chatMetadata: {},
        powerUser: { instruct: { enabled: false }, sysprompt: { enabled: false }, context: { example_separator: '', chat_start: '' } },
    });

    const genre = structuredClone(findPrompt(preset, GENRE_ID));
    for (const set of genre.neconyan_options.sets) {
        if (set.id === 'genre') {
            for (const opt of set.options) opt.on = genreOn.includes(opt.id);
        } else if (set.id === 'pacing') {
            for (const opt of set.options) opt.on = paceOn === opt.id;
        }
    }
    const genreCompiled = compilePromptOptions(promptOptionsTemplate(genre.content, genre.neconyan_options), genre.neconyan_options);

    const voice = structuredClone(findPrompt(preset, VOICE_ID));
    for (const set of voice.neconyan_options.sets) {
        for (const opt of set.options) opt.on = voiceOn === opt.id;
    }
    const voiceCompiled = compilePromptOptions(promptOptionsTemplate(voice.content, voice.neconyan_options), voice.neconyan_options);

    const custom = structuredClone(findPrompt(preset, 'enhanceDefinitions'));
    for (const set of custom.neconyan_options.sets) {
        for (const opt of set.options) opt.on = customOn;
    }
    const customCompiled = compilePromptOptions(promptOptionsTemplate(custom.content, custom.neconyan_options), custom.neconyan_options);

    const main = findPrompt(preset, 'main');
    const opts = { legacy };
    env.evaluate(genreCompiled.content, opts);
    env.evaluate(voiceCompiled.content, opts);
    if (customOn) env.evaluate(customCompiled.content, opts);
    return env.evaluate(main.content, opts);
}

test('active Pura 17.0 and archived 16.0 match exact approved hashes and layout', () => {
    const activePath = path.join(REPO_ROOT, 'default/content/presets/openai/Pura\'s Director Preset 17.0.json');
    const archivePath = path.join(REPO_ROOT, 'default/content/preset-archive/Pura\'s Director Preset 16.0.json');
    const oldActivePath = path.join(REPO_ROOT, 'default/content/presets/openai/Pura\'s Director Preset 16.0.json');

    assert.equal(fs.existsSync(oldActivePath), false, '16.0 must not remain in active openai presets');
    assert.equal(sha256(activePath), APPROVED_17_SHA256);
    assert.equal(sha256(archivePath), ARCHIVED_16_SHA256);

    const archived = JSON.parse(fs.readFileSync(archivePath, 'utf8'));
    assert.equal(archived.extensions?.neconyan_preset_origin, undefined, 'archived 16.0 must stay unstamped');

    const active = JSON.parse(fs.readFileSync(activePath, 'utf8'));
    assert.deepEqual(active.extensions?.neconyan_preset_origin, { family: 'pura-director', version: '17.0' });
    assert.equal(active.prompts.length, 32);
    assert.equal(active.prompt_order.find(o => o.character_id === 100001)?.order.length, 32);
});

test('content index and preset family record point cleanly at 17.0 and archive 16.0', () => {
    const rawIndex = fs.readFileSync(path.join(REPO_ROOT, 'default/content/index.json'), 'utf8');
    const index = JSON.parse(rawIndex);
    const openaiEntries = index.filter(item => item.type === 'openai_preset').map(item => item.filename);

    assert.ok(openaiEntries.includes('presets/openai/Pura\'s Director Preset 17.0.json'));
    assert.ok(!openaiEntries.includes('presets/openai/Pura\'s Director Preset 16.0.json'));
    assert.equal(rawIndex.includes('preset-archive'), false);
    assert.equal(rawIndex.includes('preset-families.json'), false);

    const families = readJson('default/content/preset-families.json');
    assert.equal(families.version, 1);
    assert.equal(families.originField, 'extensions.neconyan_preset_origin');
    const pura = families.families.find(f => f.id === 'pura-director');
    assert.ok(pura);
    assert.equal(pura.latest, '17.0');
    const v16 = pura.versions.find(v => v.version === '16.0');
    const v17 = pura.versions.find(v => v.version === '17.0');
    assert.ok(v16 && v17);
    assert.equal(v16.file, 'preset-archive/Pura\'s Director Preset 16.0.json');
    assert.equal(v16.bundled, false);
    assert.equal(v16.sha256, ARCHIVED_16_SHA256);
    assert.equal(v17.file, 'presets/openai/Pura\'s Director Preset 17.0.json');
    assert.equal(v17.bundled, true);
    assert.equal(v17.sha256, APPROVED_17_SHA256);
});

test('approved Pura 17.0 wording, options structure, and round-trip stay exact', () => {
    const preset = readJson('default/content/presets/openai/Pura\'s Director Preset 17.0.json');

    const main = findPrompt(preset, 'main').content;
    const [before, after, ...rest] = main.split(`\n\n${LIVING_WORLD}\n\n`);
    assert.deepEqual(rest, []);
    assert.equal(before.slice(before.lastIndexOf('\n# ') + 1).split('\n')[0], '# Narration and Environment');
    assert.ok(after.startsWith('# Tone and Options\n'));

    const genre = findPrompt(preset, GENRE_ID);
    const genreSet = genre.neconyan_options.sets.find(s => s.id === 'genre');
    const paceSet = genre.neconyan_options.sets.find(s => s.id === 'pacing');
    assert.equal(genreSet.pick, 'any');
    assert.equal(genreSet.options.length, 9);
    assert.equal(genreSet.options.filter(o => o.on).map(o => o.id).join(','), 'adaptive');
    assert.equal(paceSet.pick, 'one');
    assert.equal(paceSet.options.length, 2);
    assert.equal(paceSet.options.filter(o => o.on).length, 0);

    const writefor = findPrompt(preset, WRITEFOR_ID);
    assert.equal(writefor.neconyan_options.sets[0].options.some(o => o.name === 'Don’t Write for User'), true);
    assert.equal(writefor.neconyan_options.sets[0].options.some(o => o.name === 'User Is Not A Character'), true);
    assert.equal(findPrompt(preset, LENGTH_ID).neconyan_options.sets[0].options.length, 4);
    assert.equal(findPrompt(preset, VOICE_ID).neconyan_options.sets[0].options.length, 9);

    const custom = findPrompt(preset, 'enhanceDefinitions');
    assert.equal(custom.name, 'Optional User Instructions');
    assert.match(custom.content, /muffin is buttered/);

    const prefill = preset.prompts.find(p => p.name === 'Gamestate Prefill');
    assert.ok(prefill);
    assert.match(prefill.content, /\{\{\/\/.*\}\}\{\{trim\}\}\n<think>\nBEGIN GAMESTATE/);

    for (const id of ['enhanceDefinitions', WRITEFOR_ID, GENRE_ID, LENGTH_ID, VOICE_ID]) {
        const original = findPrompt(preset, id);
        const draft = normalisePromptOptions(original.neconyan_options);
        const compiled = compilePromptOptions(promptOptionsTemplate(original.content, draft), draft);
        assert.equal(compiled.content, original.content, `content round-trip failed for ${id}`);
        assert.deepEqual(compiled.options, original.neconyan_options, `options round-trip failed for ${id}`);
    }
});

test('unmodified Pura 17.0 prompts match in modern and legacy macro modes with zero leaked syntax', () => {
    const preset = readJson('default/content/presets/openai/Pura\'s Director Preset 17.0.json');
    const scenarios = [
        { name: 'default', genreOn: ['adaptive'], paceOn: null, voiceOn: null, customOn: false },
        { name: 'all+slow+custom+random', genreOn: ['adaptive', 'comedy', 'romance', 'horror', 'mystery', 'thriller', 'fantasy', 'scifi', 'sliceoflife'], paceOn: 'slowburn', voiceOn: 'random', customOn: true },
        { name: 'none', genreOn: [], paceOn: null, voiceOn: null, customOn: false },
        { name: 'pace-only-fast', genreOn: [], paceOn: 'fast', voiceOn: null, customOn: false },
    ];

    for (const scenario of scenarios) {
        const modern = evaluatePuraFlow(preset, { ...scenario, legacy: false });
        const legacy = evaluatePuraFlow(preset, { ...scenario, legacy: true });

        for (const [mode, output] of [['modern', modern], ['legacy', legacy]]) {
            assert.doesNotMatch(output, /\{\{#if|\{\{\/if\}\}|\{\{setvar::|\{\{getvar::|\{\{random::/, `${scenario.name} (${mode}) leaked macro syntax`);
            assert.ok(output.includes(LIVING_WORLD.replaceAll('{{user}}', 'Jordan')), `${scenario.name} (${mode}) changed the Living World section`);
            if (scenario.name === 'none') {
                assert.equal(output.includes('## Genre'), false, `${scenario.name} (${mode}) emitted bare Genre heading`);
            } else if (scenario.name === 'pace-only-fast') {
                assert.ok(output.includes('## Genre'), `${scenario.name} (${mode}) omitted Genre heading for pace-only`);
                assert.match(output, /Pacing:\s*fast/i, `${scenario.name} (${mode}) dropped fast pacing`);
            } else if (scenario.name === 'default') {
                assert.ok(output.includes('## Genre'), `${scenario.name} (${mode}) omitted Genre heading`);
                assert.ok(output.includes('An immersive literary narrative'), `${scenario.name} (${mode}) dropped Adaptive Story Tone`);
            } else {
                assert.ok(output.includes('## Genre'), `${scenario.name} (${mode}) omitted Genre heading`);
                assert.match(output, /Slow[\s-]burn|slow burn|deliberate pacing/i, `${scenario.name} (${mode}) dropped slow burn pacing`);
                assert.match(output, /muffin is buttered/, `${scenario.name} (${mode}) dropped Optional User Instructions`);
                assert.match(output, /will(?: not)? ask you if your muffin is buttered/, `${scenario.name} (${mode}) failed nested random`);
            }
        }
    }
});

test('default settings seed stays in lockstep with Pura 17.0 and sync script rejects bad mappings', () => {
    const rawSettings = fs.readFileSync(path.join(REPO_ROOT, 'default/content/settings.json'), 'utf8');
    const settings = JSON.parse(rawSettings);
    const preset = readJson('default/content/presets/openai/Pura\'s Director Preset 17.0.json');

    const pairs = resolvePresetSettingPairs(preset);
    assert.equal(pairs.length, 43);
    assert.equal(settings.oai_settings.preset_settings_openai, DEFAULT_PRESET_NAME);

    const expected = applyPresetToDefaultSettings(settings, preset, DEFAULT_PRESET_NAME);
    assert.deepEqual(diffOaiSettingsKeys(settings, expected), []);
    assert.equal(formatDefaultSettings(expected, rawSettings), rawSettings);
    assert.match(rawSettings, /"temp_openai": 1\.0,/);

    for (const [presetKey, settingKey] of pairs) {
        assert.equal(Object.hasOwn(settingsToUpdate, presetKey), true);
        assert.deepEqual(settings.oai_settings[settingKey], preset[presetKey], `seed drift on ${settingKey}`);
    }

    assert.throws(() => resolvePresetSettingPairs({ bogus_unmapped_key: 1 }), /unmapped/i);

    const openaiSource = fs.readFileSync(path.join(REPO_ROOT, 'public/scripts/openai.js'), 'utf8');
    assert.match(openaiSource, /preset_settings_openai:\s*'Pura\\'s Director Preset 17\.0'/);

    const enLocale = readJson('public/locales/neconyan/en.json');
    assert.equal(enLocale['Pura\'s Director Preset 16.0'], 'Pura\'s Director Preset 16.0');
    assert.equal(enLocale['Pura\'s Director Preset 17.0'], 'Pura\'s Director Preset 17.0');
});
