import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { fixture } from './roleplay-transactions-fixture.js';

const { router } = await import('../src/endpoints/sprites.js');

test('Library copy routes answer with results, or with a reason and a code', async t => {
    const { scope } = fixture(t);
    fs.mkdirSync(scope.directories.characters, { recursive: true });
    fs.writeFileSync(path.join(scope.directories.characters, 'Nova.png'), 'card');
    const app = express();
    app.use(express.json(), (request, response, next) => { request.user = { directories: scope.directories }; next(); }, router);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await new Promise(resolve => server.once('listening', resolve));
    const post = async (route, body) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/library/${route}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        return [response.status, await response.json()];
    };
    const base = { name: 'Nova', owner: { kind: 'character', avatar: 'Nova.png' } };
    const [status, preview] = await post('preview', base);
    assert.equal(status, 200);
    assert.deepEqual([preview.expressions, preview.faces, preview.allFaces.length], [[], [], 14]);
    const map = [{ face: 'neutral', label: 'neutral' }];
    assert.deepEqual(await post('copy', { ...base, direction: 'to-library', map }),
        [200, { copied: 0, kept: 0, unchanged: 0, skipped: [{ ...map[0], reason: 'the file is missing' }] }]);
    const [missing, error] = await post('copy', { ...base, owner: { kind: 'character', avatar: 'Gone.png' }, direction: 'to-library', map });
    assert.deepEqual([missing, error], [404, { error: 'That character no longer exists.', code: 'LIBRARY_COPY_OWNER_MISSING' }]);
    assert.equal((await post('copy', { ...base, direction: 'to-library', map, secret: 1 }))[0], 400);
});
