import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { router } from '../src/endpoints/boxes-and-kitties.js';
import { testing } from '../src/boxes-and-kitties/service.js';

const MAIN_SETTINGS = JSON.stringify({ power_user: { theme: 'Calico' }, firstRun: false, note: 'keep me exactly' }, null, 4);

async function startServer(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-ui-'));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    fs.writeFileSync(path.join(accountRoot, 'settings.json'), MAIN_SETTINGS);
    const app = express();
    app.use(express.json({ limit: '256kb' }));
    app.use((request, _response, next) => {
        request.user = { profile: { handle: 'default-user' }, directories: { root: accountRoot } };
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
    return { accountRoot, url };
}

async function call(url, method, pathname, body) {
    const response = await fetch(url + pathname, {
        method,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
    });
    const type = response.headers.get('content-type') || '';
    const data = type.includes('json') ? await response.json() : await response.text();
    return { status: response.status, data, headers: response.headers };
}

const LOOK = { preset: 'visual-novel', overrides: { stage: { scrim: 45 }, plaques: { odds: 'band-only' } } };

test('the look starts as Storybook Folio on desktop and Phantom Stage on phone, migrating legacy presets cleanly', async t => {
    const server = await startServer(t);
    const first = await call(server.url, 'GET', '/settings');
    assert.equal(first.status, 200);
    assert.deepEqual(first.data.ui, {
        schema: 'bk.ui/1',
        preset: 'storybook-folio',
        desktopPreset: 'storybook-folio',
        phonePreset: 'phantom-stage',
        profileId: null,
        overrides: {},
        phoneOverrides: {},
    });

    const saved = await call(server.url, 'PUT', '/ui', { revision: first.data.revision, ui: LOOK });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.revision, first.data.revision + 1);
    assert.equal(saved.data.ui.preset, 'cinema-dock');
    assert.equal(saved.data.ui.desktopPreset, 'cinema-dock');
    assert.equal(saved.data.ui.phonePreset, 'cinema-dock');
    assert.deepEqual(saved.data.ui.overrides, { stage: { scrim: 45 }, plaques: { odds: 'band-only' } });
    assert.deepEqual(saved.data.values, first.data.values);

    const stale = await call(server.url, 'PUT', '/ui', { revision: first.data.revision, ui: { preset: 'chronicle-book' } });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.error, 'settings_conflict');
    assert.equal(stale.data.settings.ui.preset, 'cinema-dock');

    // Other settings keep the look.
    const other = await call(server.url, 'PUT', '/settings', { revision: saved.data.revision, patch: { showOdds: false } });
    assert.equal(other.status, 200);
    assert.equal(other.data.ui.preset, 'cinema-dock');

    const reset = await call(server.url, 'POST', '/ui/reset', { revision: other.data.revision, group: 'stage' });
    assert.equal(reset.status, 200);
    assert.deepEqual(reset.data.ui.overrides, { plaques: { odds: 'band-only' } });
    const resetAll = await call(server.url, 'POST', '/ui/reset', { revision: reset.data.revision });
    assert.deepEqual(resetAll.data.ui.overrides, {});
    assert.equal(resetAll.data.ui.preset, 'cinema-dock');
    const badGroup = await call(server.url, 'POST', '/ui/reset', { revision: resetAll.data.revision, group: 'tier' });
    assert.equal(badGroup.status, 400);
    assert.equal(fs.readFileSync(path.join(server.accountRoot, 'settings.json'), 'utf8'), MAIN_SETTINGS);
});

test('the look refuses unknown keys, values off the list and a hidden reroll counter', async t => {
    const server = await startServer(t);
    const { data } = await call(server.url, 'GET', '/settings');
    const cases = [
        [{ preset: 'storybook-folio', overrides: { stage: { glow: true } } }, 'unknown_field'],
        [{ preset: 'storybook-folio', freeAction: true }, 'unknown_field'],
        [{ preset: 'storybook-folio', overrides: { tier: { badge: 'hidden' } } }, 'unknown_field'],
        [{ preset: 'storybook-folio', overrides: { plaques: { odds: 'off' } } }, 'bad_ui_value'],
        [{ preset: 'storybook-folio', overrides: { widgets: { rerollCounter: 'hidden' } } }, 'bad_ui_value'],
        [{ preset: 'comic-strip' }, 'bad_ui_value'],
    ];
    for (const [ui, code] of cases) {
        const result = await call(server.url, 'PUT', '/ui', { revision: data.revision, ui });
        assert.equal(result.status, 400, JSON.stringify(ui));
        assert.equal(result.data.error, code, JSON.stringify(ui));
    }
    const extra = await call(server.url, 'PUT', '/ui', { revision: data.revision, ui: {}, text: 'hi' });
    assert.equal(extra.status, 400);
    assert.equal(extra.data.error, 'unknown_field');

    const clamped = await call(server.url, 'PUT', '/ui', { revision: data.revision, ui: { overrides: { stage: { scrim: 99, spriteScale: 10 } } } });
    assert.equal(clamped.status, 200);
    assert.deepEqual(clamped.data.ui.overrides.stage, { scrim: 70, spriteScale: 80 });
});

test('saved looks: save, rename, export, import, delete and the limit of twelve', async t => {
    const server = await startServer(t);
    const empty = await call(server.url, 'GET', '/ui-profiles');
    assert.deepEqual(empty.data, { profiles: [], limit: 12 });

    const created = await call(server.url, 'POST', '/ui-profiles', { name: '  Late   night ', ui: LOOK });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const id = created.data.profile.id;
    assert.match(id, /^[a-z2-7]{20}$/);
    assert.equal(created.data.profile.name, 'Late night');
    assert.equal(created.data.profile.preset, 'cinema-dock');

    const renamed = await call(server.url, 'PUT', `/ui-profiles/${id}`, { name: 'Bedtime' });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.data.profile.name, 'Bedtime');
    const restyled = await call(server.url, 'PUT', `/ui-profiles/${id}`, { ui: { preset: 'tactical-minimal' } });
    assert.equal(restyled.data.profile.preset, 'tactical-minimal');
    const badName = await call(server.url, 'PUT', `/ui-profiles/${id}`, { name: '<b>' });
    assert.equal(badName.status, 400);
    assert.equal(badName.data.error, 'bad_ui_profile');

    const exported = await call(server.url, 'GET', `/ui-profiles/${id}/export`);
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-disposition'), /attachment; filename="bedtime\.bk-look\.json"/);
    assert.equal(exported.data.schema, 'bk.ui-profile/1');
    assert.equal(exported.data.name, 'Bedtime');
    assert.equal(exported.data.ui.preset, 'tactical-minimal');

    const imported = await call(server.url, 'POST', '/ui-profiles/import', exported.data);
    assert.equal(imported.status, 201, JSON.stringify(imported.data));
    assert.notEqual(imported.data.profile.id, id);
    for (const file of [
        { ...exported.data, extra: 1 },
        { ...exported.data, schema: 'bk.ui-profile/9' },
        { ...exported.data, ui: { preset: 'tactical-minimal', overrides: { widgets: { rerollCounter: 'hidden' } } } },
        { ...exported.data, ui: { preset: 'tactical-minimal', overrides: { plaques: { prompt: 'x' } } } },
        { ...exported.data, name: 'x'.repeat(20000) },
    ]) {
        const refused = await call(server.url, 'POST', '/ui-profiles/import', file);
        assert.equal(refused.status, 400, JSON.stringify(file).slice(0, 120));
        assert.equal(refused.data.error, 'bad_ui_profile');
    }

    // Using a saved look, then deleting it, keeps the look in use.
    const settings = await call(server.url, 'GET', '/settings');
    const inUse = await call(server.url, 'PUT', '/ui', { revision: settings.data.revision, ui: { preset: 'tactical-minimal', profileId: id } });
    assert.equal(inUse.data.ui.profileId, id);
    const removed = await call(server.url, 'DELETE', `/ui-profiles/${id}`);
    assert.equal(removed.status, 200);
    assert.equal(removed.data.settings.ui.profileId, null);
    assert.equal(removed.data.settings.ui.preset, 'tactical-minimal');
    const gone = await call(server.url, 'GET', `/ui-profiles/${id}/export`);
    assert.equal(gone.status, 404);

    for (let index = 1; index < 12; index += 1) {
        const next = await call(server.url, 'POST', '/ui-profiles', { name: `Look ${index}`, ui: { preset: 'storybook-folio' } });
        assert.equal(next.status, 201, JSON.stringify(next.data));
    }
    const list = await call(server.url, 'GET', '/ui-profiles');
    assert.equal(list.data.profiles.length, 12);
    const full = await call(server.url, 'POST', '/ui-profiles', { name: 'One more', ui: { preset: 'storybook-folio' } });
    assert.equal(full.status, 409);
    assert.equal(full.data.error, 'too_many_profiles');
    const fullImport = await call(server.url, 'POST', '/ui-profiles/import', exported.data);
    assert.equal(fullImport.status, 409);

    assert.equal(fs.readFileSync(path.join(server.accountRoot, 'settings.json'), 'utf8'), MAIN_SETTINGS);
});
