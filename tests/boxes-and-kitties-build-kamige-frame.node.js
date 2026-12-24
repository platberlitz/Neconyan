// The chapters of a kamige laid out for somebody who writes by hand (milestone V10).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { call, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { ok } from './boxes-and-kitties-kamige-server.js';

const LIKES = { likes: ['honest', 'gentle', 'playful', 'curious'], dislikes: ['pushy', 'blunt', 'secretive', 'reckless'] };

/** An open kamige with everything but its scenes, endings, routes and bonds. */
async function begun(server, { length = 'short', kamige = { focus: 'romance' }, from = 'kneading-you' } = {}) {
    const { build: story } = await ok(server, 'POST', '/builds', { kind: 'kamige', scenarioId: from, sealed: false });
    const { build } = await ok(server, 'POST', '/builds', { kind: 'kamige', title: 'By hand' });
    const value = part => ({ value: story.parts[part].value });
    return ok(server, 'PUT', `/builds/${build.id}`, {
        revision: build.revision,
        brief: { ...build.brief, kamige },
        parts: { premise: { value: { ...story.parts.premise.value, length } }, core: value('core'), cast: value('cast'), places: value('places'), finale: value('finale'), facts: value('facts'), ...(kamige.focus === 'romance' ? {} : { loot: value('loot') }) },
    });
}

/** Every blank filled, the way a person would fill it on the page. */
const written = ({ scenes, flags }) => ({
    flags,
    scenes: scenes.map((scene, n) => ({
        ...scene,
        title: `Scene number ${n + 1}`,
        goal: 'Find out what is wanted here.',
        decisions: scene.decisions.map(decision => ({
            ...decision,
            prompt: decision.prompt || 'What do you say to that?',
            options: decision.options.map((option, at) => ({ ...option, label: `Give answer number ${at + 1}` })),
        })),
    })),
});

describe('The chapters laid out for writing by hand', () => {
    it('leaves every word to the person, and plays once the blanks are filled', async t => {
        const server = await startServer(t);
        const { build, names } = await begun(server);
        const early = await call(server, 'POST', '/drafts', { buildId: build.id });
        assert.equal(early.status, 409);
        assert.deepEqual(early.data.problems.map(problem => problem.part), ['endings', 'scenes', 'bonds', 'routes']);

        const laid = (await ok(server, 'POST', `/builds/${build.id}/frame`, { revision: build.revision })).build;
        const { scenes } = laid.parts.scenes.value;
        assert.equal(scenes.length, 20);
        assert.deepEqual(laid.brief.kamige.bonded, names.people.slice(0, 2).map(person => person.id));
        assert.ok(scenes.every(scene => scene.title === '' && scene.goal === '' && scene.decisions.every(decision => decision.options.every(option => option.label === ''))));
        const prompts = scenes.flatMap(scene => scene.decisions.map(decision => decision.prompt)).filter(Boolean);
        assert.deepEqual(prompts, ['This choice decides whose story you follow.']);
        assert.ok(laid.parts.endings.value.every(ending => ending.title === '' && ending.epilogue === ''));

        const { build: full } = await ok(server, 'PUT', `/builds/${build.id}`, {
            revision: laid.revision,
            parts: {
                scenes: { value: written(laid.parts.scenes.value) },
                endings: { value: laid.parts.endings.value.map((ending, n) => ({ ...ending, title: `Ending ${n + 1}`, epilogue: 'The door closes, and you know why.' })) },
                bonds: { value: { people: Object.fromEntries(laid.brief.kamige.bonded.map(id => [id, LIKES])) } },
            },
        });
        const played = await call(server, 'POST', '/drafts', { buildId: full.id });
        assert.equal(played.status, 201, JSON.stringify(played.data).slice(0, 600));
    });

    it('plays a mystery without bonds, whose only meter moves at the price of a hearing', async t => {
        const server = await startServer(t);
        const meters = [{ id: 'meter-1', name: 'Suspicion', icon: 'eye', scope: 'story' }];
        const { build, names } = await begun(server, { from: 'twelve-for-supper', kamige: { focus: 'mystery', bonds: false, meters } });
        const laid = (await ok(server, 'POST', `/builds/${build.id}/frame`, { revision: build.revision })).build;
        const scenes = written(laid.parts.scenes.value);
        const first = scenes.scenes[0];
        const heard = scenes.scenes.find(scene => scene.act === 2 && scene.kind === 'story');
        const [npc] = names.people.map(person => person.id);
        const fact = laid.parts.facts.value.find(entry => entry.id).id;
        Object.assign(first, { present: [npc], required: ['ask-first'] });
        Object.assign(heard, { present: [npc], kind: 'testimony', testimony: 'hearing-1' });
        const hearing = {
            id: 'hearing-1', npc, scene: heard.id, title: 'What was seen', pattern: 'lie',
            statements: ['Nobody was there.', 'I was asleep.', 'The door was shut.'].map((text, n) => ({ id: `statement-${n + 1}`, text, press: { gist: 'It is said again, and slower.' } })),
            contradictions: [{ statement: 'statement-1', evidence: { fact }, effects: [], next: 'solved', reveal: 'A long silence.', hints: ['Think back.', 'Somebody was there.', 'Show what you learned.'] }],
            routes: {
                skill: { text: 'Press the point until it gives', skills: ['persuade'], band: 'easy', risk: 'low', stakes: ['nerve'] },
                costly: { text: 'Let it go for tonight', says: 'Ask me another day.', effects: [{ type: 'meter.add', meter: 'meter-1', amount: 1 }] },
            },
            rewards: [],
        };
        const { build: full } = await ok(server, 'PUT', `/builds/${build.id}`, {
            revision: laid.revision,
            parts: {
                scenes: { value: scenes },
                talks: { value: { [first.id]: [{ id: 'ask-first', npc, kind: 'ask', label: 'Ask what happened last night', gist: 'The answer comes too fast.', effects: [{ type: 'fact.reveal', id: fact }] }] } },
                testimonies: { value: { testimonies: [hearing], deductions: [] } },
                endings: { value: laid.parts.endings.value.map((ending, n) => ({ ...ending, title: `Ending ${n + 1}`, epilogue: 'The door closes, and you know why.' })) },
            },
        });
        const played = await call(server, 'POST', '/drafts', { buildId: full.id });
        assert.equal(played.status, 201, JSON.stringify(played.data.errors ?? played.data).slice(0, 600));
    });

    it('leads to the part and the scene that need work', async t => {
        const server = await startServer(t);
        const { build } = await begun(server);
        const laid = (await ok(server, 'POST', `/builds/${build.id}/frame`, { revision: build.revision })).build;
        const scenes = written(laid.parts.scenes.value);
        scenes.scenes[1].decisions[0].options[0].label = '';
        await ok(server, 'PUT', `/builds/${build.id}`, {
            revision: laid.revision,
            parts: {
                scenes: { value: scenes },
                endings: { value: laid.parts.endings.value.map((ending, n) => ({ ...ending, title: `Ending ${n + 1}`, epilogue: 'The door closes, and you know why.' })) },
                bonds: { value: { people: Object.fromEntries(laid.brief.kamige.bonded.map(id => [id, LIKES])) } },
            },
        });
        const refused = await call(server, 'POST', '/drafts', { buildId: build.id });
        assert.equal(refused.status, 409);
        const [problem] = refused.data.problems;
        assert.equal(problem.part, 'scenes');
        assert.ok(problem.id?.startsWith(scenes.scenes[1].id), JSON.stringify(refused.data.problems));
        assert.ok(refused.data.message.includes(problem.text));
    });

    it('never writes over work, and says what it needs first', async t => {
        const server = await startServer(t);
        const { build: empty } = await ok(server, 'POST', '/builds', { kind: 'kamige', title: 'Nothing yet' });
        const early = await call(server, 'POST', '/drafts', { buildId: empty.id });
        assert.deepEqual([early.status, early.data.error, early.data.problems[0].part], [409, 'build_unfinished', 'premise']);
        const frame = (id, revision) => call(server, 'POST', `/builds/${id}/frame`, { revision });
        assert.deepEqual([(await frame(empty.id, empty.revision)).data.error], ['frame_needs_parts']);

        const { build, names } = await begun(server);
        const { build: laid } = await ok(server, 'POST', `/builds/${build.id}/frame`, { revision: build.revision });
        assert.equal((await frame(build.id, laid.revision)).data.error, 'frame_not_empty');
        assert.equal((await ok(server, 'GET', `/builds/${build.id}`)).build.revision, laid.revision, 'nothing was saved');

        const crowded = await begun(server, { kamige: { focus: 'romance', bonded: names.people.slice(0, 3).map(person => person.id) } });
        const refused = await frame(crowded.build.id, crowded.build.revision);
        assert.deepEqual([refused.status, refused.data.error], [409, 'frame_too_many']);

        const { build: campaign } = await ok(server, 'POST', '/builds', { title: 'A campaign' });
        assert.equal((await frame(campaign.id, campaign.revision)).data.error, 'no_frame');
        const { build: sealed } = await ok(server, 'POST', '/builds', { kind: 'kamige', scenarioId: 'twelve-for-supper' });
        assert.equal((await frame(sealed.id, sealed.revision)).data.error, 'no_frame');
    });
});
