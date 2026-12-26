/* global globalThis */
import { afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import { MiniEvent, installMiniDom, settle, waitFor } from './boxes-and-kitties-mini-dom.js';

// The Game Master's questions on the builder screen (plan 1.5, 3.13, 4.6): a round says who asked,
// carries the greeting and the voiced wording with 'In plain words' beneath; a failed voice shows the
// plain questions with the reason; no Game Master offers the picker; chips and character checks stay
// plain; model text carries data-i18n-ignore; answers survive a round a job adds; the request count
// line counts thinking steps and the voice call; 'Ask me questions' runs a job and shows its round.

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

async function open(server, { settings = null, gms = { house: [BEAU], custom: [] }, onPlay, ...rest } = {}) {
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
        onPlay,
        ...rest,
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

describe('The Game Master\'s questions', () => {
    test('a round shows who asked, the greeting, the voiced line and \'In plain words\'', async () => {
        const view = await open(fakeServer(build({ interview: { rounds: [round()], characterChecks: [] } })));
        await openQuestions(view);
        const head = view.querySelector('.bk-bld-round .bk-bld-asker');
        expect(head.querySelector('.bk-bld-item-title').textContent).toBe('Asked by Beau');
        expect(head.querySelector('.bk-bld-asker-portrait').getAttribute('src')).toBe('/img/boxes-and-kitties/gms/beau/portrait.webp');
        expect(head.querySelector('.bk-bld-greeting').textContent).toBe('Pull up a crate, friend (=^･ω･^=)');
        const first = view.querySelector('[data-bk-question=\'round-1/q-1\']');
        expect(first.querySelector('.bk-bld-q').textContent).toBe('So, how grim are we going tonight?');
        expect(first.querySelector('.bk-bld-plain summary').textContent).toBe('In plain words');
        expect(first.querySelector('.bk-bld-plain p').textContent).toBe('How dark should it get?');
        // The answer box is labelled by the question a screen reader hears.
        expect(first.querySelector('textarea').getAttribute('aria-labelledby')).toBe(first.querySelector('.bk-bld-q').id);
        // A question the Game Master did not word is shown plain, with no disclosure.
        const second = view.querySelector('[data-bk-question=\'round-1/q-2\']');
        expect(second.querySelector('.bk-bld-q').textContent).toBe('Who do you play?');
        expect(second.querySelector('.bk-bld-plain')).toBeNull();
        // Everything a model wrote is left alone by translation.
        for (const node of [head.querySelector('.bk-bld-greeting'), first.querySelector('.bk-bld-q'), first.querySelector('.bk-bld-plain p'), ...first.querySelectorAll('.bk-bld-pick')]) {
            expect(node.getAttribute('data-i18n-ignore')).toBe('true');
        }
        expect(view.querySelector('.bk-bld-nogm')).toBeNull();
    });

    test('a failed voice shows the plain questions with the real reason', async () => {
        const failed = round({ greeting: '', voiceFailed: 'timeout', questions: round().questions.map(item => ({ ...item, voiced: null })) });
        const view = await open(fakeServer(build({ interview: { rounds: [failed], characterChecks: [] } })));
        await openQuestions(view);
        expect(view.querySelectorAll('.bk-bld-round .bk-bld-q').map(node => node.textContent)).toEqual(['How dark should it get?', 'Who do you play?']);
        expect(view.querySelector('.bk-bld-asker').textContent).toContain('Beau could not ask these: the model took too long. They are in plain words.');
        expect(view.querySelector('.bk-bld-plain')).toBeNull();
        expect(questions.voiceNote({ voiceFailed: 'checks_failed', askedBy: { displayName: 'Bella' } })).toBe('Bella could not ask these: the reply did not follow the table rules. They are in plain words.');
    });

    test('with no Game Master the questions are plain and the picker is offered', async () => {
        const plain = round({ askedBy: null, greeting: '', questions: round().questions.map(item => ({ ...item, voiced: null })) });
        const view = await open(fakeServer(build({ setup: { ...build().setup, gm: null }, interview: { rounds: [plain], characterChecks: [] } })));
        await openQuestions(view);
        expect(view.querySelector('.bk-bld-nogm').textContent).toContain('Pick a Game Master and they will ask the questions.');
        expect(view.querySelector('.bk-bld-asker .bk-bld-item-title').textContent).toBe('In plain words');
        expect(view.querySelector('.bk-bld-asker-portrait')).toBeNull();
        view.querySelector('.bk-bld-pick-gm').click();
        await waitFor(() => view.querySelector('.bk-bld-panel[data-bk-bld-tab=\'brief\'] .bk-bld-gm'));
        expect(view.querySelector('[data-bk-bld-tab=\'brief\'][role=\'tab\']').getAttribute('aria-selected')).toBe('true');
    });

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

    test('a kamige shows a check about its Game Master only while they are in the story to be bonded with', async () => {
        installPage();
        const { renderTab } = await import('../public/scripts/boxes-and-kitties/builder/questions.js');
        const about = (id, kind) => ({ id, subject: { kind, key: id }, trait: 'relationships', asWritten: 'Keeps to himself.', proposed: 'Falls for a guest.', decision: 'keep' });
        const shown = ({ gmInStory, bonded, shell = { SAY: {} } }) => {
            const view = renderTab('questions', {
                shell,
                state: {
                    interview: () => ({ rounds: [], characterChecks: [about('beau', 'gm'), about('mira.png', 'card')] }),
                    setup: () => ({ gm: 'beau', gmInStory }), brief: () => ({ kamige: { bonded } }), subscribe: () => () => {},
                },
            });
            const ids = [...view.element.querySelectorAll('[data-bk-check]')].map(node => node.dataset.bkCheck);
            view.dispose();
            return ids;
        };
        expect(shown({ gmInStory: true, bonded: ['npc-gm-avatar'] })).toEqual(['beau', 'mira.png']);
        expect(shown({ gmInStory: false, bonded: ['npc-gm-avatar'] })).toEqual(['mira.png']);
        expect(shown({ gmInStory: true, bonded: [] })).toEqual(['mira.png']);
        expect(shown({ gmInStory: false, bonded: [], shell: null })).toEqual(['beau', 'mira.png']);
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

    test('pending Allow never applies to a replacement check with the same id or a new card hash', () => {
        const base = {
            id: 'check-1',
            subject: { kind: 'card', key: 'mira.png', cardHash: 'a'.repeat(64) },
            trait: 'relationships',
            asWritten: 'She is betrothed to Rowan.',
            proposed: 'Mira may bond in this kamige.',
            decision: 'keep',
        };
        const mine = { rounds: [], characterChecks: [{ ...base, decision: 'allow' }] };
        // Identical check keeps pending Allow.
        expect(questions.answersOver({ rounds: [], characterChecks: [base] }, mine).characterChecks[0].decision).toBe('allow');
        // Any change in proposal, quote, trait, subject, cardHash, or id drops the stale Allow.
        for (const changed of [
            { ...base, proposed: 'Mira ends her betrothal to Rowan.' },
            { ...base, asWritten: 'She is betrothed to Rowan. That story is false.' },
            { ...base, trait: 'personality' },
            { ...base, subject: { ...base.subject, key: 'other.png' } },
            { ...base, subject: { ...base.subject, cardHash: 'b'.repeat(64) } },
            { ...base, id: 'check-2' },
        ]) {
            const merged = questions.answersOver({ rounds: [], characterChecks: [changed] }, mine);
            expect(merged.characterChecks[0].decision).toBe('keep');
        }
    });

    test('pending Allow race across 409 conflict drops stale consent and redraws Keep as written', async () => {
        const initialCheck = {
            id: 'check-1',
            subject: { kind: 'card', key: 'mira.png', cardHash: 'a'.repeat(64) },
            trait: 'relationships',
            asWritten: 'She is betrothed to Rowan.',
            proposed: 'Mira may bond in this kamige.',
            decision: 'keep',
        };
        const replacedCheck = {
            ...initialCheck,
            subject: { ...initialCheck.subject, cardHash: 'b'.repeat(64) },
            proposed: 'Mira breaks off her betrothal to Rowan.',
        };
        const server = fakeServer(build({ revision: 1, interview: { rounds: [], characterChecks: [initialCheck] } }));
        let conflicted = false;
        server.builderApi.save = async (_id, body) => {
            server.saves.push(body);
            if (!conflicted) {
                conflicted = true;
                server.build = { ...server.build, revision: 2, interview: { rounds: [], characterChecks: [replacedCheck] } };
                const err = new Error('Changed');
                err.status = 409;
                err.code = 'build_changed';
                throw err;
            }
            server.build = { ...server.build, revision: server.build.revision + 1, interview: body.interview ?? server.build.interview };
            return { build: server.build };
        };
        const view = await open(server);
        // Mirrors job.js while a background job is active: a 409 triggers recover -> adopt -> retry.
        view.bkBuilder.state.recover = async () => (await server.builderApi.read()).build;
        await openQuestions(view);
        const choices = () => view.querySelectorAll('[data-bk-check=\'check-1\'] [data-bk-decision]');
        choices()[1].click();
        expect(choices()[1].getAttribute('aria-pressed')).toBe('true');
        await view.bkBuilder.state.flush();
        await waitFor(() => server.saves.length >= 2);
        expect(server.saves.at(-1).interview.characterChecks[0].decision).toBe('keep');
        expect(choices().map(node => node.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    });
});

describe('Asking for questions', () => {
    test('the request count line counts thinking steps and the voice call', async () => {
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

    test('the estimate waits for the Game Master pick to be saved, then counts the voice call', async () => {
        const server = fakeServer(build({ setup: { ...build().setup, gm: null } }), {
            'POST /estimate': (_body, current) => ({ plan: { requests: current.build.setup.gm ? 2 : 1, thinking: 0 } }),
        });
        server.builderApi.save = async (_id, body) => {
            server.build = { ...server.build, revision: server.build.revision + 1, setup: body.setup ?? server.build.setup };
            return { build: server.build };
        };
        const view = await open(server);
        await waitFor(() => view.querySelector('.bk-bld-progress').textContent === 'About 1 request');
        const asked = () => server.calls.filter(call => call.path.endsWith('/estimate')).length;
        const before = asked();
        view.bkBuilder.state.editSetup({ gm: 'beau' });
        await settle();
        expect(asked()).toBe(before);
        await view.bkBuilder.state.flush();
        await waitFor(() => view.querySelector('.bk-bld-progress').textContent === 'About 2 requests');
        expect(asked()).toBe(before + 1);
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
                // Nothing runs until the player asks; then one poll while the Game Master words the round.
                if (polls < 0) return { job: null, generations: [] };
                polls += 1;
                if (polls === 1) return { job: { jobId: 'j1', status: 'running', action: 'questions', progress: { total: 2, done: 1, running: ['ask'], parts: {}, thinking: true } }, generations: [{ operationId: 'op1', jobId: 'j1', status: 'running' }] };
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
        await waitFor(() => /Beau is putting the questions in their own words/.test(view.querySelector('.bk-bld-progress').textContent));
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

describe('What the server changed by itself', () => {
    test('is said once above the kamige, until it is pressed away', async () => {
        const server = fakeServer(build({ kind: 'kamige' }));
        const save = server.builderApi.save;
        const notices = ['3 points were taken off.', 'Look at them on the Scenes tab.'];
        server.builderApi.save = async (id, body) => ({ ...await save(id, body), notices });
        const view = await open(server, { localizeMessage: text => `[${text}]` });
        const { state } = view.bkBuilder;
        const told = () => view.querySelectorAll('[data-bk-bld-told]');
        await waitFor(() => view.querySelector('.bk-bld-primary'));
        expect(told()).toHaveLength(0);

        state.editTitle('One');
        await state.flush();
        expect(told()).toHaveLength(1);
        expect(told()[0].getAttribute('role')).toBe('alert');
        // Each is translated whole before it is shown; the names in it are not looked up again.
        const lines = [...told()[0].querySelectorAll('p')];
        expect(lines.map(line => line.textContent)).toEqual(notices.map(text => `[${text}]`));
        expect(lines.every(line => line.hasAttribute('data-i18n-ignore'))).toBe(true);

        server.builderApi.save = save;
        state.editTitle('Two');
        await state.flush();
        expect(told()).toHaveLength(1);
        told()[0].querySelector('button').click();
        expect(told()).toHaveLength(0);

        // The answer to laying out the chapters is kept whole.
        state.adopt(server.build, { build: server.build, slots: { loot: 3 }, notices: [...notices] });
        expect(state.answer.slots).toEqual({ loot: 3 });
        expect(told()).toHaveLength(1);
    });
});

describe('Play after a save that failed', () => {
    for (const kind of ['campaign', 'kamige']) {
        test(`starts nothing in a ${kind}, keeps the words, and plays once they are saved`, async () => {
            const whole = build({ kind });
            const extra = kind === 'kamige' ? ['scenes', 'talks', 'script', 'testimonies', 'bonds', 'routes', 'loops'] : [];
            for (const part of [...Object.keys(whole.parts), ...extra]) whole.parts[part] = { value: {}, ...whole.parts[part], status: 'edited' };
            const server = fakeServer(whole);
            const save = server.builderApi.save;
            server.builderApi.save = async () => { throw Object.assign(new Error('offline'), { status: 500 }); };
            const played = [];
            const view = await open(server, { onPlay: async id => { played.push(id); } });
            const { state } = view.bkBuilder;
            const primary = view.querySelector('.bk-bld-primary');
            await waitFor(() => primary.dataset.bkMode === 'play');
            state.editTitle('The Salt Road Again');

            primary.click();
            await waitFor(() => !primary.disabled);
            expect(played).toEqual([]);
            expect(view.querySelector('.bk-bld-job-alert').textContent).toBe('Your last changes are not saved yet, so the story did not start. Try again in a moment.');
            expect(state.title()).toBe('The Salt Road Again');

            server.builderApi.save = save;
            primary.click();
            await waitFor(() => played.length);
            expect(played).toEqual([ID]);
            expect(server.saves.at(-1).title).toBe('The Salt Road Again');
            expect(view.querySelector('.bk-bld-job-alert').textContent).toBe('');
        });
    }
});

describe('The model tools of a kamige', () => {
    const OWN = ['scenes', 'talks', 'script', 'testimonies', 'bonds', 'routes', 'loops'];
    const kamige = () => {
        const whole = build({ kind: 'kamige' });
        for (const part of OWN) whole.parts[part] = { value: {}, status: 'empty', locked: false };
        return whole;
    };
    const tell = (view, server, toWrite) => view.bkBuilder.state.adopt(server.build, { build: server.build, toWrite });

    test('ask, write, then play, by what the account says is still blank', async () => {
        const server = fakeServer(kamige());
        const view = await open(server, { onPlay: async () => {} });
        const primary = view.querySelector('.bk-bld-primary');
        expect([...view.querySelectorAll('[role=\'tab\']')].map(tab => tab.dataset.bkBldTab)).toEqual(['brief', 'questions', 'premise', 'world', 'cast', 'scenes', 'puzzles', 'routes', 'story', 'opening', 'party']);
        await waitFor(() => primary.textContent === 'Ask me questions');
        view.bkBuilder.state.adopt({ ...server.build, interview: { rounds: [round()] } }, { build: server.build, toWrite: ['scenes', 'loops'] });
        await waitFor(() => primary.textContent === 'Write the kamige');
        // Later tellings and other extras never hold the story back.
        tell(view, server, ['loops', 'keepsakes']);
        await waitFor(() => primary.textContent === 'Play');
    });

    test('leave Play in place when nothing is connected', async () => {
        const server = fakeServer(kamige());
        const view = await open(server, { settings: { values: {}, storyteller: { active: null, profiles: [] } } });
        expect(view.querySelector('.bk-bld-primary').textContent).toBe('Play');
    });

    test('say what is running and what came back in a kamige\'s own words', async () => {
        const shell = await import('../public/scripts/boxes-and-kitties/builder/kamige-shell.js');
        const at = (action, running, extra) => job.progressLine({ action, parts: ['talks'], progress: { running, done: 3, total: 20, ...extra } }, 'Beau', shell);
        expect(at('write', ['talks', 'talks', 'routes'])).toBe('Writing the lines and the routes: 3 of 20 steps done');
        expect(at('write', ['scenes'], { thinking: true })).toBe('Thinking about the scenes: 3 of 20 steps done');
        expect(at('review', ['review'])).toBe('Checking the kamige: 3 of 20 questions answered');
        expect(at('revise', ['talks'])).toBe('Writing a suggestion for the lines...');
        expect(at('sample-opening', ['opening'])).toBe('Writing a sample scene...');
        expect(shell.words({ scenes: [{ id: 'c1s1', title: 'The lamp', goal: 'Find it' }] }, { scenes: [{ id: 'c1s1', title: 'A door', goal: 'Find it' }] })).toBe('The lamp');
    });

    test('take no press on the check until the job before it has ended', async () => {
        const ticket = { operationId: 'op1', status: 'running', run: { action: 'sample-opening' } };
        let running = true;
        const server = fakeServer(kamige(), { 'GET /job': () => (running
            ? { job: { action: 'sample-opening', parts: ['opening'], progress: { running: ['opening'], done: 0, total: 1 } }, generations: [ticket] }
            : { job: null, generations: [{ ...ticket, status: 'completed', result: {} }] }) });
        const view = await open(server);
        await waitFor(() => view.querySelector('.bk-bld-primary').textContent === 'Stop');
        const fine = view.querySelector('[data-bk-bld-fine]');
        fine.open = true;
        fine.dispatchEvent(new globalThis.Event('toggle'));
        await waitFor(() => view.querySelector('.bk-bld-review'));
        const check = view.querySelector('.bk-bld-review');
        expect(check.disabled).toBe(true);
        running = false;
        await waitFor(() => !check.disabled, 5000);
    });

    test('lead from what the game found to its place, and ask for a change to the rest', async () => {
        const findings = [{ id: 'finding-1', part: 'premise', issue: 'The premise has no title.', suggestion: '', exact: true }, { id: 'finding-2', part: 'bonds', issue: 'The clue is wrong.', suggestion: 'Change it.' }];
        const server = fakeServer(kamige(), { 'GET /job': { job: null, generations: [{ operationId: 'op1', status: 'completed', run: { action: 'review' }, result: { findings, failed: [], reviewedRevision: 3 } }] } });
        const view = await open(server);
        await waitFor(() => view.querySelectorAll('.bk-bld-finding').length === 2);
        const [own, asked] = view.querySelectorAll('.bk-bld-finding');
        expect(own.querySelector('button').textContent).toBe('Open it');
        expect(asked.querySelector('.bk-bld-item-title').textContent).toBe('The bonds');
        expect(asked.querySelector('button').textContent).toBe('Ask for this change');
        own.querySelector('button').click();
        await waitFor(() => view.querySelector('.bk-bld-panel').dataset.bkBldTab === 'premise');
    });
});
