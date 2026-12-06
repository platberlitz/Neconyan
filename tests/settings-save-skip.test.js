import { readFileSync } from 'node:fs';
import { describe, expect, test } from '@jest/globals';

const source = readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');

describe('settings saves skip unchanged serialisation', () => {
    test('every debounced save records a mutation revision', () => {
        expect(source).toContain('let settingsMutationRevision = 0;');
        expect(source).toContain('export const saveSettingsDebounced = (loopCounter = 0) => {');
        expect(source).toContain('settingsMutationRevision++;');
        expect(source).toContain('scheduleSettingsSave(loopCounter);');
    });

    test('an unchanged helper save returns before the payload is built', () => {
        const save = source.indexOf('async function saveSettingsInner(');
        const fastPath = source.indexOf('if (!extensionSettingsUpdate && skipIfUnchanged && lastSavedSettings?.account === account', save);
        const payload = source.indexOf('    const payload = {\n        _version: lastServerSettingsVersion,', fastPath);
        expect(save).toBeGreaterThan(-1);
        expect(fastPath).toBeGreaterThan(save);
        expect(payload).toBeGreaterThan(fastPath);

        const earlyBuild = source.slice(save, fastPath);
        expect(earlyBuild).toContain('const updatedExtensionSettings = extensionSettingsUpdate ? buildSettingsPayloadExtensionSettings() : null;');
        expect(source.slice(save, payload).match(/buildSettingsPayloadExtensionSettings\(\)/g)).toHaveLength(1);
        expect(source.slice(fastPath, payload)).toContain('lastSavedSettings.revision === settingsMutationRevision');
        expect(source.slice(fastPath, payload)).toContain('return true;');
        expect(source.indexOf('extension_settings: updatedExtensionSettings ?? buildSettingsPayloadExtensionSettings()', payload)).toBeGreaterThan(payload);
    });

    test('a completed save records the revision its body was built from', () => {
        expect(source).toContain('const payloadRevision = settingsMutationRevision;\n        const serializedPayload = JSON.stringify(payload);');
        expect(source).toContain('lastSavedSettings = accepted ? { ...accepted, revision: payloadRevision } : null;');
        expect(source).toContain('lastSavedSettings = { ...lastSavedSettings, revision: payloadRevision };');
    });

    test('both helper generations ask for an unchanged save to be skipped', () => {
        const calls = source.match(/saveSettings\(0, \{ returnResult: true, skipIfUnchanged: true \}\)/g) ?? [];
        expect(calls).toHaveLength(1);
        expect(source.match(/acknowledgement: await acknowledgeGenerationSettings\(force\)/g)).toHaveLength(2);
    });
});
