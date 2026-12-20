/* global globalThis */
/* eslint playwright/expect-expect: off -- These checks use node:assert, not Playwright assertions. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-ws-prefs-'));
globalThis.DATA_ROOT = dataRoot;
process.on('exit', () => fs.rmSync(dataRoot, { recursive: true, force: true }));

const { getSettings, putSettings, SETTINGS_DEFAULTS, WORKSHOP_PROMPT_MODES } = await import('../src/boxes-and-kitties/service.js');

function makeAccount(name) {
    const root = path.join(dataRoot, name);
    fs.mkdirSync(root, { recursive: true });
    return root;
}

test('server persists account-wide Workshop Prompt and Share preferences with safe defaults, validation and account isolation', async () => {
    assert.deepEqual([...WORKSHOP_PROMPT_MODES], ['direct', 'auto', 'review']);
    assert.equal(SETTINGS_DEFAULTS.workshopPromptMode, 'direct');
    assert.equal(SETTINGS_DEFAULTS.workshopShareAppearance, false);

    const accountA = makeAccount('acct-a');
    const accountB = makeAccount('acct-b');

    // Fresh accounts default to Direct + opt-in Share OFF.
    const initA = await getSettings(accountA);
    assert.equal(initA.values.workshopPromptMode, 'direct');
    assert.equal(initA.values.workshopShareAppearance, false);

    // Invalid prompt mode rejects cleanly.
    await assert.rejects(
        () => putSettings(accountA, { revision: initA.revision, patch: { workshopPromptMode: 'magic' } }),
        error => error.status === 400 && error.code === 'bad_workshop_prompt_mode',
    );

    // String 'false' never turns on sharing (strict opt-in === true).
    const coerced = await putSettings(accountA, { revision: initA.revision, patch: { workshopShareAppearance: 'false' } });
    assert.equal(coerced.values.workshopShareAppearance, false);

    // Setting Review draft + Share ON persists on account A only.
    const updatedA = await putSettings(accountA, {
        revision: coerced.revision,
        patch: { workshopPromptMode: 'review', workshopShareAppearance: true },
    });
    assert.equal(updatedA.values.workshopPromptMode, 'review');
    assert.equal(updatedA.values.workshopShareAppearance, true);
    const rereadA = await getSettings(accountA);
    assert.equal(rereadA.values.workshopPromptMode, 'review');
    assert.equal(rereadA.values.workshopShareAppearance, true);

    // Setting Automatic draft persists cleanly.
    const autoA = await putSettings(accountA, {
        revision: rereadA.revision,
        patch: { workshopPromptMode: 'auto' },
    });
    assert.equal(autoA.values.workshopPromptMode, 'auto');
    assert.equal(autoA.values.workshopShareAppearance, true);

    // Switching back to Direct + OFF persists cleanly.
    const backA = await putSettings(accountA, {
        revision: autoA.revision,
        patch: { workshopPromptMode: 'direct', workshopShareAppearance: false },
    });
    assert.equal(backA.values.workshopPromptMode, 'direct');
    assert.equal(backA.values.workshopShareAppearance, false);

    // Isolated account B stays on safe defaults.
    const initB = await getSettings(accountB);
    assert.equal(initB.values.workshopPromptMode, 'direct');
    assert.equal(initB.values.workshopShareAppearance, false);

    // Stale revision is rejected cleanly instead of silently clobbering.
    await assert.rejects(
        () => putSettings(accountA, { revision: initA.revision, patch: { workshopPromptMode: 'review' } }),
        error => error.status === 409 && error.code === 'settings_conflict',
    );
});
