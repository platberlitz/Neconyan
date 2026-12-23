/* global globalThis */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { settingsToUpdate } from '../public/scripts/chat-preset-mapping.js';
import { setConfigFilePath } from '../src/util.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
setConfigFilePath(path.join(REPO_ROOT, 'default/config.yaml'));

const contentManager = await import('../src/endpoints/content-manager.js');
const { USER_DIRECTORY_TEMPLATE } = await import('../src/constants.js');
const { resolvePresetSettingPairs } = await import('../scripts/sync-default-chat-preset.js');

function makeUserDirectories(root) {
    const dirs = { root };
    for (const [key, rel] of Object.entries(USER_DIRECTORY_TEMPLATE)) {
        const full = path.join(root, rel);
        fs.mkdirSync(full, { recursive: true });
        dirs[key] = full;
    }
    return dirs;
}

test('new account seeding installs Pura 17.0 with all 43 mapped settings and excludes archive files', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pura-seed-new-'));
    const prevDataRoot = globalThis.DATA_ROOT;
    globalThis.DATA_ROOT = tempRoot;
    try {
        const dirs = makeUserDirectories(path.join(tempRoot, 'new-user'));
        await contentManager.checkForNewContent([dirs]);

        const seededPresets = fs.readdirSync(dirs.openAI_Settings);
        assert.ok(seededPresets.includes('Pura\'s Director Preset 17.0.json'), 'missing active 17.0 preset');
        assert.ok(!seededPresets.includes('Pura\'s Director Preset 16.0.json'), '16.0 must not be seeded for new accounts');
        assert.ok(!seededPresets.includes('preset-families.json'), 'preset-families.json must not be seeded into user folder');

        const defaultSettings = JSON.parse(fs.readFileSync(path.join(dirs.root, 'settings.json'), 'utf8'));
        const preset17 = JSON.parse(fs.readFileSync(path.join(dirs.openAI_Settings, 'Pura\'s Director Preset 17.0.json'), 'utf8'));
        assert.equal(defaultSettings.oai_settings.preset_settings_openai, 'Pura\'s Director Preset 17.0');

        const pairs = resolvePresetSettingPairs(preset17);
        assert.equal(pairs.length, 43);
        for (const [presetKey, settingKey] of pairs) {
            assert.equal(Object.hasOwn(settingsToUpdate, presetKey), true);
            assert.deepEqual(defaultSettings.oai_settings[settingKey], preset17[presetKey], `new account mismatch on ${settingKey}`);
        }
        assert.deepEqual(defaultSettings.oai_settings.extensions?.neconyan_preset_origin, { family: 'pura-director', version: '17.0' });
    } finally {
        globalThis.DATA_ROOT = prevDataRoot;
        fs.rmSync(tempRoot, { recursive: true, force: true });
    }
});

test('seeding leaves existing accounts on untouched 16.0, edited 16.0, or another preset completely intact', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pura-seed-existing-'));
    const prevDataRoot = globalThis.DATA_ROOT;
    globalThis.DATA_ROOT = tempRoot;
    const archive16 = fs.readFileSync(path.join(REPO_ROOT, 'default/content/preset-archive/Pura\'s Director Preset 16.0.json'), 'utf8');
    try {
        const untouchedDirs = makeUserDirectories(path.join(tempRoot, 'untouched-16'));
        const editedDirs = makeUserDirectories(path.join(tempRoot, 'edited-16'));
        const otherDirs = makeUserDirectories(path.join(tempRoot, 'other-preset'));

        const untouchedSettings = JSON.stringify({ oai_settings: { preset_settings_openai: 'Pura\'s Director Preset 16.0', prompts: [{ identifier: 'custom', content: 'untouched' }] } }, null, 4);
        const edited16Json = JSON.stringify({ ...JSON.parse(archive16), openai_max_tokens: 12345 }, null, 4);
        const editedSettings = JSON.stringify({ oai_settings: { preset_settings_openai: 'Pura\'s Director Preset 16.0', openai_max_tokens: 12345, custom_personal_note: 'keep-me' } }, null, 4);
        const otherSettings = JSON.stringify({ oai_settings: { preset_settings_openai: 'The Ethereality Express 1.1', personal_option: true } }, null, 4);

        fs.writeFileSync(path.join(untouchedDirs.root, 'settings.json'), untouchedSettings);
        fs.writeFileSync(path.join(untouchedDirs.openAI_Settings, 'Pura\'s Director Preset 16.0.json'), archive16);
        fs.writeFileSync(path.join(editedDirs.root, 'settings.json'), editedSettings);
        fs.writeFileSync(path.join(editedDirs.openAI_Settings, 'Pura\'s Director Preset 16.0.json'), edited16Json);
        fs.writeFileSync(path.join(otherDirs.root, 'settings.json'), otherSettings);

        await contentManager.checkForNewContent([untouchedDirs, editedDirs, otherDirs]);

        assert.equal(fs.readFileSync(path.join(untouchedDirs.root, 'settings.json'), 'utf8'), untouchedSettings);
        assert.equal(fs.readFileSync(path.join(untouchedDirs.openAI_Settings, 'Pura\'s Director Preset 16.0.json'), 'utf8'), archive16);
        assert.equal(fs.readFileSync(path.join(editedDirs.root, 'settings.json'), 'utf8'), editedSettings);
        assert.equal(fs.readFileSync(path.join(editedDirs.openAI_Settings, 'Pura\'s Director Preset 16.0.json'), 'utf8'), edited16Json);
        assert.equal(fs.readFileSync(path.join(otherDirs.root, 'settings.json'), 'utf8'), otherSettings);
    } finally {
        globalThis.DATA_ROOT = prevDataRoot;
        fs.rmSync(tempRoot, { recursive: true, force: true });
    }
});

test('seeding never replaces an earlier 17.0 file, edited or not, even when the bundled copy is newer', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pura-seed-earlier-17-'));
    const prevDataRoot = globalThis.DATA_ROOT;
    globalThis.DATA_ROOT = tempRoot;
    const name = 'Pura\'s Director Preset 17.0';
    const bundled = fs.readFileSync(path.join(REPO_ROOT, `default/content/presets/openai/${name}.json`), 'utf8');
    try {
        const earlier = JSON.parse(bundled);
        earlier.prompts.find(prompt => prompt.name === '!README!').content = '{{// An earlier readme }}{{trim}}';
        const edited = structuredClone(earlier);
        edited.prompts.find(prompt => prompt.identifier === 'main').content += '\nMy own line.';

        const accounts = [];
        for (const [label, preset] of Object.entries({ earlier, edited })) {
            for (const logged of [true, false]) {
                const dirs = makeUserDirectories(path.join(tempRoot, `${label}-${logged ? 'logged' : 'unlogged'}`));
                if (logged) await contentManager.checkForNewContent([dirs]);
                const presetFile = path.join(dirs.openAI_Settings, `${name}.json`);
                const settingsFile = path.join(dirs.root, 'settings.json');
                const presetText = JSON.stringify(preset, null, 4);
                const settingsText = JSON.stringify({ oai_settings: { preset_settings_openai: name, prompts: preset.prompts } }, null, 4);
                assert.notEqual(presetText, bundled);
                fs.writeFileSync(presetFile, presetText);
                fs.writeFileSync(settingsFile, settingsText);
                accounts.push({ dirs, presetFile, settingsFile, presetText, settingsText });
            }
        }

        await contentManager.checkForNewContent(accounts.map(account => account.dirs));

        for (const { presetFile, settingsFile, presetText, settingsText } of accounts) {
            assert.equal(fs.readFileSync(presetFile, 'utf8'), presetText);
            assert.equal(fs.readFileSync(settingsFile, 'utf8'), settingsText);
        }
    } finally {
        globalThis.DATA_ROOT = prevDataRoot;
        fs.rmSync(tempRoot, { recursive: true, force: true });
    }
});
