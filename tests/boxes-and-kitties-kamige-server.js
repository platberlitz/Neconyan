// Beginning and playing a bundled kamige through the real server.
import assert from 'node:assert/strict';

import { call } from './boxes-and-kitties-build-run-fixture.js';

export async function ok(server, method, path, body) {
    const answer = await call(server, method, path, body);
    assert.ok(answer.status >= 200 && answer.status < 300, `${method} ${path}: ${answer.status} ${JSON.stringify(answer.data)}`);
    return answer.data;
}

export async function begin(server, { scenario }, extra = {}) {
    let { draft } = await ok(server, 'POST', '/drafts', { scenarioId: scenario.id });
    if (!draft.worldReady) {
        await ok(server, 'POST', `/drafts/${draft.id}/world`, { revision: draft.revision });
        for (let tries = 0; tries < 100 && !draft.worldReady; tries++) {
            await new Promise(resolve => setTimeout(resolve, 50));
            draft = (await ok(server, 'GET', `/drafts/${draft.id}`)).draft;
        }
    }
    assert.ok(draft.worldReady, `${scenario.id} has its world`);
    const begun = await ok(server, 'POST', `/drafts/${draft.id}/begin`, {
        revision: draft.revision, character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: scenario.recommendedTier, length: scenario.length, ...extra,
    });
    return begun.campaignId;
}

/** The game once the turn being filed is on the record. */
export async function settledState(server, id) {
    for (let tries = 0; tries < 200; tries++) {
        const { state } = await ok(server, 'GET', `/campaigns/${id}`);
        if (state.phase !== 'narrating') return state;
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('the turn was never told');
}

/** Says every line on offer, then answers, then moves on. */
export function next(state) {
    const offered = state.choices?.offered ?? [];
    return offered.find(card => card.line?.topic?.startsWith('line-'))
        ?? offered.find(card => card.kind === 'leave' || card.line?.topic === 'leave')
        ?? offered.find(card => card.kind === 'decision')
        ?? offered.find(card => card.kind === 'scene-on')
        // A scene may need a line from each person, so take them in turn.
        ?? state.choices?.talks?.[state.turn % state.choices.talks.length];
}
