// Campaign Builder browser tests with a mocked provider: a build file to import (the fixture seed, so the
// Crown of Thistles words fit its skeleton), a scripted reply for every builder step recognised by its
// prompt, and a gate that holds one step so a test can reload, stop or carry on in the middle of a job.

import { expect } from '@playwright/test';
import { CROWN, completeBuild } from './boxes-and-kitties-build-fixture.js';
import { ROOT, press } from './boxes-and-kitties-e2e-helpers.js';

export const BUILDER = `${ROOT} .bk-bld`;
export const SEED = 'fixture-seed';
const FIXTURE = completeBuild({ seed: SEED });

export const PART_VALUES = Object.freeze({
    ...Object.fromEntries(Object.entries(FIXTURE.parts).map(([part, record]) => [part, record.value])),
    puzzles: CROWN.words.puzzles,
    bible: [{ title: 'The Thistle Court', kind: 'faction', keys: ['court', 'thistle'], text: 'The court keeps its own book of favours and never forgets a slight.' }],
    opening: { direction: 'Start at the hedge gate at dusk with Sir Hesketh beside you and a crown of thistles left on the step.' },
    keepsakes: [{ owner: 'player', name: 'Thistle brooch', about: 'A pin from home, dull and bent.' }],
});

export const LIVE_SETTINGS = saved => {
    saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
    saved.oai_settings.openai_max_tokens = 300;
    saved.oai_settings.openai_max_context = 256000;
};

/** A build file: the premise written, or every part when `complete`, under the fixture seed. */
export function buildFile(title, { complete = false } = {}) {
    const parts = complete
        ? Object.fromEntries(Object.entries(PART_VALUES).map(([part, value]) => [part, { value, status: 'drafted' }]))
        : { premise: { value: PART_VALUES.premise, status: 'edited' } };
    parts.premise = { value: { ...PART_VALUES.premise, title }, status: 'edited' };
    return { schema: 'bk.build-file/1', title, sealed: false, seed: SEED, brief: { text: 'A thorny court intrigue in a hedge kingdom.', genres: ['high-fantasy'], mode: 'auto' }, parts, setup: {} };
}

/** Which builder step a provider request is, from its prompt. */
export function stepOf(body) {
    const prompt = (body.messages || []).map(message => String(message?.content || '')).join('\n');
    const part = /You are writing one part of a Boxes & Kitties campaign build: (\w+)\./.exec(prompt)?.[1];
    const revise = /You are revising one part of a Boxes & Kitties campaign build: (\w+)\./.exec(prompt)?.[1];
    if (/preparing a Boxes & Kitties campaign with the player/.test(prompt)) return { id: 'questions', prompt };
    if (/the Game Master, talking to the player directly before the campaign is written/.test(prompt)) return { id: 'ask', prompt };
    if (part) return { id: part, part, prompt };
    if (revise) return { id: `revise:${revise}`, part: revise, prompt };
    if (/checking a Boxes & Kitties campaign build for continuity/.test(prompt)) return { id: 'review', prompt };
    // 'Write a sample opening': the campaign opening step itself.
    if (/Open the story\. Set the scene/.test(prompt)) return { id: 'sample-opening', prompt };
    return { id: null, prompt };
}

/** A first scene that names everyone the opening step says must be in it. */
export function openingScene(prompt) {
    const names = /In this opening scene, by name: ([^\n]+?)\.(?:\n|$)/.exec(prompt)?.[1]?.split(/, | and /) ?? [];
    return [
        '@narrate: Dusk settles over the hedge gate, and the lantern light shakes in the wind while you wait.',
        ...names.map(name => `@narrate: ${name} stands close by, watching the dark road with you.`),
        '@narrate: Somewhere beyond the briars a horn calls twice, and the gate begins to open.',
    ].join('\n');
}

const completion = content => ({ id: 'bk-builder', object: 'chat.completion', model: 'mewmory-writer', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] });

/**
 * The provider's answers. `answers` may replace any step's JSON (a function of the step, or a string
 * for content as sent); `gate` holds the steps it names until released; every step is logged in `seen`.
 */
export function scripted({ answers = {}, gate = null } = {}) {
    const seen = [];
    const reply = async body => {
        const step = stepOf(body);
        seen.push(step.id);
        if (gate?.names.includes(step.id)) await gate.wait(step.id);
        const own = answers[step.id] ?? answers[step.part];
        if (typeof own === 'string') return completion(own);
        if (own) return completion(JSON.stringify(own(step)));
        if (step.id === 'questions') return completion(JSON.stringify({ questions: [{ plain: 'How dark should it get?', suggestions: ['Light', 'Grim'] }, { plain: 'Who do you play?', suggestions: [] }], characterChecks: [] }));
        if (step.id === 'ask') return completion(JSON.stringify({ greeting: 'Pull up a crate, friend.', questions: [{ id: 'q-1', text: 'So, how grim are we going tonight?' }, { id: 'q-2', text: 'And who are you, wandering in out of the hedge?' }] }));
        if (step.part && PART_VALUES[step.part]) return completion(JSON.stringify({ value: PART_VALUES[step.part], coverage: `Wrote the ${step.part}.`, questions: [], characterChecks: [] }));
        if (step.id === 'review') return completion(JSON.stringify({ findings: [] }));
        if (step.id === 'sample-opening') return completion(openingScene(step.prompt));
        return completion('{}');
    };
    return { seen, reply };
}

/** Holds the named steps until release(); `reached(name)` resolves once one of them is waiting. */
export function gate(names) {
    let open = null;
    let arrived = null;
    const waiting = new Promise(resolve => { arrived = resolve; });
    const released = new Promise(resolve => { open = resolve; });
    return { names, wait: name => { arrived(name); return released; }, reached: () => waiting, release: () => open() };
}

/** Imports a build file through the page's own request helper (session cookie and CSRF token). */
export async function importBuild(page, file) {
    return page.evaluate(async body => {
        const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
        return (await createApi().call('POST', '/builds/import', body)).build;
    }, file);
}

/** Mine, then the build's Edit, then the builder with its job module attached. */
export async function openBuild(page, title, phone) {
    await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
    await press(page, page.locator(`${ROOT} .bk-scn-gallery [data-bk-scn-tab='mine']`), phone);
    const card = page.locator(`${ROOT} .bk-scn-gallery .bk-scn-card[data-bk-source='build']`).filter({ hasText: title });
    await press(page, card.locator('[data-bk-build-edit]'), phone);
    await expect(page.locator(`${BUILDER} .bk-bld-primary`)).toBeVisible();
}

export async function openTab(page, id, phone) {
    await press(page, page.locator(`${BUILDER} .bk-bld-tab[data-bk-bld-tab='${id}']`), phone);
    await expect(page.locator(`${BUILDER} .bk-bld-panel`)).toHaveAttribute('data-bk-bld-tab', id);
}

export async function build(page, id) {
    return (await (await page.request.get(`/api/boxes-and-kitties/builds/${id}`)).json()).build;
}
