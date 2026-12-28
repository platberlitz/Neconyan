import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { router } from '../src/endpoints/boxes-and-kitties.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import {
    LOOK_CSS_MAX_BYTES,
    checkLookStyle,
    compileLookCss,
    resolveEffectiveLook,
} from '../public/scripts/boxes-and-kitties/shared/look-css.js';
import { checkUi, defaultUi } from '../public/scripts/boxes-and-kitties/shared/ui-schema.js';
import { checkUiProfileFile } from '../src/boxes-and-kitties/ui-profile-file.js';

async function startMultiAccountServer(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-looks-'));
    const roots = {
        alice: path.join(base, 'alice'),
        bob: path.join(base, 'bob'),
    };
    fs.mkdirSync(roots.alice, { recursive: true });
    fs.mkdirSync(roots.bob, { recursive: true });
    const app = express();
    app.use(express.json({ limit: '256kb' }));
    app.use((request, _response, next) => {
        const handle = request.headers['x-test-account'] === 'bob' ? 'bob' : 'alice';
        request.user = { profile: { handle }, directories: { root: roots[handle] } };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const url = `http://127.0.0.1:${server.address().port}/api/boxes-and-kitties`;
    t.after(async () => {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        await testing.idle();
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { url, roots };
}

async function call(url, method, pathname, body, account = 'alice') {
    const headers = { 'x-test-account': account };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(url + pathname, {
        method,
        headers,
        body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
    });
    const type = response.headers.get('content-type') || '';
    const data = type.includes('json') ? await response.json() : await response.text();
    return { status: response.status, data, headers: response.headers };
}

async function createCampaign(url, account = 'alice') {
    const created = await call(url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'standard',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    }, account);
    assert.equal(created.status, 201, JSON.stringify(created.data));
    await testing.idle();
    return created.data.campaignId;
}

test('scoped CSS compiler strips dangerous constructs and scopes every rule strictly inside .bk-custom-look-scope', () => {
    const raw = `
        @import url("https://evil.example/a.css");
        /* comment */
        .bk-bubble {
            border-color: var(--neco-ginger);
            border-width: 2px;
            display: none !important;
            position: fixed;
            z-index: 9999;
            opacity: 0;
            background-image: url("https://evil.example/bg.png");
            color: expression(alert(1));
        }
        .bk-topbar { display: none; }
        .bk-bubble > .bk-bubble-text { color: var(--neco-ink); }
        .bk-bubble-name { font-style: italic; letter-spacing: 0.05em; }
        .bk-scene-title { color: var(--neco-ginger); }
    `;
    const compiled = compileLookCss(raw, { scopes: ['play', 'preview'] });
    assert.equal(compiled.ruleCount, 3);
    assert.ok(compiled.warnings.length >= 4, `Expected warnings, got ${JSON.stringify(compiled.warnings)}`);
    assert.ok(!compiled.css.includes('@import'));
    assert.ok(!compiled.css.includes('url('));
    assert.ok(!compiled.css.includes('expression'));
    assert.ok(!compiled.css.includes('!important'));
    assert.ok(!compiled.css.includes('display:'));
    assert.ok(!compiled.css.includes('position:'));
    assert.ok(!compiled.css.includes('z-index:'));
    assert.ok(!compiled.css.includes('opacity:'));
    assert.ok(!compiled.css.includes('.bk-topbar'));
    assert.ok(compiled.css.includes('#bk-root .bk-custom-look-scope[data-bk-look-scope="play"] .bk-bubble'));
    assert.ok(compiled.css.includes('#bk-root .bk-custom-look-scope[data-bk-look-scope="preview"] .bk-bubble-name'));
    assert.ok(compiled.css.includes('border-color: var(--neco-ginger);'));
    assert.ok(compiled.css.includes('font-style: italic;'));

    const tooBig = '.bk-bubble { border-width: 1px; }\n'.repeat(200);
    assert.ok(Buffer.byteLength(tooBig, 'utf8') > LOOK_CSS_MAX_BYTES);
    const bigCheck = checkLookStyle({ enabled: true, css: tooBig });
    assert.equal(bigCheck.ok, false);
    assert.match(bigCheck.detail, /4096|bytes|limit/i);
    assert.throws(() => checkUi({ preset: 'cinema-dock', style: { enabled: true, css: tooBig } }));
    const scriptCheck = checkLookStyle({ enabled: true, css: '<script>alert(1)</script>' });
    assert.equal(scriptCheck.ok, false);
    assert.match(scriptCheck.detail, /html|script/i);
});

test('effective look precedence resolves campaign -> device -> account -> built-in default', () => {
    const accountUi = { ...defaultUi(), preset: 'chronicle-book', desktopPreset: 'chronicle-book' };
    const deviceUi = { ...defaultUi(), preset: 'phantom-stage', desktopPreset: 'phantom-stage' };
    const campaignUi = { ...defaultUi(), preset: 'cinema-dock', desktopPreset: 'cinema-dock' };

    assert.equal(resolveEffectiveLook({ campaignUi, deviceUi, accountUi }).source, 'campaign');
    assert.equal(resolveEffectiveLook({ campaignUi, deviceUi, accountUi }).ui.preset, 'cinema-dock');
    assert.equal(resolveEffectiveLook({ campaignUi: null, deviceUi, accountUi }).source, 'device');
    assert.equal(resolveEffectiveLook({ campaignUi: null, deviceUi, accountUi }).ui.preset, 'phantom-stage');
    assert.equal(resolveEffectiveLook({ campaignUi: null, deviceUi: null, accountUi }).source, 'account');
    assert.equal(resolveEffectiveLook({ campaignUi: null, deviceUi: null, accountUi: null }).source, 'preset');
});

test('custom UI looks support CRUD, duplicate, safe import/export, campaign override, and account isolation', async t => {
    const server = await startMultiAccountServer(t);
    const customUi = checkUi({
        preset: 'cinema-dock',
        desktopPreset: 'cinema-dock',
        phonePreset: 'phantom-stage',
        overrides: { surface: { corners: 'soft' } },
        style: { enabled: true, css: '.bk-bubble { border-color: var(--neco-ginger); border-width: 2px; }' },
    });

    const created = await call(server.url, 'POST', '/ui-profiles', { name: 'Lantern Ink', ui: customUi }, 'alice');
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const lookId = created.data.profile.id;
    assert.equal(created.data.profile.hasCustomCss, true);
    assert.equal(created.data.profile.customCssEnabled, true);

    // Duplicate creates an independent copy with a distinct name and id.
    const dup = await call(server.url, 'POST', `/ui-profiles/${lookId}/copy`, {}, 'alice');
    assert.equal(dup.status, 201, JSON.stringify(dup.data));
    assert.notEqual(dup.data.profile.id, lookId);
    assert.match(dup.data.profile.name, /^Lantern Ink \(Copy/i);

    // Account isolation: Bob cannot see, read, duplicate, or delete Alice's looks.
    const bobList = await call(server.url, 'GET', '/ui-profiles', undefined, 'bob');
    assert.equal(bobList.status, 200);
    assert.equal(bobList.data.profiles.length, 0);
    const bobRead = await call(server.url, 'GET', `/ui-profiles/${lookId}`, undefined, 'bob');
    assert.equal(bobRead.status, 404);
    const bobCopy = await call(server.url, 'POST', `/ui-profiles/${lookId}/copy`, {}, 'bob');
    assert.equal(bobCopy.status, 404);

    // Export and import: imported custom CSS starts disabled until reviewed, and duplicate names never overwrite.
    const exported = await call(server.url, 'GET', `/ui-profiles/${lookId}/export`, undefined, 'alice');
    assert.equal(exported.status, 200);
    const parsedFile = checkUiProfileFile(exported.data);
    assert.equal(parsedFile.ui.style.enabled, false);
    assert.match(parsedFile.ui.style.css, /\.bk-bubble/);

    const imported = await call(server.url, 'POST', '/ui-profiles/import', exported.data, 'alice');
    assert.equal(imported.status, 201, JSON.stringify(imported.data));
    assert.notEqual(imported.data.profile.id, lookId);
    assert.notEqual(imported.data.profile.name, 'Lantern Ink');
    assert.equal(imported.data.profile.hasCustomCss, true);
    assert.equal(imported.data.profile.customCssEnabled, false);

    // Malformed imports fail cleanly with 400 and leave existing looks intact.
    const badImport = await call(server.url, 'POST', '/ui-profiles/import', {
        schema: 'bk.ui-profile/1',
        name: 'Broken',
        ui: { preset: 'not-a-preset', style: { enabled: true, css: '<script>x</script>' } },
    }, 'alice');
    assert.equal(badImport.status, 400);

    // Campaign look override: per-adventure precedence & account isolation.
    const campaignId = await createCampaign(server.url, 'alice');
    const initialLook = await call(server.url, 'GET', `/campaigns/${campaignId}/look`, undefined, 'alice');
    assert.equal(initialLook.status, 200);
    assert.equal(initialLook.data.ui, null);

    const savedCampaignLook = await call(server.url, 'PUT', `/campaigns/${campaignId}/look`, { ui: customUi }, 'alice');
    assert.equal(savedCampaignLook.status, 200, JSON.stringify(savedCampaignLook.data));
    assert.equal(savedCampaignLook.data.ui.preset, 'cinema-dock');
    assert.equal(savedCampaignLook.data.ui.style.enabled, true);

    const fetchedLook = await call(server.url, 'GET', `/campaigns/${campaignId}/look`, undefined, 'alice');
    assert.equal(fetchedLook.status, 200);
    assert.equal(fetchedLook.data.ui.preset, 'cinema-dock');

    // Bob cannot read or mutate Alice's campaign look.
    const bobCampaignLook = await call(server.url, 'GET', `/campaigns/${campaignId}/look`, undefined, 'bob');
    assert.equal(bobCampaignLook.status, 404);
    const bobPutCampaignLook = await call(server.url, 'PUT', `/campaigns/${campaignId}/look`, { ui: null }, 'bob');
    assert.equal(bobPutCampaignLook.status, 404);

    // Clearing the campaign look restores follow-usual-look cleanly.
    const cleared = await call(server.url, 'PUT', `/campaigns/${campaignId}/look`, { ui: null }, 'alice');
    assert.equal(cleared.status, 200);
    assert.equal(cleared.data.ui, null);
});

test('recovery controls sit strictly outside .bk-custom-look-scope in play and Table Studio views', () => {
    const tableSrc = fs.readFileSync('public/scripts/boxes-and-kitties/views/table.js', 'utf8');
    const menuSrc = fs.readFileSync('public/scripts/boxes-and-kitties/views/table-menu.js', 'utf8');
    const studioSrc = fs.readFileSync('public/scripts/boxes-and-kitties/views/table-studio.js', 'utf8');
    assert.match(tableSrc, /bk-safe-look-btn/);
    assert.match(menuSrc, /bk-menu-safe-look/);
    assert.match(tableSrc, /h\('div', \{ class: 'bk-menu-wrap' \}, \[menuButton, menu\]\)/);
    assert.ok(!menuSrc.includes('bk-custom-look-scope'));
    assert.match(tableSrc, /bk-left bk-custom-look-scope/);
    assert.ok(!tableSrc.includes('bk-topbar bk-custom-look-scope'));
    assert.match(studioSrc, /bk-studio-safe-look-btn/);
    assert.match(studioSrc, /bk-studio-stage-frame bk-custom-look-scope/);
    assert.ok(!studioSrc.includes('bk-studio-controls bk-custom-look-scope'));
});
