// The two bundled kamige through the real server (plan 5, V3): begun from the
// Hall, chapter one played as written with no model call, and each Hall listing
// only its own.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { bundledKamige, bundledScenarios } from '../src/boxes-and-kitties/scenarios.js';
import { call, startServer } from './boxes-and-kitties-build-run-fixture.js';

const STORIES = Object.values(bundledKamige().entries);

async function ok(server, method, path, body) {
    const answer = await call(server, method, path, body);
    assert.ok(answer.status >= 200 && answer.status < 300, `${method} ${path}: ${answer.status} ${JSON.stringify(answer.data)}`);
    return answer.data;
}

async function begin(server, { scenario }) {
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
        revision: draft.revision, character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: scenario.recommendedTier, length: scenario.length,
    });
    return begun.campaignId;
}

/** The game once the turn being filed is on the record. */
async function settledState(server, id) {
    for (let tries = 0; tries < 200; tries++) {
        const { state } = await ok(server, 'GET', `/campaigns/${id}`);
        if (state.phase !== 'narrating') return state;
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('the turn was never told');
}

/** Says every line on offer, then answers, then moves on. */
function next(state) {
    const offered = state.choices?.offered ?? [];
    return offered.find(card => card.line?.topic?.startsWith('line-'))
        ?? offered.find(card => card.kind === 'leave' || card.line?.topic === 'leave')
        ?? offered.find(card => card.kind === 'decision')
        ?? offered.find(card => card.kind === 'scene-on')
        // A scene may need a line from each person, so take them in turn.
        ?? state.choices?.talks?.[state.turn % state.choices.talks.length];
}

/** Answers the scene's open question: once wrongly, which costs one try and nothing else, then rightly. */
async function answer(server, id, state, { world }) {
    const { left } = state.kamige.deduction;
    const at = world.sealed.kamige.chart.scenes.find(scene => scene.title === state.kamige.scene.title);
    const { answer: right } = world.sealed.kamige.deductions.find(entry => entry.id === at.deduction);
    const wrong = world.sealed.cast.find(person => person.id !== right.npc);
    const present = (seq, requestId, evidence) => ok(server, 'POST', `/campaigns/${id}/present`, { seq, requestId, evidence });

    const missed = await present(state.seq, `wrong-${at.id}`, { npc: wrong.id });
    assert.equal(missed.result.result, 'wrong');
    assert.equal(missed.state.kamige.deduction.left, left - 1);
    assert.equal(missed.state.turn, state.turn);
    assert.deepEqual(missed.state.sheet, state.sheet);

    // A proof may count as an item or as its Journal fact; a player shows one of them.
    const [kind, value] = Object.entries(right)[0];
    const solved = await present(missed.state.seq, `right-${at.id}`, { [kind]: value });
    assert.equal(solved.result.result, 'right');
    assert.ok(solved.result.text);
    assert.equal(solved.state.kamige.deduction ?? null, null);
}

/** Plays on to the end of a chapter, or until `stop` is true, and names the scenes it saw. */
async function playChapter(server, id, story, act, stop = () => false) {
    let state = await settledState(server, id);
    const titles = [];
    for (let steps = 0; state.act === act && state.phase !== 'awaiting-advance' && !stop(state); steps++) {
        assert.ok(steps < 120, `chapter ${act} ends, stuck in ${state.kamige.scene?.title}`);
        if (titles.at(-1) !== state.kamige.scene.title) titles.push(state.kamige.scene.title);
        if (state.kamige.deduction) {
            await answer(server, id, state, story);
        } else {
            const card = next(state);
            assert.ok(card, `something to press in ${state.kamige.scene.title}`);
            await ok(server, 'POST', `/campaigns/${id}/choose`, { seq: state.seq, choiceId: card.id });
        }
        state = await settledState(server, id);
    }
    return { state, titles };
}

describe('Bundled kamige through the server', () => {
    for (const story of STORIES) {
        it(`plays chapter one of ${story.scenario.title} with no model call`, async t => {
            const server = await startServer(t);
            const id = await begin(server, story);
            const asked = server.model.requests.length;
            const { titles } = await playChapter(server, id, story, 1);
            const chapter = story.world.sealed.kamige.chart.scenes.filter(scene => scene.act === 1).map(scene => scene.title);
            assert.deepEqual(titles, chapter);
            assert.equal(server.model.requests.length, asked, 'no words were asked of a model');
        });
    }

    it('hears Mrs Thistlewood in chapter two through the real routes, with no model call', async t => {
        const story = bundledKamige().entries['twelve-for-supper'];
        const { chart, testimonies: [hearing] } = story.world.sealed.kamige;
        const server = await startServer(t);
        const id = await begin(server, story);
        const asked = server.model.requests.length;
        const ended = await playChapter(server, id, story, 1);
        await ok(server, 'POST', `/campaigns/${id}/advance`, { seq: ended.state.seq, advanceId: 'hardy', rest: 0 });

        const opened = await settledState(server, id);
        assert.equal(opened.act, 2);
        assert.equal(opened.turns.at(-1).narrationSource, 'script', 'the chapter opens with its written words');
        assert.equal(opened.turns.at(-1).chosen ?? null, null);
        assert.deepEqual(opened.adventure?.leads ?? [], ended.state.adventure?.leads ?? [], 'no lead is added to a story written ahead');

        const before = await playChapter(server, id, story, 2, state => Boolean(state.kamige.testimony));
        assert.equal(before.state.kamige.testimony.open, false);
        const choose = async card => {
            const { seq } = await settledState(server, id);
            const reply = await ok(server, 'POST', `/campaigns/${id}/choose`, { seq, choiceId: card.id });
            assert.equal(reply.jobId ?? null, null, 'nothing is left to write');
            return reply.state;
        };
        let state = await choose(before.state.choices.offered.find(card => card.kind === 'hearing'));
        const { turn } = before.state;
        for (const { id: statement } of hearing.statements) {
            state = await choose(state.choices.offered.find(card => card.press === statement));
            assert.ok(state.kamige.testimony.statements.find(entry => entry.id === statement).pressed);
        }
        assert.equal(state.turn, turn, 'a hearing takes no turn');

        const present = (requestId, statement, evidence) => ok(server, 'POST', `/campaigns/${id}/present`, { seq: state.seq, requestId, statement, evidence });
        const missed = await present('wrong', hearing.statements[0].id, { item: 'van-slip' });
        assert.equal(missed.result.result, 'no-match');
        assert.equal(missed.state.kamige.testimony.patience.now, missed.state.kamige.testimony.patience.max - 1);
        assert.deepEqual([missed.state.sheet, missed.state.clocks, missed.state.kamige.meters], [state.sheet, state.clocks, state.kamige.meters]);
        const again = await present('wrong', hearing.statements[0].id, { item: 'van-slip' });
        assert.equal(again.duplicate, true);
        assert.equal(again.state.seq, missed.state.seq, 'the same request counts once');

        state = missed.state;
        for (const [index, { statement, evidence, reveal }] of hearing.contradictions.entries()) {
            const [kind, value] = Object.entries(evidence)[0];
            const { result, state: after } = await present(`right-${index}`, statement, { [kind]: value });
            assert.deepEqual(result, { result: 'contradiction', text: reveal });
            state = after;
        }
        assert.equal(state.kamige.testimony ?? null, null);
        assert.equal(state.kamige.verdict.reason, 'solved');

        const after = await playChapter(server, id, story, 2);
        assert.equal(after.state.phase, 'awaiting-advance');
        assert.deepEqual([...before.titles, ...after.titles.slice(after.titles[0] === before.titles.at(-1) ? 1 : 0)], [...new Set(chart.scenes.filter(scene => scene.act === 2).map(scene => scene.title))]);
        assert.equal(server.model.requests.length, asked, 'no words were asked of a model');
    });

    it('opens on Classic VN at both sizes and keeps the text size the player chose', async t => {
        const server = await startServer(t);
        const { revision } = await ok(server, 'GET', '/settings');
        const chosen = await ok(server, 'PUT', '/ui', { revision, ui: { desktopPreset: 'cinema-dock', phonePreset: 'cinema-dock', overrides: { type: { size: 20 }, stage: { scrim: 50 } } } });
        assert.ok(chosen);
        const { ui } = await ok(server, 'GET', `/campaigns/${await begin(server, bundledKamige().entries['kneading-you'])}/look`);
        assert.deepEqual([ui.desktopPreset, ui.phonePreset, ui.overrides], ['classic-adv', 'classic-adv', { type: { size: 20 } }]);
        const campaign = await begin(server, Object.values(bundledScenarios().entries)[0]);
        assert.equal((await ok(server, 'GET', `/campaigns/${campaign}/look`)).ui, null, 'a campaign keeps the look of the account');
    });

    it('blames no connection for words written ahead', async t => {
        const server = await startServer(t);
        // An account whose connection has no model, as on a fresh install.
        const noModel = () => { throw new Error('Save a model in this connection profile'); };
        Object.assign(server.model.modules.profiles, { captureGenerationBinding: noModel, resolveGenerationProfile: noModel });
        const id = await begin(server, bundledKamige().entries['kneading-you']);
        // The notice travels beside the state, not in it.
        const noticeOf = async game => {
            const { storyteller } = await ok(server, 'GET', `/campaigns/${game}`);
            assert.ok(storyteller && 'notice' in storyteller, 'the answer says whether there is a notice');
            return storyteller.notice;
        };
        let state = await settledState(server, id);
        assert.equal(state.opening.source, 'script');
        assert.equal(await noticeOf(id), null);
        while (state.turn === 1) {
            await ok(server, 'POST', `/campaigns/${id}/choose`, { seq: state.seq, choiceId: next(state).id });
            state = await settledState(server, id);
        }
        assert.equal(await noticeOf(id), null);

        const campaign = await begin(server, Object.values(bundledScenarios().entries)[0]);
        let told = await noticeOf(campaign);
        for (let tries = 0; tries < 100 && !told; tries++) {
            await new Promise(resolve => setTimeout(resolve, 50));
            told = await noticeOf(campaign);
        }
        assert.equal(told?.step, 'opening', 'a campaign still says why its opening is the template');
    });

    it('lists a kamige in its own Hall and nowhere in the campaign one', async t => {
        const server = await startServer(t);
        const before = await ok(server, 'GET', '/overview');
        const id = await begin(server, STORIES[0]);
        const campaigns = await ok(server, 'GET', '/overview');
        const kamige = await ok(server, 'GET', '/overview?kind=kamige');
        assert.deepEqual(campaigns.active, before.active);
        assert.deepEqual(campaigns.scenarios.map(card => card.id), before.scenarios.map(card => card.id));
        assert.deepEqual(kamige.active.map(row => row.id), [id]);
        assert.deepEqual(kamige.scenarios.map(card => card.id).sort(), STORIES.map(story => story.scenario.id).sort());

        const cards = (await ok(server, 'GET', '/scenarios?kind=kamige')).bundled;
        const bakery = cards.find(card => card.id === 'kneading-you');
        assert.equal(bakery.genreLabel, 'Romance');
        assert.deepEqual(bakery.levels, ['mild']);
        assert.match(cards.find(card => card.id === 'twelve-for-supper').description, /Content level: Grim\./);
        const sent = JSON.stringify([kamige, cards]);
        for (const hidden of ['"chart"', '"endings"', '"routes"', '"talks"', '"scripts"', 'thirteen-for-supper']) {
            assert.ok(!sent.includes(hidden), `${hidden} stays on the server`);
        }
        assert.equal((await call(server, 'GET', '/overview?kind=novel')).status, 400);
        assert.deepEqual((await ok(server, 'GET', '/archive?kind=kamige')), await ok(server, 'GET', '/archive'), 'both archives are empty');
    });

    it('refuses the romance genre in a campaign, however it is asked for', async t => {
        const server = await startServer(t);
        const refused = (answer, error) => {
            assert.equal(answer.status, 400, JSON.stringify(answer.data));
            if (error) assert.equal(answer.data.error, error);
        };
        const made = { genre: 'noir-detective', premise: { setting: 'A wet city.', playerRole: 'A clerk.', objective: 'Find the thief.', threat: 'The mayor.' } };
        refused(await call(server, 'POST', '/drafts', { ...made, genre: 'romance' }), 'unknown_genre');
        refused(await call(server, 'POST', '/drafts', { ...made, secondaryGenre: 'romance' }), 'unknown_genre');
        const { draft } = await ok(server, 'POST', '/drafts', made);
        refused(await call(server, 'PUT', `/drafts/${draft.id}`, { revision: draft.revision, genre: 'romance' }), 'unknown_genre');

        const { scenario } = await ok(server, 'GET', '/scenarios/ashfall-road');
        refused(await call(server, 'POST', '/scenarios', { scenario: { ...scenario, id: undefined, prebuiltWorld: null, genre: 'romance', secondaryGenre: null } }));
        refused(await call(server, 'POST', '/scenarios', { scenario: { ...scenario, id: undefined, prebuiltWorld: null, secondaryGenre: 'romance' } }));
    });
});

describe('Presents in Kneading You', () => {
    it('hands out the box in scene three, and warms somebody once a chapter with a present', async t => {
        const server = await startServer(t);
        const story = STORIES.find(entry => entry.scenario.id === 'kneading-you');
        const id = await begin(server, story);
        let state = await settledState(server, id);
        const choose = async card => {
            await ok(server, 'POST', `/campaigns/${id}/choose`, { seq: state.seq, choiceId: card.id });
            state = await settledState(server, id);
        };
        for (let n = 0; n < 60 && state.kamige.scene.title !== 'An Hour While It Proves'; n++) await choose(next(state));
        assert.equal(state.kamige.scene.title, 'An Hour While It Proves');

        await choose(state.choices.talks.find(card => card.npc === 'billie-oduya' || card.line?.npc === 'billie-oduya'));
        await choose(state.choices.offered.find(card => card.line?.topic === 'line-lost-box'));
        const presents = state.sheet.inventory.filter(item => item.key.startsWith('gift-')).map(item => item.name);
        assert.deepEqual(presents, ['A proper bread knife', 'Hand warmers', 'A pencil that is not from the office']);

        const heart = () => state.kamige.bonds.find(bond => bond.npc === 'billie-oduya').meters.find(meter => meter.id === 'heart').value;
        await ok(server, 'PUT', `/campaigns/${id}/table`, { seq: state.seq, exactMeters: true });
        state = await settledState(server, id);
        const before = heart();
        const give = (itemKey, requestId) => ok(server, 'POST', `/campaigns/${id}/item`, { seq: state.seq, requestId, verb: 'give', itemKey, npc: 'billie-oduya' });
        await give('gift-hand-warmers', 'first');
        state = await settledState(server, id);
        assert.equal(heart(), before + 1);
        assert.equal(state.sheet.inventory.some(item => item.key === 'gift-hand-warmers'), false);
        const again = await give('gift-bread-knife', 'second');
        assert.match(JSON.stringify(again), /already have a gift from you this chapter/);
        state = await settledState(server, id);
        assert.equal(heart(), before + 1);
        assert.ok(state.sheet.inventory.some(item => item.key === 'gift-bread-knife'), 'a refused present stays with you');
    });
});
