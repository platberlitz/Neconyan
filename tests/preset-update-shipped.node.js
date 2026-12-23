/** Runs the preset update against the versions that really ship: the archive, the current preset and their maps. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createMacroEnvironment } from '../src/macros/index.js';
import { hasPromptOptions, reconcilePromptOptions } from '../public/scripts/prompt-options.js';
import { buildManifest, composeUpdateMaps, mergePreset, recognisePreset, sameValue, updateNotice } from '../public/scripts/preset-update.js';

const CONTENT = fileURLToPath(new URL('../default/content', import.meta.url));
const read = file => JSON.parse(readFileSync(path.join(CONTENT, file), 'utf8'));
const record = read('preset-families.json');
const family = record.families.find(entry => entry.id === 'pura-director');
const version = name => family.versions.find(entry => entry.version === name);
const preset = name => read(version(name).file);
const maps = composeUpdateMaps(family.steps, '16.0', '17.0');
const origin = { family: family.id, version: '17.0' };
const manifest = buildManifest([{ ...family, versions: family.versions.map(entry => ({ ...entry, preset: read(entry.file) })) }]);

const plain = text => String(text ?? '').replace(/[\u2018\u2019]/g, '\'');
const byId = (value, id) => value.prompts.find(prompt => prompt.identifier === id);
const byName = (value, name) => {
    const found = value.prompts.filter(prompt => plain(prompt.name) === name || plain(prompt.name).endsWith(` ${name}`));
    assert.equal(found.length, 1, `one prompt named ${name}`);
    return found[0];
};
const orderOf = value => value.prompt_order.find(entry => Number(entry.character_id) === 100001).order;
const rowOf = (value, id) => orderOf(value).find(row => row.identifier === id);
const optionsOn = prompt => prompt.neconyan_options.sets.flatMap(set => set.options.filter(option => option.on).map(option => option.id));
const update = (mine, choices = {}) => mergePreset({ base: preset('16.0'), mine, incoming: preset('17.0'), maps, choices, origin });
const target = set => Object.values(maps.movedToOptions).find(entry => entry.set === set).prompt;
const movedRow = (set, option) => Object.entries(maps.movedToOptions).find(([, entry]) => entry.set === set && entry.option === option)[0];

/** What the switched-on prompts leave in the preset's variables, in list order, as a send does. */
function variables(value, ...names) {
    const environment = createMacroEnvironment({
        env: { char: 'Alex', user: 'Jordan' },
        variables: { local: new Map(), global: new Map() },
        chat: [],
        chatMetadata: {},
        powerUser: { instruct: { enabled: false }, sysprompt: { enabled: false }, context: { example_separator: '', chat_start: '' } },
    });
    for (const row of orderOf(value)) if (row.enabled) environment.evaluate(byId(value, row.identifier)?.content ?? '', { legacy: false });
    return names.map(name => environment.evaluate(`{{getvar::${name}}}`, { legacy: false }).trim());
}

describe('Pura\'s Director Preset 16.0 to 17.0, as shipped', () => {
    test('the archive and the bundled preset match the record', () => {
        for (const entry of family.versions) {
            assert.equal(createHash('sha256').update(readFileSync(path.join(CONTENT, entry.file))).digest('hex'), entry.sha256, entry.name);
        }
    });

    test('the untouched 16.0 is offered 17.0 and 17.0 is not', () => {
        const old = recognisePreset(preset('16.0'), 'Renamed by me', manifest);
        assert.deepEqual([old.version, old.status, updateNotice(old)?.to], ['16.0', 'older', '17.0']);
        assert.equal(recognisePreset(preset('17.0'), version('17.0').name, manifest).status, 'current');
        assert.equal(recognisePreset(read('presets/openai/The Ethereality Express 1.1.json'), 'The Ethereality Express 1.1', manifest), null);
    });

    test('a 17.0 saved before its readme was reworded gets no notice', () => {
        const mine = preset('17.0');
        const readme = mine.prompts.find(prompt => prompt.name.includes('README'));
        readme.content += '\nAn earlier wording.';
        const unstamped = structuredClone(mine);
        delete unstamped.extensions.neconyan_preset_origin;
        for (const copy of [mine, unstamped]) {
            const found = recognisePreset(copy, 'Renamed by me', manifest);
            assert.deepEqual([found.version, found.status, updateNotice(found)], ['17.0', 'current', null]);
        }
    });

    test('a 16.0 copy without the rows 17.0 dropped is still a 16.0 copy', () => {
        const mine = preset('16.0');
        const dropped = new Set(Object.keys(maps.movedToOptions));
        mine.prompts = mine.prompts.filter(prompt => !dropped.has(prompt.identifier));
        for (const list of mine.prompt_order) list.order = list.order.filter(row => !dropped.has(row.identifier));
        assert.equal(recognisePreset(mine, 'Short copy', manifest).version, '16.0');
    });

    test('an untouched copy becomes exactly 17.0 with nothing to answer', () => {
        const merge = update(preset('16.0'));
        assert.equal(merge.counts.open, 0);
        assert.deepEqual(merge.result, preset('17.0'));
        assert.ok(JSON.stringify(merge.result) === JSON.stringify(preset('17.0')), 'the saved file is the same too');
    });

    test('an edited copy keeps every edit, and a second update finds nothing', () => {
        const mine = preset('16.0');
        const names = { nsfw: 'nsfw', custom: 'enhanceDefinitions' };
        byId(mine, 'main').content = byId(mine, 'main').content.split('\n').map(line => `${line} (mine)`).join('\n');
        byId(mine, names.custom).content = '{{setvar::custom::Always describe the weather.}}';
        const formatting = byName(mine, 'Formatting');
        formatting.content += '\n- Mine.';
        const genre = byId(mine, family.steps[0].keptIdentifiers.genre);
        genre.content = '{{setvar::genre::Cosy mystery.}}';
        const own = { identifier: 'my-own', name: 'My rules', role: 'system', content: 'No time skips.', system_prompt: false, marker: false };
        mine.prompts.push(own);
        orderOf(mine).splice(3, 0, { identifier: own.identifier, enabled: true });
        Object.assign(mine, { temperature: 0.42, openai_max_tokens: 1234 });
        const before = JSON.stringify(mine);

        const merge = update(mine);
        assert.equal(JSON.stringify(mine), before, 'my preset is not changed');
        for (const id of ['main', names.custom, formatting.identifier, genre.identifier, own.identifier]) {
            assert.equal(byId(merge.result, id).content, byId(mine, id).content, id);
        }
        assert.equal(merge.result.temperature, 0.42);
        assert.equal(merge.result.openai_max_tokens, 1234);
        assert.equal(rowOf(merge.result, own.identifier).enabled, true);
        for (const id of ['main', names.custom, genre.identifier]) {
            const conflict = merge.items.find(item => item.key === `prompt:${id}:content`);
            assert.deepEqual([conflict.state, conflict.resolution, conflict.chosen], ['conflict', 'mine', false], id);
        }
        const taken = update(mine, { 'prompt:main:content': 'incoming' });
        assert.equal(byId(taken.result, 'main').content, byId(preset('17.0'), 'main').content);

        const again = mergePreset({ base: preset('17.0'), mine: merge.result, incoming: preset('17.0'), origin });
        assert.equal(again.counts.open, 0);
        assert.ok(sameValue(again.result, merge.result));
        assert.equal(recognisePreset(merge.result, 'Anything', manifest).status, 'current');
    });

    test('my switches move to the options that replaced the rows', () => {
        const mine = preset('16.0');
        for (const [set, option] of [['length', 'long'], ['voice', 'kafka'], ['writefor', 'write']]) {
            for (const [id, entry] of Object.entries(maps.movedToOptions)) if (entry.set === set) rowOf(mine, id).enabled = entry.option === option;
        }
        const merge = update(mine);
        assert.equal(merge.counts.open, 0);
        assert.deepEqual(['length', 'voice', 'writefor'].map(set => optionsOn(byId(merge.result, target(set)))), [['long'], ['kafka'], ['write']]);
        for (const id of Object.keys(maps.movedToOptions)) assert.equal(byId(merge.result, id), undefined);
    });

    test('with two exclusive rows on, the lower one counts, as it did when sent', () => {
        const mine = preset('16.0');
        rowOf(mine, movedRow('length', 'flexible')).enabled = true;
        rowOf(mine, movedRow('length', 'medium')).enabled = true;
        assert.deepEqual(optionsOn(byId(update(mine).result, target('length'))), ['medium']);
    });

    test('a rewritten Length row is still what gets sent', () => {
        const mine = preset('16.0');
        for (const [id, entry] of Object.entries(maps.movedToOptions)) if (entry.set === 'length') rowOf(mine, id).enabled = entry.option === 'medium';
        byId(mine, movedRow('length', 'medium')).content = '{{setvar::length::End after 6 paragraphs, my way.}}';
        const merge = update(mine);
        assert.equal(merge.counts.needsLook, 1);
        assert.deepEqual(optionsOn(byId(merge.result, target('length'))), []);
        assert.deepEqual(variables(merge.result, 'length'), ['End after 6 paragraphs, my way.']);
    });

    test('a prompt of mine that sets the length wins over the new row, as it did before', () => {
        for (const spot of ['top', 'end']) {
            const mine = preset('16.0');
            mine.prompts.push({ identifier: 'my-length', name: 'My length', role: 'system', content: '{{setvar::length::One line only.}}', system_prompt: false, marker: false });
            for (const [id, entry] of Object.entries(maps.movedToOptions)) if (entry.set === 'length') rowOf(mine, id).enabled = false;
            const order = orderOf(mine);
            order.splice(spot === 'top' ? 0 : order.length, 0, { identifier: 'my-length', enabled: true });
            assert.deepEqual(variables(mine, 'length'), ['One line only.']);
            assert.deepEqual(variables(update(mine).result, 'length'), ['One line only.'], spot);
        }
    });

    test('option prompts stay in step with their switches, whichever side is taken', () => {
        const mine = preset('16.0');
        rowOf(mine, movedRow('voice', 'camus')).enabled = true;
        for (const choices of [{}, { '*': 'incoming' }]) {
            const prompts = update(mine, choices).result.prompts.filter(hasPromptOptions);
            assert.ok(prompts.length >= 5);
            for (const prompt of prompts) assert.equal(reconcilePromptOptions(structuredClone(prompt)), false, prompt.name);
        }
    });

    test('without an original nothing of mine changes and new prompts arrive switched off', () => {
        const mine = preset('16.0');
        byId(mine, 'main').content += '\nMine.';
        const merge = mergePreset({ mine, incoming: preset('17.0'), maps: composeUpdateMaps(family.steps, null, '17.0'), origin });
        for (const prompt of mine.prompts) assert.equal(byId(merge.result, prompt.identifier).content, prompt.content, prompt.name);
        for (const row of orderOf(mine)) assert.equal(rowOf(merge.result, row.identifier).enabled, row.enabled);
        for (const set of ['length', 'voice', 'writefor']) assert.equal(rowOf(merge.result, target(set)).enabled, false);
        assert.deepEqual(variables(merge.result, 'length', 'writefor', 'narration'), variables(mine, 'length', 'writefor', 'narration'));
    });
});
