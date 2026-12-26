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

/** Every blank of a laid out build filled, with a hearing in chapter 2 that costs `price` when the story needs one. */
function filled(laid, names, price = null) {
    const scenes = written(laid.parts.scenes.value);
    const { bonded } = laid.brief.kamige;
    const parts = {
        scenes: { value: scenes },
        endings: { value: laid.parts.endings.value.map((ending, n) => ({ ...ending, title: `Ending ${n + 1}`, epilogue: 'The door closes, and you know why.' })) },
    };
    if (bonded?.length) parts.bonds = { value: { people: Object.fromEntries(bonded.map(id => [id, LIKES])) } };
    const { lock, routes } = laid.parts.routes.value;
    if (lock?.ask) parts.routes = { value: { routes, lock: { ...lock, ask: { ...lock.ask, options: lock.ask.options.map((option, at) => ({ ...option, label: `Follow story number ${at + 1}` })) } } } };
    if (!price) return parts;
    const npc = names.people[0].id;
    const fact = laid.parts.facts.value.find(entry => entry.id).id;
    const first = scenes.scenes[0];
    const heard = scenes.scenes.find(scene => scene.act === 2 && scene.kind === 'story');
    Object.assign(first, { present: [npc], required: ['ask-first'] });
    Object.assign(heard, { present: [npc], kind: 'testimony', testimony: 'hearing-1' });
    parts.talks = { value: { [first.id]: [{ id: 'ask-first', npc, kind: 'ask', label: 'Ask what happened last night', gist: 'The answer comes too fast.', effects: [{ type: 'fact.reveal', id: fact }] }] } };
    parts.testimonies = { value: { deductions: [], testimonies: [{
        id: 'hearing-1', npc, scene: heard.id, title: 'What was seen', pattern: 'lie', rewards: [],
        statements: ['Nobody was there.', 'I was asleep.', 'The door was shut.'].map((text, n) => ({ id: `statement-${n + 1}`, text, press: { gist: 'It is said again, and slower.' } })),
        contradictions: [{ statement: 'statement-1', evidence: { fact }, effects: [], next: 'solved', reveal: 'A long silence.', hints: ['Think back.', 'Somebody was there.', 'Show what you learned.'] }],
        routes: {
            skill: { text: 'Press the point until it gives', skills: ['persuade'], band: 'easy', risk: 'low', stakes: ['nerve'] },
            costly: { text: 'Let it go for tonight', says: 'Ask me another day.', effects: [{ type: 'meter.add', ...price }] },
        },
    }] } };
    return parts;
}

const HEART = { id: 'heart', name: 'Heart', icon: 'heart', role: 'closeness', scope: 'person' };
const TRUST = { id: 'trust', name: 'Trust', icon: 'shield', role: 'safety', scope: 'person' };

/** The ids of all meters that something in the build pays into. */
function paid(value) {
    if (!value || typeof value !== 'object') return [];
    return [...(value.type === 'meter.add' ? [value.meter] : []), ...Object.values(value).flatMap(paid)];
}

describe('The chapters laid out for writing by hand', () => {
    it('saves a version by itself before the chapters are cleared', async t => {
        const server = await startServer(t);
        const { build } = await begun(server, { kamige: { focus: 'romance' } });
        const path = `/builds/${build.id}`;
        const { build: laid } = await ok(server, 'POST', `${path}/frame`, { revision: build.revision });
        const stale = await call(server, 'POST', `${path}/frame`, { revision: build.revision, clear: true });
        assert.equal(stale.status, 409);
        const { build: locked } = await ok(server, 'PUT', path, { revision: laid.revision, parts: { endings: { locked: true } } });
        assert.ok((await call(server, 'POST', `${path}/frame`, { revision: locked.revision, clear: true })).status >= 400);
        assert.deepEqual((await ok(server, 'GET', `${path}/versions`)).versions, [], 'a refusal keeps no version');
        const { build: free } = await ok(server, 'PUT', path, { revision: locked.revision, parts: { endings: { locked: false } } });
        const { build: bare } = await ok(server, 'POST', `${path}/frame`, { revision: free.revision, clear: true });
        assert.deepEqual([bare.parts.scenes.value.scenes, bare.parts.routes.value.routes, bare.parts.endings.value], [[], [], []]);
        const [version] = (await ok(server, 'GET', `${path}/versions`)).versions;
        assert.equal(version.name, 'Before clearing the chapters');
        const { build: back } = await ok(server, 'POST', `${path}/versions/${version.n}/restore`, { revision: bare.revision });
        for (const part of ['scenes', 'routes', 'endings']) assert.deepEqual(back.parts[part].value, laid.parts[part].value);
    });

    for (const [name, from, kamige, price, meters] of [
        ['a mystery with bonds', 'twelve-for-supper', { focus: 'mystery', bonds: true }, npc => ({ meter: 'trust', npc, amount: -1 }), ['heart', 'trust']],
        ['a mystery without bonds, on the meter it starts with', 'twelve-for-supper', { focus: 'mystery', bonds: false }, () => ({ meter: 'dread', amount: 1 }), ['dread']],
        ['a mystery and romance', 'twelve-for-supper', { focus: 'both' }, npc => ({ meter: 'heart', npc, amount: -1 }), ['heart', 'trust']],
        ['a romance', 'kneading-you', { focus: 'romance' }, null, ['heart', 'trust']],
        ['a romance without Heart', 'kneading-you', { focus: 'romance', meters: [TRUST] }, null, ['trust']],
        ['a romance without Trust', 'kneading-you', { focus: 'romance', meters: [HEART] }, null, ['heart']],
        ['a romance on a meter of its own', 'kneading-you', { focus: 'romance', meters: [{ ...HEART, id: 'meter-1', name: 'Spark' }, TRUST] }, null, ['meter-1', 'trust']],
    ]) {
        it(`lays the answers out on the meters the build has: ${name}`, async t => {
            const server = await startServer(t);
            const { build, names } = await begun(server, { from, kamige });
            const laid = (await ok(server, 'POST', `/builds/${build.id}/frame`, { revision: build.revision })).build;
            const parts = filled(laid, names, price?.(names.people[0].id));
            assert.deepEqual([...new Set(paid(parts))].sort(), meters);
            await ok(server, 'PUT', `/builds/${build.id}`, { revision: laid.revision, parts });
            const played = await call(server, 'POST', '/drafts', { buildId: build.id });
            assert.equal(played.status, 201, JSON.stringify(played.data.errors ?? played.data).slice(0, 700));
        });
    }

    for (const length of ['short', 'epic']) {
        it(`follows a hearing through bonds off and on again, with new chapters each time: ${length}`, async t => {
            const server = await startServer(t);
            const { build, names } = await begun(server, { length, kamige: { focus: 'mystery', bonds: true } });
            const npc = names.people[0].id;
            let now = build;
            const save = async body => { now = (await ok(server, 'PUT', `/builds/${build.id}`, { revision: now.revision, ...body })).build; };
            const frame = async clear => { now = (await ok(server, 'POST', `/builds/${build.id}/frame`, { revision: now.revision, ...(clear ? { clear } : {}) })).build; };
            const turn = bonds => save({ brief: { ...now.brief, kamige: { ...now.brief.kamige, bonds } } });
            const play = () => call(server, 'POST', '/drafts', { buildId: build.id });
            const plays = async when => {
                const played = await play();
                assert.equal(played.status, 201, `${when}: ${JSON.stringify(played.data).slice(0, 700)}`);
            };
            const refused = async (part, words) => {
                const { status, data } = await play();
                assert.equal(status, 409);
                assert.equal(data.problems.length, 1, JSON.stringify(data.problems).slice(0, 700));
                assert.equal(data.problems[0].part, part);
                assert.match(data.problems[0].text, words);
                assert.equal(data.message, data.problems[0].text);
            };
            const price = () => now.parts.testimonies.value.testimonies[0].routes.costly.effects;
            // New chapters, with the hearing that was written before.
            const again = async () => {
                await frame(true);
                await frame(false);
                const parts = filled(now, names, {});
                delete parts.testimonies;
                await save({ parts });
            };

            await frame(false);
            await save({ parts: filled(now, names, { meter: 'trust', npc, amount: -1 }) });
            await plays('as it was laid out');

            await turn(false);
            await refused('brief', /^Bonds are off, but the chapters still hold routes/);
            assert.deepEqual(price(), [{ type: 'meter.add', meter: 'dread', amount: 1 }]);
            await again();
            await plays('laid out again without bonds');

            await turn(true);
            await refused('scenes', /^The chapters were laid out without bonds/);
            await again();
            assert.deepEqual(price(), [{ type: 'meter.add', meter: 'trust', npc, amount: -1 }]);
            await plays('laid out again with bonds');
        });
    }

    it('keeps the answers in step when a meter comes, goes or changes', async t => {
        const server = await startServer(t);
        const { build, names } = await begun(server);
        let now = (await ok(server, 'POST', `/builds/${build.id}/frame`, { revision: build.revision })).build;
        now = (await ok(server, 'PUT', `/builds/${build.id}`, { revision: now.revision, parts: filled(now, names) })).build;
        const change = async meters => {
            now = (await ok(server, 'PUT', `/builds/${build.id}`, { revision: now.revision, brief: { ...now.brief, kamige: { ...now.brief.kamige, meters } } })).build;
            return [...new Set(paid(now.parts))].sort();
        };
        const plays = async when => {
            const played = await call(server, 'POST', '/drafts', { buildId: build.id });
            assert.equal(played.status, 201, `${when}: ${JSON.stringify(played.data.errors ?? played.data).slice(0, 700)}`);
        };
        const labels = () => now.parts.scenes.value.scenes.flatMap(scene => scene.decisions.flatMap(decision => decision.options.map(option => option.label)));
        const before = labels();

        assert.deepEqual(await change([TRUST]), ['trust']);
        await plays('Heart removed');
        assert.deepEqual(await change([{ ...HEART, id: 'meter-1', name: 'Spark' }, TRUST]), ['meter-1', 'trust']);
        await plays('another meter for closeness');
        assert.deepEqual(await change([{ ...HEART, id: 'meter-1', name: 'Ember' }, TRUST]), ['meter-1', 'trust']);
        await plays('a new name');
        assert.deepEqual(labels(), before, 'the words stay');

        assert.deepEqual(await change([{ id: 'meter-2', name: 'Rumour', icon: 'eye' }]), [], 'no point is left on a meter that is gone');
        const { scenes, flags } = now.parts.scenes.value;
        const { lock, routes } = now.parts.routes.value;
        assert.deepEqual([lock.mode, lock.ask.options.map(option => option.route)], ['chosen', routes.map(route => route.id)]);
        assert.ok(lock.ask.options.every(option => option.label), 'the written answers are kept');
        scenes[0].decisions[0].options[0].effects.push({ type: 'meter.add', meter: 'meter-2', amount: 1 });
        now = (await ok(server, 'PUT', `/builds/${build.id}`, { revision: now.revision, parts: { scenes: { value: { scenes, flags } } } })).build;
        await plays('no meter that follows people');

        assert.deepEqual(await change([HEART, TRUST]), ['heart', 'trust']);
        assert.deepEqual([now.parts.routes.value.lock.mode, now.parts.routes.value.lock.ask], ['earned', undefined]);
        await plays('the two are back');
        assert.deepEqual(labels(), before, 'the words are still there');
    });

    it('names the meter that is missing, and leads to where it is used', async t => {
        const server = await startServer(t);
        const { build, names } = await begun(server);
        const laid = (await ok(server, 'POST', `/builds/${build.id}/frame`, { revision: build.revision })).build;
        const parts = filled(laid, names);
        const { scenes } = parts.scenes.value;
        const asked = scenes.find(scene => scene.decisions.length);
        asked.decisions[0].options[0].effects = [{ type: 'meter.add', meter: 'gossip', amount: 1 }];
        await ok(server, 'PUT', `/builds/${build.id}`, { revision: laid.revision, parts });
        const { data } = await call(server, 'POST', '/drafts', { buildId: build.id });
        const problem = data.problems.find(({ text }) => text.includes('gossip'));
        assert.equal(problem?.part, 'scenes', JSON.stringify(data.problems));
        assert.doesNotMatch(data.message, /two to four different answers/);
    });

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
