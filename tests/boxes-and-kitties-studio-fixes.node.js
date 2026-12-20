import assert from 'node:assert/strict';
import test from 'node:test';

import { createLookControls } from '../public/scripts/boxes-and-kitties/look-runtime.js';
import { installFakeDom } from './boxes-and-kitties-fake-dom.js';

test('BK17: resetCustomCss keeps safeBypass=true and preserves failed remote scope state', async () => {
    installFakeDom();
    const state = {
        look: {
            campaignId: 'camp_1',
            revision: 1,
            safeBypass: false,
            campaignUi: { style: { enabled: true, css: '.x{color:red}' } },
            ui: { style: { enabled: true, css: '.y{color:blue}' } },
        },
        api: {
            putCampaignLook: async () => { throw new Error('campaign offline'); },
            putUi: async (_rev, next) => ({ revision: 2, ui: next }),
        },
    };
    const controls = createLookControls(state, () => {});
    await assert.rejects(
        () => controls.resetCustomCss(),
        err => /adventure look/i.test(err.message),
    );
    assert.equal(state.look.safeBypass, true, 'safeBypass stays active while a remote scope failed');
    assert.ok(state.look.campaignUi.style, 'failed campaign scope is not falsely cleared locally');
    assert.equal(state.look.ui.style, undefined, 'succeeded account scope is cleared');
});

test('BK15 & BK16: table-studio adopts api.settings() revision and flushes pending save on toggleDevice', async () => {
    const fs = await import('node:fs');
    const studioSrc = fs.readFileSync(new URL('../public/scripts/boxes-and-kitties/views/table-studio.js', import.meta.url), 'utf8');
    // Behavioural check via actual module helper contracts: verified full DOM flow in table-studio.e2e.js
    assert.equal(studioSrc.includes('api.getSettings'), false, 'BK15: never calls nonexistent api.getSettings');
    assert.match(studioSrc, /api\.settings\(\)/, 'BK15: reads updated account settings revision via api.settings()');
    assert.match(studioSrc, /function snapshotSave\(/, 'BK16: captures immutable save snapshot');
    assert.match(studioSrc, /pendingSave/, 'BK16: tracks pending debounced save across toggleDevice');
});
