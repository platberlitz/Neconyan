// A disposable account, server and scripted connection for the campaign build
// job tests (Node runner). The connection answers every build step with the
// Crown of Thistles words laid out for the build's own skeleton, and can hold
// or fail any step, so a test can stop, reload or restart in the middle.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { router, useBodyParsers } from '../src/endpoints/boxes-and-kitties.js';
import { rememberDirectories, testing } from '../src/boxes-and-kitties/service.js';
import { createBuild } from '../src/boxes-and-kitties/store/builds.js';
import { createCastSelection } from '../src/boxes-and-kitties/store/cast.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { CROWN, completeBuild, makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { liveChoiceText } from './boxes-and-kitties-live-choices-mock.js';

export const SEED = 'fixture-seed';
export const MIRA_TEXT = 'Mira is a lantern-keeper with silver hair who never lies.';
const FIXTURE = completeBuild({ seed: SEED });

/** The value a model writes for each part: the fixture build's words, plus the parts it leaves empty. */
export const PART_VALUES = Object.freeze({
    ...Object.fromEntries(Object.entries(FIXTURE.parts).map(([part, record]) => [part, record.value])),
    puzzles: CROWN.words.puzzles,
    bible: [{ title: 'The Thistle Court', kind: 'faction', keys: ['court', 'thistle'], text: 'The court keeps its own book of favours and never forgets a slight.' }],
    opening: { direction: 'Start at the hedge gate at dusk with Sir Hesketh beside you and a crown of thistles left on the step.' },
    keepsakes: [{ owner: 'player', name: 'Thistle brooch', about: 'A pin from home, dull and bent.' }],
});

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

/** The module a request belongs to, from its step namespace. */
export function moduleOf(request) {
    return /:(build-[a-z]+|party-reply)(?::|$)/.exec(String(request.stepNamespace))?.[1] ?? null;
}

export function reply(part, extra = {}) {
    return JSON.stringify({ value: PART_VALUES[part], coverage: `Wrote the ${part}.`, questions: [], characterChecks: [], ...extra });
}

/** A scripted connection: answers, holds and failures per module id. */
export function connection() {
    const state = {
        calls: [],
        requests: [],
        holds: new Map(),
        started: new Map(),
        answers: new Map(),
        inFlight: 0,
        maxInFlight: 0,
    };
    state.hold = moduleId => {
        const gate = deferred();
        state.holds.set(moduleId, gate);
        state.started.set(moduleId, deferred());
        return gate;
    };
    state.waitFor = moduleId => state.started.get(moduleId).promise;
    state.release = moduleId => {
        const gate = state.holds.get(moduleId);
        state.holds.delete(moduleId);
        gate?.resolve();
    };
    state.releaseAll = () => {
        for (const moduleId of [...state.holds.keys()]) state.release(moduleId);
    };
    const runChatProfile = async request => {
        const moduleId = moduleOf(request);
        state.calls.push(moduleId);
        state.requests.push(request);
        state.inFlight += 1;
        state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
        try {
            const gate = state.holds.get(moduleId);
            if (gate) {
                state.started.get(moduleId)?.resolve();
                await Promise.race([gate.promise, new Promise((_, reject) => request.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }))]);
            }
            // A real provider answers later, so parts of one group overlap.
            await new Promise(resolve => setImmediate(resolve));
            if (!moduleId) {
                const liveText = liveChoiceText(request);
                if (liveText !== null) return { text: liveText, model: 'mock' };
            }
            const scripted = state.answers.get(moduleId);
            if (typeof scripted === 'function') return scripted(request);
            if (scripted !== undefined) return { text: scripted, model: 'mock' };
            if (moduleId === 'build-questions') {
                return { text: JSON.stringify({ questions: [{ plain: 'How dark should it get?', suggestions: ['Light', 'Grim'] }, { plain: 'Who do you play?', suggestions: [] }], characterChecks: [] }), model: 'mock' };
            }
            return { text: reply(moduleId.slice('build-'.length)), model: 'mock' };
        } finally {
            state.inFlight -= 1;
        }
    };
    state.modules = {
        profiles: {
            captureGenerationBinding: (_directories, choice) => ({ kind: choice?.kind === 'profile' ? 'profile' : 'active', profileId: choice?.profileId ?? null, backend: 'chat', fingerprint: `fp-${choice?.profileId ?? 'active'}` }),
            resolveGenerationProfile: () => ({ backend: 'chat', profile: { id: 'active', api: 'openai', model: 'mock' }, active: { openai_max_tokens: 300 }, secretId: null }),
            getChatProfileContextLimit: () => 200000,
        },
        service: { runChatProfile },
        version: { getSettingsRevision: () => 7 },
    };
    return state;
}

/** An account with Mira's card, an express server and a scripted connection. */
export async function startServer(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-build-run-'));
    const accountRoot = path.join(base, 'default-user');
    const characters = path.join(accountRoot, 'characters');
    fs.mkdirSync(characters, { recursive: true });
    const png = makeCharacterPng({ name: 'Mira', description: MIRA_TEXT, personality: 'Quiet and stubborn.' });
    fs.writeFileSync(path.join(characters, 'mira.png'), png);
    fs.writeFileSync(path.join(accountRoot, 'settings.json'), JSON.stringify({
        main_api: 'openai',
        active_generation: { api: 'openai', source: 'openai', model: 'mock' },
        extension_settings: { connectionManager: { profiles: [{ id: 'castp', name: 'Cast model', api: 'openai', model: 'mock-cast' }] } },
    }));
    const directories = { root: accountRoot, characters };
    rememberDirectories(accountRoot, directories);
    const model = connection();
    testing.setGenerationModules(model.modules);
    const app = express();
    useBodyParsers(app);
    app.use((request, _response, next) => {
        request.user = { profile: { handle: 'default-user' }, directories };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    // A test can play a whole story without a pause, longer than Node keeps an idle connection.
    server.keepAliveTimeout = 0;
    const url = `http://127.0.0.1:${server.address().port}/api/boxes-and-kitties`;
    t.after(async () => {
        model.releaseAll();
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        await testing.idle();
        testing.setGenerationModules(null);
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    const cardHash = () => crypto.createHash('sha256').update(fs.readFileSync(path.join(characters, 'mira.png'))).digest('hex');
    return { accountRoot, root: featureRoot(accountRoot), directories, url, model, cardHash };
}

export async function call(server, method, pathname, body, headers = {}) {
    const response = await fetch(server.url + pathname, {
        method,
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = response.headers.get('content-type') || '';
    const data = type.includes('json') ? await response.json() : await response.text();
    return { status: response.status, data };
}

/** A build for a style pack, with the fixture's seed so the fixture words fit its skeleton. */
export async function makeBuild(server, { withCard = false, parts = {}, setup: extra = {}, sealed = false } = {}) {
    const setup = { ...extra };
    if (withCard) {
        const selection = createCastSelection(server.root, { items: [{ key: 'mira.png', name: 'Mira', role: 'starter' }] });
        setup.castSelection = { id: selection.id, revision: selection.revision, manifestHash: selection.manifestHash };
    }
    return createBuild(server.root, {
        title: 'Thorn court',
        brief: { text: 'A thorny court intrigue in a hedge kingdom.', genres: ['high-fantasy'], mode: 'auto' },
        setup,
        parts,
        sealed,
    }, { seed: SEED });
}

export async function readBuild(server, id) {
    return (await call(server, 'GET', `/builds/${id}`)).data.build;
}

export async function ticket(server, id) {
    const read = await call(server, 'GET', `/generations/${id}`);
    return read.status === 200 ? read.data.generation : read;
}

export async function settled(server, id) {
    for (let index = 0; index < 1000; index += 1) {
        const current = await ticket(server, id);
        if (!['queued', 'running', 'waiting'].includes(current.status)) return current;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error('the build job never settled');
}

export function run(server, build, body, headers = {}) {
    return call(server, 'POST', `/builds/${build.id}/run`, { revision: build.revision, ...body }, headers);
}
