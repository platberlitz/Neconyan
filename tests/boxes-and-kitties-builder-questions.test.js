/* global globalThis */
import { afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import { MiniEvent, installMiniDom, settle, waitFor } from './boxes-and-kitties-mini-dom.js';

// The builder's questions on the builder screen (plan 1.5, 4.6): chips fill the answer and Skip skips;
// character checks stay plain and default to 'Keep as written'; answers survive a round a job adds;
// the request count line counts thinking steps; 'Ask me questions' runs a job and shows its round.

const RealEventTarget = globalThis.EventTarget;
const ID = 'abcdefghijklmnopqrst';
const BEAU = { id: 'beau', kind: 'house', displayName: 'Beau', portrait: 'img/boxes-and-kitties/gms/beau/portrait.webp' };
let builder;
let job;
let questions;
let dom;
let views = [];

beforeAll(async () => {
    dom = installMiniDom();
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    builder = await import('../public/scripts/boxes-and-kitties/builder/index.js');
    job = await import('../public/scripts/boxes-and-kitties/builder/job.js');
    questions = await import('../public/scripts/boxes-and-kitties/builder/questions.js');
});

afterEach(() => {
    for (const view of views) view.bkBuilder.close();
    views = [];
    dom.document.body.replaceChildren();
});

function installPage() {
    const target = new RealEventTarget();
    globalThis.addEventListener = target.addEventListener.bind(target);
    globalThis.removeEventListener = target.removeEventListener.bind(target);
}

function round(extra = {}) {
    return {
        id: 'round-1',
        step: 'questions',
        askedBy: { gmId: 'beau', kind: 'house', displayName: 'Beau', packHash: 'p' },
        greeting: 'Pull up a crate, friend (=^･ω･^=)',
        voiceFailed: null,
        questions: [
            { id: 'q-1', plain: 'How dark should it get?', voiced: 'So, how grim are we going tonight?', suggestions: ['Light', 'Grim'], answer: '', skipped: false },
            { id: 'q-2', plain: 'Who do you play?', voiced: null, suggestions: [], answer: '', skipped: false },
        ],
        ...extra,
    };
}

function build(extra = {}) {
    const lists = ['cast', 'places', 'loot', 'calamities', 'finale', 'endings', 'facts', 'encounters', 'bestiary', 'puzzles', 'bible', 'keepsakes'];
    return {
        schema: 'bk.build/1',
        id: ID,
        revision: 3,
        title: 'The Salt Road',
        sealed: false,
        brief: { text: 'Smugglers on a frozen coast', genres: [], mode: 'auto' },
        interview: { rounds: [], characterChecks: [] },
        parts: {
            premise: { value: { title: 'The Salt Road' }, status: 'drafted', locked: false },
            core: { value: { digest: '', places: [], acts: [] }, status: 'empty', locked: false },
            ally: { value: {}, status: 'empty', locked: false },
            opening: { value: { direction: '', pinned: null }, status: 'empty', locked: false },
            ...Object.fromEntries(lists.map(part => [part, { value: [], status: 'empty', locked: false }])),
        },
        proposals: [],
        setup: { gm: 'beau', persona: { id: null, noteIds: [] }, castSelection: null, castFit: {}, lore: { books: [], pathfinder: true }, webSearch: 'off', invited: [] },
        plays: [],
        ...extra,
    };
}

/** The builds routes as a fake: GET /job, estimate and run answer from `routes`; the build is read from `server.build`. */
function fakeServer(start, routes = {}) {
    const server = { build: start, calls: [], saves: [] };
    server.api = {
        call: async (method, path, body, _stop, extra) => {
            server.calls.push({ method, path, body, extra });
            const key = `${method} ${path.replace(`/builds/${ID}`, '')}`;
            const answer = routes[key];
            if (typeof answer === 'function') return answer(body, server);
            if (answer !== undefined) return answer;
            if (key === 'GET /job') return { job: null, generations: [] };
            if (key === 'POST /estimate') return { plan: { requests: 2, thinking: 1 } };
            throw Object.assign(new Error('not found'), { status: 404 });
        },
        castSelection: async () => ({ items: [] }),
    };
    server.builderApi = {
        read: async () => ({ build: server.build }),
        save: async (_id, body) => {
            server.saves.push(body);
            server.build = { ...server.build, revision: server.build.revision + 1, ...(body.interview ? { interview: body.interview } : {}) };
            return { build: server.build };
        },
        saveVersion: async () => ({ version: { n: 1, name: 'v1' } }),
        castSelection: async () => ({ items: [] }),
        keepalive: () => true,
    };
    return server;
}

async function open(server, { settings = null, gms = { house: [BEAU], custom: [] } } = {}) {
    installPage();
    const view = await builder.openBuilder({
        api: server.api,
        builderApi: server.builderApi,
        target: { id: ID },
        storage: null,
        loadStyles: () => null,
        gms,
        genres: [],
        rules: {},
        lorebooks: { books: [] },
        settings: () => settings,
        onClose() {},
    });
    views.push(view);
    dom.mount(view);
    await settle();
    return view;
}

async function openQuestions(view) {
    view.querySelector('[data-bk-bld-tab=\'questions\'][role=\'tab\']').click();
    await waitFor(() => view.querySelector('.bk-bld-panel[data-bk-bld-tab=\'questions\'] .bk-bld-questions'));
    await settle();
}

describe('The builder\'s questions', () => {
    test('a chip fills the answer box, Skip toggles, and answers save in plain words', async () => {
        const server = fakeServer(build({ interview: { rounds: [round()], characterChecks: [] } }));
        const view = await open(server);
        await openQuestions(view);
        const first = view.querySelector('[data-bk-question=\'round-1/q-1\']');
        const chips = first.querySelectorAll('.bk-bld-pick');
        expect(chips.map(node => node.textContent)).toEqual(['Light', 'Grim']);
        expect(chips.every(node => node.getAttribute('type') === 'button')).toBe(true);
        chips[1].click();
        expect(first.querySelector('textarea').value).toBe('Grim');
        const skip = view.querySelector('[data-bk-question=\'round-1/q-2\'] .bk-bld-skip');
        skip.click();
        expect(skip.getAttribute('aria-pressed')).toBe('true');
        await view.bkBuilder.state.flush();
        const saved = server.saves.at(-1).interview.rounds[0].questions;
        expect(saved.map(item => [item.answer, item.skipped])).toEqual([['Grim', false], ['', true]]);
        // The question keeps its place while the tab is open, so typing never moves it.
        expect(view.querySelectorAll('.bk-bld-round .bk-bld-q').length).toBe(2);
        // Typing again clears Skip.
        const second = view.querySelector('[data-bk-question=\'round-1/q-2\'] textarea');
        second.value = 'A courier';
        second.dispatchEvent(new MiniEvent('input'));
        expect(skip.getAttribute('aria-pressed')).toBe('false');
    });

    test('character checks are plain, default to \'Keep as written\' and save the choice', async () => {
        const check = { id: 'check-1', subject: { kind: 'card', key: 'Mira.png', cardHash: 'h' }, trait: 'looks', asWritten: 'Silver hair, never lies.', proposed: 'Dyes her hair black for the heist.', decision: 'keep' };
        const server = fakeServer(build({ interview: { rounds: [], characterChecks: [check] } }));
        const view = await open(server);
        await openQuestions(view);
        const card = view.querySelector('[data-bk-check=\'check-1\']');
        expect(card.querySelector('.bk-bld-q').textContent).toBe('Mira Looks');
        expect(card.textContent).toContain('As written: Silver hair, never lies.');
        expect(card.textContent).toContain('Proposed: Dyes her hair black for the heist.');
        const choices = card.querySelectorAll('[data-bk-decision]');
        expect(choices.map(node => [node.textContent, node.getAttribute('aria-pressed')])).toEqual([['Keep as written', 'true'], ['Allow for this campaign', 'false']]);
        choices[1].click();
        expect(choices.map(node => node.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
        await view.bkBuilder.state.flush();
        expect(server.saves.at(-1).interview.characterChecks[0].decision).toBe('allow');
    });

    test('answers typed here ride over a round a job adds meanwhile', () => {
        const mine = { rounds: [round({ questions: [{ ...round().questions[0], answer: 'Grim' }] })], characterChecks: [{ id: 'check-1', decision: 'allow' }] };
        const fresh = { rounds: [round(), round({ id: 'round-2', step: 'write' })], characterChecks: [{ id: 'check-1', decision: 'keep' }, { id: 'check-2', decision: 'keep' }] };
        const merged = questions.answersOver(fresh, mine);
        expect(merged.rounds.map(item => item.id)).toEqual(['round-1', 'round-2']);
        expect(merged.rounds[0].questions[0].answer).toBe('Grim');
        expect(merged.rounds[0].questions[0].voiced).toBe('So, how grim are we going tonight?');
        expect(merged.characterChecks.map(item => item.decision)).toEqual(['allow', 'keep']);
    });
});

describe('Asking for questions', () => {
    test('the request count line counts the requests and the thinking steps', async () => {
        expect(job.requestLine({ requests: 2, thinking: 1 })).toBe('About 2 requests, 1 with thinking');
        expect(job.requestLine({ requests: 12, thinking: 0 })).toBe('About 12 requests');
        expect(job.requestLine({ requests: 1, thinking: 0 })).toBe('About 1 request');
        expect(job.requestLine({})).toBe('');
        const server = fakeServer(build());
        const view = await open(server);
        await waitFor(() => view.querySelector('.bk-bld-progress').textContent);
        expect(view.querySelector('.bk-bld-primary').textContent).toBe('Ask me questions');
        expect(view.querySelector('.bk-bld-progress').textContent).toBe('About 2 requests, 1 with thinking');
        expect(server.calls.find(call => call.path.endsWith('/estimate')).body).toEqual({ action: 'questions' });
    });

    test('\'Ask me questions\' runs a durable job, shows progress, and the round arrives', async () => {
        const asked = build({ revision: 5, interview: { rounds: [round()], characterChecks: [] } });
        let polls = -1;
        const server = fakeServer(build(), {
            'POST /run': body => {
                polls = 0;
                return { joined: false, job: { jobId: 'j1', status: 'running', action: body.action, parts: [], progress: { total: 1, done: 0, running: ['questions'], parts: {}, thinking: true } }, generation: { operationId: 'op1', status: 'running', run: { action: 'questions' } } };
            },
            'GET /job': (_body, current) => {
                // Nothing runs until the player asks; then one poll while the round is thought about.
                if (polls < 0) return { job: null, generations: [] };
                polls += 1;
                if (polls === 1) return { job: { jobId: 'j1', status: 'running', action: 'questions', progress: { total: 1, done: 0, running: ['questions'], parts: {}, thinking: true } }, generations: [{ operationId: 'op1', jobId: 'j1', status: 'running' }] };
                current.build = asked;
                return { job: null, generations: [{ operationId: 'op1', jobId: 'j1', status: 'completed', run: { action: 'questions' }, result: { round: 'round-1', questions: 2, failed: [] } }] };
            },
        });
        const view = await open(server);
        // The open answer to a question: the switch is on by default, so the primary asks first.
        view.querySelector('.bk-bld-primary').click();
        await waitFor(() => view.querySelector('.bk-bld-primary').textContent === 'Stop');
        const run = server.calls.find(call => call.path.endsWith('/run'));
        expect(run.body).toEqual({ revision: 3, action: 'questions' });
        expect(run.extra['X-BK-Submission']).toMatch(/^[A-Za-z0-9._:-]{8,200}$/);
        await waitFor(() => view.querySelector('.bk-bld-progress').textContent === 'Thinking about what to ask...');
        expect(view.querySelector('.bk-bld-progress').getAttribute('role')).toBe('status');
        await waitFor(() => view.querySelector('.bk-bld-primary').textContent === 'Write the campaign', 4000);
        expect(view.querySelector('.bk-bld-bar-note').textContent).toBe('2 questions are waiting on the Questions tab.');
        expect(view.bkBuilder.state.build.revision).toBe(5);
        const tab = view.querySelector('[data-bk-bld-tab=\'questions\'][role=\'tab\']');
        expect(tab.getAttribute('aria-label')).toBe('Questions, 2 waiting');
    }, 20000);

    test('a failed questions step names the reason in the bar and on the tab, with Ask again', async () => {
        const server = fakeServer(build(), {
            'POST /run': { joined: false, job: { jobId: 'j1', status: 'running', action: 'questions', progress: null }, generation: { operationId: 'op1', status: 'running', run: { action: 'questions' } } },
            'GET /job': { job: null, generations: [{ operationId: 'op1', status: 'failed', run: { action: 'questions' }, result: { failed: [{ part: 'questions', reason: 'context_too_small' }] } }] },
        });
        const view = await open(server);
        view.querySelector('.bk-bld-primary').click();
        await waitFor(() => view.querySelector('.bk-bld-job-alert').textContent);
        expect(view.querySelector('.bk-bld-job-alert').textContent).toBe('The questions were not written: the context window was too small.');
        expect(view.querySelector('.bk-bld-job-alert').getAttribute('role')).toBe('alert');
        await openQuestions(view);
        expect(view.querySelector('.bk-bld-questions .bk-error').textContent).toBe('Not written: the context window was too small. Choose a model with a larger context for this step, or attach fewer lorebooks.');
        expect(view.querySelector('.bk-bld-ask').textContent).toBe('Ask me questions');
    });

    test('with nothing connected the primary offers the model sheet instead of a job', async () => {
        const settings = { values: {}, storyteller: { active: null, profiles: [] } };
        const server = fakeServer(build(), {});
        const view = await open(server, { settings });
        expect(view.querySelector('.bk-bld-primary').textContent).toBe('Connect a model first');
        expect(server.calls.some(call => call.path.endsWith('/estimate'))).toBe(false);
    });
});
