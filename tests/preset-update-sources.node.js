import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import express from 'express';

import { FAMILY, NAME_16, NAME_17, pristine16, simulated17 } from './preset-update-fixtures.js';
import { setConfigFilePath } from '../src/util.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT = path.join(REPO_ROOT, 'default/content');
setConfigFilePath(path.join(REPO_ROOT, 'default/config.yaml'));
const { presetUpdateSourcesRoute } = await import('../src/preset-update-sources.js');
const { router } = await import('../src/endpoints/presets.js');

/** Every Chat Completion preset a release has shipped. Add a line when one ships; keep its line when it leaves. */
const SHIPPED = {
    'Pura\'s Director Preset 16.0.json': '5e9078e68dcb1baa552b6c3b05e54cf83c0cc638c926e5a6edad66a0ea40b91b',
    'Pura\'s Director Preset 17.0.json': '57b4ffb6a7fe22ada7076933bfd0e0a611faea6d92d12f76034f3b6ba88f4da0',
    'The Ethereality Express 1.1.json': '4e19df083687e11d14bcea511b5efb4825cfa1a6fb76c387d75d6ada587f6e7d',
};

const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function snapshot(root) {
    return fs.readdirSync(root, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => {
            const file = path.join(entry.parentPath, entry.name);
            return [path.relative(root, file), sha256(file), fs.statSync(file).mtimeMs];
        }).sort();
}

function fixtureContent(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preset-update-sources-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const { preset, maps } = simulated17();
    fs.mkdirSync(path.join(root, 'preset-archive'));
    fs.mkdirSync(path.join(root, 'presets'));
    fs.writeFileSync(path.join(root, 'preset-archive/16.json'), JSON.stringify(pristine16()));
    fs.writeFileSync(path.join(root, 'presets/17.json'), JSON.stringify(preset));
    fs.writeFileSync(path.join(root, 'preset-families.json'), JSON.stringify({
        version: 1,
        families: [{
            id: FAMILY, name: 'Pura\'s Director Preset', namePattern: '^Pura', latest: '17.0',
            versions: [
                { version: '15.0', name: 'Missing', file: 'preset-archive/15.json', bundled: false },
                { version: '16.0', name: NAME_16, file: 'preset-archive/16.json', bundled: false },
                { version: '17.0', name: NAME_17, file: 'presets/17.json', bundled: true },
            ],
            steps: [{ from: '16.0', to: '17.0', ...maps }],
        }],
    }));
    return { root, incoming: preset, maps };
}

async function serve(t, mount) {
    const app = express();
    app.use(express.json());
    mount(app);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await new Promise(resolve => server.once('listening', resolve));
    return async (body, route = '/update-sources') => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const text = await response.text();
        return [response.status, response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text];
    };
}

test('the update check answers without texts, and hands out one update on request', async t => {
    const { root, incoming, maps } = fixtureContent(t);
    const before = snapshot(root);
    const post = await serve(t, app => app.post('/update-sources', presetUpdateSourcesRoute(root)));

    const [status, manifest] = await post({});
    assert.equal(status, 200);
    assert.deepEqual(manifest.families.map(family => [family.id, family.latest, family.versions.map(entry => entry.version)]), [[FAMILY, '17.0', ['16.0', '17.0']]]);
    assert.ok(JSON.stringify(manifest).length < 20000, 'the check stays small');
    assert.ok(!JSON.stringify(manifest).includes(pristine16().prompts.find(prompt => prompt.content?.length > 200).content.slice(0, 80)));

    const [updateStatus, update] = await post({ family: FAMILY, from: '16.0' });
    assert.equal(updateStatus, 200);
    assert.deepEqual(update.base, pristine16());
    assert.deepEqual(update.incoming, incoming);
    assert.deepEqual(update.maps.movedToOptions, maps.movedToOptions ?? {});

    assert.equal((await post({ family: FAMILY, from: '15.0' }))[1].base, null);
    assert.equal((await post({ family: FAMILY, from: null }))[1].base, null);
    assert.equal((await post({ family: 'unknown', from: '16.0' }))[0], 404);
    assert.equal((await post({ family: '../../secrets', from: '../../secrets' }))[0], 404);
    assert.equal((await post({ family: { id: FAMILY } }))[0], 400);
    assert.equal((await post({ family: FAMILY, from: 16 }))[0], 400);
    assert.deepEqual(snapshot(root), before, 'nothing is written');
});

test('a missing record means nothing to update', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preset-update-sources-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const post = await serve(t, app => app.post('/update-sources', presetUpdateSourcesRoute(root)));
    assert.deepEqual(await post({}), [200, { families: [] }]);
    assert.equal((await post({ family: FAMILY, from: '16.0' }))[0], 404);
    assert.deepEqual(fs.readdirSync(root), []);
});

test('the presets routes serve the check from the shipped content', async t => {
    const post = await serve(t, app => app.use('/api/presets', router));
    const [status, manifest] = await post({}, '/api/presets/update-sources');
    assert.equal(status, 200);
    const { families } = JSON.parse(fs.readFileSync(path.join(CONTENT, 'preset-families.json'), 'utf8'));
    const summary = list => list.map(family => [family.id, family.latest, family.versions.map(entry => entry.version)]);
    assert.ok(families.length > 0);
    assert.deepEqual(summary(manifest.families), summary(families));
});

test('a shipped preset stays bundled or archived, unchanged', () => {
    const index = JSON.parse(fs.readFileSync(path.join(CONTENT, 'index.json'), 'utf8'));
    const bundled = index.filter(entry => entry.type === 'openai_preset').map(entry => entry.filename);
    for (const file of bundled) {
        assert.ok(Object.hasOwn(SHIPPED, path.basename(file)), `${file} ships now: add it to SHIPPED`);
    }
    for (const [name, hash] of Object.entries(SHIPPED)) {
        const active = bundled.find(file => path.basename(file) === name);
        const file = path.join(CONTENT, active ?? `preset-archive/${name}`);
        assert.ok(fs.existsSync(file), `${name} was removed: keep a copy in default/content/preset-archive`);
        assert.equal(sha256(file), hash, `${name} changed after it shipped: give the new text a new version`);
    }
    assert.ok(!index.some(entry => entry.filename.startsWith('preset-archive/')), 'archived presets are never seeded');
});
