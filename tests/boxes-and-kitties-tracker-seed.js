// Seeds a Boxes & Kitties campaign for the tracker view screenshots and checks.
//
// The campaign begins through the real routes (a user scenario with authored
// people and places, a setup draft, a stock world, Begin). Five turns are then
// played on disk through the same code the server runs: the turn machine locks
// a choice and rolls it, relationship, clue and loot effects are committed as
// ordinary `effects.applied` events, and the turn job narrates each turn with a
// scripted model whose scene report moves the hero along real exits, names who
// is present, sets the time and writes the journal line. Every event goes
// through the hash-chained log and the reducer; nothing in the public view is
// faked.

import path from 'node:path';

import { expect } from '@playwright/test';

import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { drawLoot } from '../src/boxes-and-kitties/rules/stakes.js';
import { GENRES } from '../src/boxes-and-kitties/content/genres.js';
import { commitEvents, loadCampaign, readPersona, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { campaignSeed } from '../src/boxes-and-kitties/store/secret.js';
import { dispositionValue } from '../src/boxes-and-kitties/store/state.js';
import { narrateJobEvents } from '../src/boxes-and-kitties/turn-job.js';

const API = '/api/boxes-and-kitties';

// Authored seeds fill the stock world in order: six places, then the ally,
// the sceptic, the face of the threat and three locals.
export const SEEDED = Object.freeze({
    title: 'The Salt Choir',
    places: [
        'Saltmarsh Landing',
        'The Customs House',
        'The Long Causeway of Saint Brennoc the Drowned',
        'Wreckers\' Chapel',
        'The Old Lamp Store',
        'The Choir Loft',
    ],
    cast: [
        { name: 'Seraphina Wolverhampton-Fairweather', role: 'harbour pilot' },
        { name: 'Odo Finch', role: 'archivist' },
        { name: 'The Pale Cantor of the Drowned Choir', role: 'choirmaster' },
        { name: 'Mags Penhallow', role: 'net mender' },
        { name: 'Bartholomew Underhill-Crane', role: 'lamp keeper' },
        { name: 'Tess Abernethy', role: 'ferry hand' },
    ],
});

export const LONG_JOURNAL = 'Mags Penhallow swore on her late husband\'s nets that the choir only sings when the tide turns, and that every singer she has followed down never came back up.';

async function call(page, app, method, pathname, body) {
    const token = (await (await page.request.get(`${app.url}/csrf-token`)).json()).token;
    const response = await page.request.fetch(`${app.url}${API}${pathname}`, {
        method,
        headers: { 'X-CSRF-Token': token, 'Content-Type': 'application/json' },
        data: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    expect(response.ok(), `${method} ${pathname}: ${JSON.stringify(data)}`).toBe(true);
    return data;
}

// A copy of a bundled scenario with authored people and places, begun through a setup draft.
async function beginSeededScenario(page, app) {
    const copied = (await call(page, app, 'POST', '/scenarios/the-lantern-below/copy')).scenario;
    const saved = (await call(page, app, 'PUT', `/scenarios/${copied.id}`, {
        revision: copied.revision,
        scenario: { ...copied, title: SEEDED.title, prebuiltWorld: null, seeds: { locations: SEEDED.places, cast: SEEDED.cast } },
    })).scenario;
    let draft = (await call(page, app, 'POST', '/drafts', { scenarioId: saved.id })).draft;
    await call(page, app, 'POST', `/drafts/${draft.id}/world`, { revision: draft.revision });
    await expect.poll(async () => {
        draft = (await call(page, app, 'GET', `/drafts/${draft.id}`)).draft;
        return draft.worldReady;
    }, { timeout: 60000, message: 'the stock world is written' }).toBe(true);
    const begun = await call(page, app, 'POST', `/drafts/${draft.id}/begin`, {
        revision: draft.revision,
        tier: 'housecat',
        length: 'standard',
        character: { name: 'Wren Ashdown', archetype: 'scout' },
        accept: true,
    });
    await expect.poll(async () => {
        const view = await call(page, app, 'GET', `/campaigns/${begun.campaignId}`);
        return view.state.phase === 'awaiting-choice' && !view.state.pending?.jobId;
    }, { timeout: 30000, message: 'the opening settles' }).toBe(true);
    return begun.campaignId;
}

function scriptedModel(reply) {
    const generate = async request => {
        const step = String(request.stepNamespace).replace(/:repair$/, '').split(':').at(-1);
        if (step === 'narration') return { text: reply.narration, model: 'mock' };
        if (step === 'scene-extract') return { text: reply.extract, model: 'mock' };
        return { outcome: 'error', text: '' };
    };
    return { binding: { kind: 'profile', profileId: 'mock', fingerprint: 'tracker-seed' }, generate };
}

// A quiet card: no fight, no move forced by a bad roll, no Objective and no relationship roll,
// so the scene report alone decides where the hero goes and who feels what.
function quietChoice(state) {
    const offered = state.choices.offered.filter(choice => (choice.kind ?? 'act') === 'act' && choice.risk !== 'deadly');
    const calm = offered.filter(choice => !(choice.stakes ?? []).some(stake => stake === 'position' || stake === 'relationship')
        && !(choice.reward ?? []).some(reward => reward === 'progress' || reward === 'ally'));
    return [...(calm.length ? calm : offered)].sort((a, b) => (b.chance ?? 0) - (a.chance ?? 0))[0];
}

function homeOf(world, placeId) {
    return world.sealed.cast.find(member => member.location === placeId);
}

function towards(state, npc, word) {
    return { type: 'npc.disposition', npc, value: dispositionValue(word) - (state.npcs[npc]?.disposition ?? 0) };
}

/**
 * Begins the seeded campaign and plays five turns along real exits:
 * landing, customs house, landing, causeway, chapel, choir loft.
 * Returns the campaign id once the table is back to choosing.
 */
export async function seedTrackerCampaign(page, app) {
    const id = await beginSeededScenario(page, app);
    const root = featureRoot(path.join(app.dataRoot, 'default-user'));
    let loaded = loadCampaign(root, id);
    const world = readWorld(loaded.dir);
    const persona = readPersona(loaded.dir);
    const campaign = loaded.campaign;
    const game = {
        campaignId: id,
        seed: campaignSeed(loaded.dir),
        tierId: campaign.frozen.tier,
        lengthId: campaign.frozen.length,
        signatureId: campaign.frozen.signature ?? GENRES[campaign.frozen.genre]?.mechanics?.signatureRule ?? 'none',
        genreId: campaign.frozen.genre,
        world,
        at: new Date().toISOString(),
    };
    const place = world.sealed.locations.map(entry => entry.id);
    const person = index => homeOf(world, place[index])?.id;
    const hidden = world.sealed.facts.filter(fact => fact.hidden).map(fact => fact.id);
    // Two different finds from the act's loot table, drawn with the campaign dice.
    const loot = (state, index) => {
        const held = new Set(state.sheet.inventory.map(item => item.name));
        for (let draw = 0; draw < 12; draw += 1) {
            const item = drawLoot({ state, world, seed: game.seed, campaignId: id, turn: state.turn, set: 9, index: index * 12 + draw }, 0);
            if (item && !held.has(item.name)) return { type: 'item.add', item };
        }
        throw new Error('The loot table has no second kind of item');
    };
    let state = loaded.state;
    expect(state.scene.location).toBe(place[0]);

    const turns = [
        {
            to: 1, light: 'dusk', mood: 'tense',
            effects: current => [towards(current, person(0), 'devoted'), { type: 'fact.reveal', id: hidden[0] }, loot(current, 0)],
            journal: LONG_JOURNAL,
        },
        {
            to: 0, light: 'night', mood: 'grim', time: 'hours',
            effects: current => [{ type: 'fact.reveal', id: hidden[1] }, loot(current, 1)],
            journal: 'Seraphina will pilot no boat past the Customs House after dark.',
        },
        {
            to: 2, light: 'night', mood: 'tense',
            effects: () => [],
            journal: 'Bartholomew keeps the causeway lamps lit and will not say for whom.',
        },
        {
            to: 3, light: 'night', mood: 'grim',
            effects: current => [towards(current, person(3), 'friendly'), { type: 'fact.reveal', id: hidden[2] }],
            journal: 'Tess hid you in the chapel vestry while the choir passed by.',
        },
        {
            to: 5, light: 'dawn', mood: 'wonder', time: 'day',
            effects: () => [{ type: 'npc.kill', npc: person(2) }],
            journal: 'The causeway lamps went dark at dawn, and Bartholomew with them.',
        },
    ];

    for (const step of turns) {
        const choice = quietChoice(state);
        const chosen = tm.choose(state, game, { seq: state.seq, choiceId: choice.id });
        state = commitEvents(root, id, state, chosen.events, { campaign });
        expect(state.phase, 'the roll leaves a turn to narrate').toBe('narrating');
        const effects = step.effects(state).filter(effect => effect.type !== 'npc.disposition' || effect.value !== 0);
        if (effects.length) state = commitEvents(root, id, state, [{ type: 'effects.applied', turn: state.turn, data: { effects, stage: 'outcome' } }], { campaign });
        const job = tm.turnJob(state, game);
        const there = place[step.to];
        const present = homeOf(world, there)?.id;
        const extract = [
            `sceneTitle: ${world.sealed.locations[step.to].name}`,
            `location: ${there}`,
            `npcsPresent: ${present ?? 'none'}`,
            step.time ? `timeAdvance: ${step.time}` : null,
            `timeOfDay: ${step.light}`,
            `mood: ${step.mood}`,
            `journal: ${step.journal}`,
        ].filter(Boolean).join('\n');
        const model = scriptedModel({
            narration: ' The tide draws back from the stones and the choir falls quiet for a breath. You keep moving, counting the lamps that still burn along the shore.',
            extract,
        });
        loaded = { ...loadCampaign(root, id), world, persona };
        const narrated = await narrateJobEvents({ loaded: { ...loaded, state }, events: job.events, ...model, orchestration: 'swift', at: game.at });
        state = commitEvents(root, id, state, narrated.events, { campaign });
        expect(state.scene.location, `the scene report moves the hero to ${there}`).toBe(there);
        expect(state.phase).toBe('awaiting-choice');
    }
    return { id, world };
}
