#!/usr/bin/env node
/**
 * Copies the active bundled Chat Completion preset into default/content/settings.json
 * so new accounts start with the exact same preset state as selecting it from the list.
 *
 * Usage:
 *   node scripts/sync-default-chat-preset.js          # write default/content/settings.json
 *   node scripts/sync-default-chat-preset.js --check  # exit 1 if settings.json is out of sync
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { settingsToUpdate } from '../public/scripts/chat-preset-mapping.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_PRESET_NAME = 'Pura\'s Director Preset 17.0';
export const DEFAULT_PRESET_PATH = path.join(REPO_ROOT, 'default', 'content', 'presets', 'openai', `${DEFAULT_PRESET_NAME}.json`);
export const DEFAULT_SETTINGS_PATH = path.join(REPO_ROOT, 'default', 'content', 'settings.json');
export const DEFAULT_INDEX_PATH = path.join(REPO_ROOT, 'default', 'content', 'index.json');

/**
 * Validates every top-level preset key against `settingsToUpdate` and returns
 * ordered `[presetKey, settingKey]` pairs. Fails on unknown or duplicate mappings.
 * @param {Record<string, unknown>} preset
 * @returns {Array<[string, string]>}
 */
export function resolvePresetSettingPairs(preset) {
    if (!preset || typeof preset !== 'object' || Array.isArray(preset)) {
        throw new Error('Preset JSON must be a plain object.');
    }
    const pairs = [];
    const seenTargets = new Map();
    const unknownKeys = [];
    const duplicateTargets = [];

    for (const presetKey of Object.keys(preset)) {
        if (!Object.hasOwn(settingsToUpdate, presetKey)) {
            unknownKeys.push(presetKey);
            continue;
        }
        const entry = settingsToUpdate[presetKey];
        if (!Array.isArray(entry) || typeof entry[1] !== 'string' || !entry[1]) {
            throw new Error(`Invalid settingsToUpdate mapping for preset key "${presetKey}".`);
        }
        const settingKey = entry[1];
        if (seenTargets.has(settingKey)) {
            duplicateTargets.push(`${presetKey} and ${seenTargets.get(settingKey)} -> ${settingKey}`);
            continue;
        }
        seenTargets.set(settingKey, presetKey);
        pairs.push([presetKey, settingKey]);
    }

    if (unknownKeys.length > 0) {
        throw new Error(`Preset contains unmapped top-level keys: ${unknownKeys.join(', ')}`);
    }
    if (duplicateTargets.length > 0) {
        throw new Error(`Preset maps multiple keys to the same setting: ${duplicateTargets.join('; ')}`);
    }
    return pairs;
}

/**
 * Returns a copy of `settings` with `oai_settings.preset_settings_openai` and every
 * mapped top-level key from `preset` applied, leaving unrelated keys untouched.
 * @param {Record<string, any>} settings
 * @param {Record<string, unknown>} preset
 * @param {string} presetName
 * @returns {Record<string, any>}
 */
export function applyPresetToDefaultSettings(settings, preset, presetName) {
    const pairs = resolvePresetSettingPairs(preset);
    const next = structuredClone(settings);
    if (!next.oai_settings || typeof next.oai_settings !== 'object' || Array.isArray(next.oai_settings)) {
        throw new Error('settings.json is missing its oai_settings object.');
    }
    next.oai_settings.preset_settings_openai = presetName;
    for (const [presetKey, settingKey] of pairs) {
        next.oai_settings[settingKey] = structuredClone(preset[presetKey]);
    }
    return next;
}

/**
 * Serialises settings.json with 4-space indentation, final newline, and preserves
 * the existing `temp_openai: 1.0` float spelling when `temp_openai` is numerically 1.
 * @param {Record<string, any>} nextSettings
 * @param {string} existingRaw
 * @returns {string}
 */
export function formatDefaultSettings(nextSettings, existingRaw) {
    let text = `${JSON.stringify(nextSettings, null, 4)}\n`;
    if (/"temp_openai": 1\.0(?=,|\r?\n)/.test(existingRaw) && nextSettings?.oai_settings?.temp_openai === 1) {
        text = text.replace(/"temp_openai": 1(?=,|\r?\n)/, '"temp_openai": 1.0');
    }
    return text;
}

/**
 * Lists `oai_settings` keys whose serialised value differs between two settings objects.
 * @param {Record<string, any>} actual
 * @param {Record<string, any>} expected
 * @returns {string[]}
 */
export function diffOaiSettingsKeys(actual, expected) {
    const a = actual?.oai_settings ?? {};
    const b = expected?.oai_settings ?? {};
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    const diffs = [];
    for (const key of keys) {
        if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) {
            diffs.push(key);
        }
    }
    return diffs.sort();
}

function parseArgs(argv) {
    const options = {
        check: false,
        presetPath: DEFAULT_PRESET_PATH,
        settingsPath: DEFAULT_SETTINGS_PATH,
        presetName: DEFAULT_PRESET_NAME,
    };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--check') {
            options.check = true;
        } else if (arg === '--write') {
            options.check = false;
        } else if (arg === '--preset' && argv[i + 1]) {
            options.presetPath = path.resolve(argv[++i]);
            options.presetName = path.basename(options.presetPath, '.json');
        } else if (arg === '--settings' && argv[i + 1]) {
            options.settingsPath = path.resolve(argv[++i]);
        } else {
            throw new Error(`Unknown argument: ${arg}`);
        }
    }
    return options;
}

function main() {
    const options = parseArgs(process.argv.slice(2));
    const existingRaw = fs.readFileSync(options.settingsPath, 'utf8');
    const currentSettings = JSON.parse(existingRaw);
    const preset = JSON.parse(fs.readFileSync(options.presetPath, 'utf8'));
    const nextSettings = applyPresetToDefaultSettings(currentSettings, preset, options.presetName);
    const nextRaw = formatDefaultSettings(nextSettings, existingRaw);

    if (options.check) {
        const diffs = diffOaiSettingsKeys(currentSettings, nextSettings);
        if (diffs.length > 0 || existingRaw !== nextRaw) {
            console.error(`Default settings are out of sync with ${options.presetName}.`);
            if (diffs.length > 0) console.error(`Differing oai_settings keys (${diffs.length}): ${diffs.join(', ')}`);
            else console.error('Formatting differs from sync-default-chat-preset.js output.');
            process.exitCode = 1;
            return;
        }
        console.log(`OK: ${path.relative(REPO_ROOT, options.settingsPath)} matches ${options.presetName} (${Object.keys(preset).length} mapped keys).`);
        return;
    }

    fs.writeFileSync(options.settingsPath, nextRaw, 'utf8');
    const diffs = diffOaiSettingsKeys(currentSettings, nextSettings);
    console.log(`Synced ${path.relative(REPO_ROOT, options.settingsPath)} with ${options.presetName} (${Object.keys(preset).length} mapped keys; changed: ${diffs.join(', ') || 'none'}).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main();
}
