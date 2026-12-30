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

test('server keeps the account-wide Workshop Prompt mode with validation and account isolation', async () => {
    assert.deepEqual([...WORKSHOP_PROMPT_MODES], ['direct', 'auto', 'review']);
    assert.equal(SETTINGS_DEFAULTS.workshopPromptMode, 'direct');

    const accountA = makeAccount('acct-a');
    const accountB = makeAccount('acct-b');
    const initA = await getSettings(accountA);
    assert.equal(initA.values.workshopPromptMode, 'direct');

    await assert.rejects(
        () => putSettings(accountA, { revision: initA.revision, patch: { workshopPromptMode: 'magic' } }),
        error => error.status === 400 && error.code === 'bad_workshop_prompt_mode',
    );

    const updatedA = await putSettings(accountA, { revision: initA.revision, patch: { workshopPromptMode: 'review' } });
    assert.equal(updatedA.values.workshopPromptMode, 'review');
    assert.equal((await getSettings(accountA)).values.workshopPromptMode, 'review');
    assert.equal((await getSettings(accountB)).values.workshopPromptMode, 'direct');

    await assert.rejects(
        () => putSettings(accountA, { revision: initA.revision, patch: { workshopPromptMode: 'auto' } }),
        error => error.status === 409 && error.code === 'settings_conflict',
    );
});

test('the old Share appearance notes value loads without an error and is ignored, saved or sent', async () => {
    assert.ok(!('workshopShareAppearance' in SETTINGS_DEFAULTS));
    const account = makeAccount('acct-old');
    const first = await getSettings(account);
    const saved = await putSettings(account, { revision: first.revision, patch: { workshopPromptMode: 'review' } });

    // A settings file written before the tick was removed.
    const file = fs.readdirSync(account, { recursive: true }).map(name => path.join(account, String(name)))
        .find(name => name.endsWith('.json') && fs.readFileSync(name, 'utf8').includes('workshopPromptMode'));
    assert.ok(file, 'the settings file is on disk');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/("workshopPromptMode")/, '"workshopShareAppearance": true, $1'));
    const old = await getSettings(account);
    assert.equal(old.values.workshopPromptMode, 'review');
    assert.ok(!('workshopShareAppearance' in old.values));

    // A browser tab opened before the update may still send it.
    const sent = await putSettings(account, { revision: old.revision ?? saved.revision, patch: { workshopPromptMode: 'auto', workshopShareAppearance: false } });
    assert.equal(sent.values.workshopPromptMode, 'auto');
    assert.ok(!('workshopShareAppearance' in sent.values));
    assert.ok(!fs.readFileSync(file, 'utf8').includes('workshopShareAppearance'), 'the next save drops the old value');
});
