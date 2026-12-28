import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { authoredKamige, checkKamige, kamigeSkeleton } from '../src/boxes-and-kitties/worldgen/kamige.js';
import { authoredWorld } from '../src/boxes-and-kitties/worldgen/authored.js';

const INPUT = {
    genreId: 'cosy-mystery',
    premise: { setting: 'A small harbour town.', playerRole: 'The new shopkeeper.', objective: 'Keep the shop.', threat: 'The lease.' },
    title: 'The Test Shop',
    pitch: 'A shop to keep.',
    seed: 'kamige-checks',
    intensity: 'mild',
};
const BASE = authoredKamige(INPUT, {}, null, { lengthId: 'short' });

/** A stock story with this many people to follow, free to be changed. */
function story(lengthId = 'short', followed = 2) {
    const world = structuredClone(BASE.world);
    const { sealed } = world;
    const people = sealed.cast.slice(0, followed).map(({ id, name }) => ({ id, name }));
    const { endings, ...kamige } = kamigeSkeleton({ lengthId, people, places: sealed.locations.map(place => place.id) });
    Object.assign(sealed.kamige, kamige);
    sealed.endings = endings;
    return world;
}

const scenesOf = sealed => sealed.kamige.chart.scenes;
const optionsOf = scene => scene.decisions.flatMap(decision => decision.options);
const firstStory = sealed => scenesOf(sealed).find(scene => scene.kind === 'story' && scene.decisions.length);
const contradiction = scene => ({ all: scene.decisions[0].options.slice(0, 2).map(option => ({ chose: `${scene.decisions[0].id}:${option.id}` })) });

const ownRoute = sealed => sealed.kamige.routes.routes.find(route => route.npc === 'solo');
const ledRoutes = sealed => sealed.kamige.routes.routes.filter(route => route.npc !== 'solo');
const endingsOf = (sealed, route) => sealed.endings.filter(ending => JSON.stringify(ending.when).includes(`{"route":"${route.id}"}`));

function errorsAfter(edit, lengthId, followed) {
    const world = story(lengthId, followed);
    edit(world.sealed);
    const verdict = checkKamige(world, { lengthId: lengthId ?? 'short' });
    assert.equal(verdict.ok, verdict.errors.length === 0);
    return verdict.errors;
}

function refuses(edit, pattern, lengthId, followed) {
    const errors = errorsAfter(edit, lengthId, followed);
    assert.ok(errors.some(error => pattern.test(error)), `${pattern} not in ${JSON.stringify(errors)}`);
}

/** Gives the first story scene a hearing and a question, with the evidence for both in its needed line. */
function argued(sealed) {
    const scene = firstStory(sealed);
    const [npc] = scene.present;
    sealed.facts.push({ id: 'left-hand', text: 'The place is laid for a left hand.' }, { id: 'held-hand', text: 'She held a hand.' });
    scene.required = ['needed-line'];
    sealed.kamige.talks ??= {};
    sealed.kamige.talks[scene.id] = [{
        id: 'needed-line', npc, kind: 'ask', label: 'Ask about the table', gist: 'They show you the table.', effects: [
            { type: 'fact.reveal', id: 'left-hand' },
            { type: 'item.add', item: { key: 'van-slip', name: 'Van slip', tags: ['key'], kind: 'key' } },
        ],
    }];
    scene.testimony = 'the-table';
    scene.deduction = 'who-sat';
    const hearing = {
        id: 'the-table', npc, title: 'Hear about the table', act: scene.act, scene: scene.id, pattern: 'slip',
        statements: [
            { id: 's1', text: 'I lay the table every year.', press: { gist: 'They look at the table.' } },
            { id: 's2', text: 'Every place is the same.', press: { gist: 'They look away.' } },
            { id: 's3', text: 'I was asleep by nine.', press: { gist: 'They say it twice.' } },
        ],
        contradictions: [
            { statement: 's2', evidence: { fact: 'left-hand' }, effects: [], reveal: 'One is not.', next: 's3', hints: ['Watch the table.', 'One place is not like the others.'] },
            { statement: 's3', evidence: { item: 'van-slip' }, effects: [], reveal: 'Somebody signed for a van.', next: 'solved', hints: ['Mind the hour.', 'Paper remembers.'] },
        ],
        rewards: [{ type: 'fact.reveal', id: 'held-hand' }],
        routes: {
            skill: { text: 'Press them hard about the places', skill: 'persuade', band: 'easy', risk: 'low', stakes: ['nerve'] },
            costly: { text: 'Tell them what it cost you to come', effects: [{ type: 'meter.add', meter: sealed.kamige.meters[0].id, npc, amount: -1 }] },
        },
    };
    const question = {
        id: 'who-sat', scene: scene.id, question: 'Who sat at the odd place?', answer: { npc }, effects: [], reveal: 'They did.', missed: 'You cannot say.',
        hints: ['Think of the hand.', 'Think of who is here.'],
    };
    sealed.kamige.testimonies = [hearing];
    sealed.kamige.deductions = [question];
    return { scene, hearing, question };
}

/** Moves that hearing into the finale of a route, where losing it ends the story. */
function lastHearing(sealed) {
    const parts = argued(sealed);
    const finale = scenesOf(sealed).find(scene => scene.kind === 'finale' && scene.route === ownRoute(sealed).id);
    delete parts.scene.testimony;
    finale.testimony = parts.hearing.id;
    finale.present = [parts.hearing.npc];
    Object.assign(parts.hearing, { act: 3, scene: finale.id, decisive: true });
    return { ...parts, finale };
}

describe('Kamige checks', () => {
    it('fills a story left empty with stock pieces that pass at every length', () => {
        for (const lengthId of ['short', 'standard', 'long', 'epic']) {
            const built = authoredKamige(INPUT, {}, null, { lengthId });
            assert.deepEqual(built.errors, [], lengthId);
            for (const route of Object.values(built.routes)) assert.equal(route.opensIn, 1);
        }
        assert.deepEqual(errorsAfter(() => {}), [], 'the chart the refusals below start from');
    });

    it('refuses four routes in a short story and passes the same chart with two', () => {
        const four = errorsAfter(() => {}, 'short', 4);
        assert.ok(four.some(error => /^route\..+:comfort-before-lock:scenes$/.test(error)), String(four));
        assert.ok(four.some(error => /^route\..+:comfort-before-lock:points$/.test(error)), String(four));
        assert.deepEqual(errorsAfter(() => {}, 'short', 2), []);
    });

    it('refuses a chart with too little to gain between the lock and the finale', () => {
        refuses(sealed => {
            for (const scene of scenesOf(sealed).filter(entry => entry.act === 3)) {
                for (const option of optionsOf(scene)) option.effects = option.effects.filter(effect => effect.type !== 'meter.add');
            }
        }, /^route\..+:comfort-before-finale:(scenes|points)$/);
    });

    it('refuses a line for someone who starts too hostile to talk', () => {
        let speaker;
        const errors = errorsAfter(sealed => {
            const scene = firstStory(sealed);
            speaker = scene.present[0];
            sealed.kamige.talks[scene.id] = [{ id: 'never-heard', npc: speaker, kind: 'ask', label: 'Ask about the shop', gist: 'They would tell you.' }];
            sealed.cast.find(person => person.id === speaker).disposition = 'hostile';
        });
        assert.ok(errors.some(error => error.endsWith(`line.never-heard:speaker-will-not-talk:${speaker}`)), String(errors));
    });

    it('refuses a last stage that can be reached before the story is half told', () => {
        refuses(sealed => {
            const [npc] = sealed.kamige.bonded;
            const role = name => sealed.kamige.meters.find(meter => meter.role === name).id;
            scenesOf(sealed).filter(scene => scene.route === 'common').slice(0, 7).forEach((scene, index) => {
                scene.decisions = [{ id: `${scene.id}-rush`, prompt: 'How close do you stand?', options: [
                    { id: 'close', label: 'As close as you can', effects: [
                        { type: 'meter.add', meter: role('closeness'), npc, amount: 2 - index % 2 },
                        { type: 'meter.add', meter: role('safety'), npc, amount: 1 + index % 2 },
                    ] },
                    { id: 'apart', label: 'On the far side of the room', effects: [] },
                ] }];
            });
        }, /^bonded\..+:top-stage-too-early$/, 'standard');
    });

    it('refuses scenes, lines and answers nobody can reach', () => {
        refuses(sealed => {
            const [first, second] = scenesOf(sealed);
            second.when = contradiction(first);
        }, /^scene\..+:unreachable$/);
        refuses(sealed => {
            const scene = firstStory(sealed);
            sealed.kamige.talks[scene.id] = [...sealed.kamige.talks[scene.id] ?? [], { id: 'never-said', npc: scene.present[0], kind: 'ask', label: 'Ask about nothing', gist: 'Nothing.', when: contradiction(scene) }];
        }, /^scene\..+:line\.never-said:unreachable$/);
        refuses(sealed => {
            const [first, second] = scenesOf(sealed).filter(scene => scene.decisions.length);
            second.decisions[0].options[0].when = contradiction(first);
        }, /^scene\..+:decision\..+:unreachable$/);
    });

    it('counts for the comfort rule only the scenes a path really plays', () => {
        // Seven scenes to gain in, and one answer skips a story scene among them.
        const skip = sealed => {
            const [first, , third] = scenesOf(sealed);
            third.when = { chose: `${first.decisions[0].id}:${first.decisions[0].options[0].id}` };
            return third;
        };
        refuses(skip, /^route\..+:comfort-before-lock:points$/);
        // A scene that stands in for it on the other answers makes up for it, and counts once.
        const standIn = sealed => {
            const skipped = skip(sealed);
            const other = structuredClone(skipped);
            Object.assign(other, { id: `${skipped.id}-other`, when: { not: skipped.when } });
            for (const decision of other.decisions) decision.id += '-other';
            scenesOf(sealed).splice(3, 0, other);
            return other;
        };
        assert.deepEqual(errorsAfter(standIn), []);
        refuses(sealed => { for (const option of optionsOf(standIn(sealed))) option.effects = []; }, /^route\..+:comfort-before-lock:points$/);
        // An answer that is not on offer on this path is no gain either.
        refuses(sealed => {
            const [first, second] = scenesOf(sealed);
            for (const option of optionsOf(second)) if (option.effects.length) option.when = { chose: `${first.decisions[0].id}:${first.decisions[0].options[0].id}` };
        }, /^route\..+:comfort-before-lock:points$/);
        // Nor is a scene skipped between the lock and the finale.
        refuses(sealed => {
            const [first] = scenesOf(sealed);
            for (const scene of scenesOf(sealed).filter(entry => entry.act === 3 && entry.kind === 'story')) scene.when = { chose: `${first.decisions[0].id}:${first.decisions[0].options[0].id}` };
        }, /^route\..+:comfort-before-finale:(scenes|points)$/);
    });

    it('refuses a chapter short of a scene and a finale with no ending', () => {
        // With room to spare, an answer may still skip a scene.
        assert.deepEqual(errorsAfter(sealed => {
            const own = scenesOf(sealed).filter(scene => scene.route === ownRoute(sealed).id);
            own[1].when = { chose: `${own[0].decisions[0].id}:${own[0].decisions[0].options[0].id}` };
        }), []);
        // Moved, not removed: the points on offer stay the same, so only the count is wrong.
        const moveOn = sealed => { scenesOf(sealed).filter(scene => scene.act === 1).at(-1).act = 2; };
        refuses(moveOn, /^route\..+:chapter-1:too-few-scenes$/);
        refuses(moveOn, /^chapter\.2:too-many-scenes$/);
        refuses(sealed => {
            for (const ending of sealed.endings) ending.when = { all: [...ending.when.all ?? [ending.when], { chose: `${scenesOf(sealed)[0].decisions[0].id}:${scenesOf(sealed)[0].decisions[0].options[0].id}` }] };
        }, /^scene\..+:no-ending$/);
    });

    it('refuses a route without both kinds of ending, or with one that asks too much', () => {
        const good = ending => ['triumph', 'victory'].includes(ending.class);
        refuses(sealed => { for (const ending of sealed.endings.filter(good)) ending.class = 'pyrrhic'; }, /^route\..+:no-good-ending$/);
        refuses(sealed => { for (const ending of sealed.endings) ending.class = 'victory'; }, /^route\..+:only-good-endings$/);
        refuses(sealed => {
            const ending = sealed.endings.find(entry => good(entry) && JSON.stringify(entry.when).includes('"stage":true'));
            ending.when = JSON.parse(JSON.stringify(ending.when).replace(/"value":"[a-z]+"/, '"value":"devoted"'));
        }, /^ending\..+:stage-too-high:devoted$/);
    });

    it('refuses effects outside the closed list or over the points a scene may offer', () => {
        const [npc] = story().sealed.kamige.bonded;
        const add = (...effects) => sealed => { optionsOf(firstStory(sealed))[0].effects = effects; };
        const move = (role, amount) => ({ type: 'meter.add', npc, amount, meter: story().sealed.kamige.meters.find(meter => meter.role === role).id });
        refuses(add({ type: 'health.add', amount: 5 }), /^scene\..+effect:health\.add$/);
        refuses(add(move('closeness', 3)), /^scene\./);
        refuses(add(move('closeness', 2), move('safety', 2)), /^scene\..+:points:/);
    });

    it('refuses a meter nothing moves and a condition on a meter that does not exist', () => {
        refuses(sealed => { sealed.kamige.meters.push({ id: 'gossip', name: 'Gossip', icon: 'eye' }); }, /^meter\.gossip:never-moves$/);
        refuses(sealed => {
            const ending = sealed.endings.at(-1);
            ending.when = { all: [ending.when, { meter: 'moonlight', op: '>=', value: 1 }] };
        }, /^ending\..+:meter-unknown:moonlight$/);
    });

    it('refuses a story without one route of the player\'s own that is always open', () => {
        const dropOwn = sealed => {
            const own = ownRoute(sealed);
            sealed.endings = sealed.endings.filter(ending => !endingsOf(sealed, own).includes(ending));
            sealed.kamige.chart.scenes = scenesOf(sealed).filter(scene => scene.route !== own.id);
            sealed.kamige.routes.routes = ledRoutes(sealed);
        };
        assert.deepEqual(errorsAfter(dropOwn), ['routes:solo']);
        refuses(sealed => { sealed.kamige.routes.routes.push({ ...ownRoute(sealed), id: 'second-own' }); }, /^routes:solo$/);
        assert.deepEqual(errorsAfter(sealed => { ownRoute(sealed).opensAfter = { routes: [ledRoutes(sealed)[0].id] }; }), ['route.own-way:solo-not-always-open']);
        assert.deepEqual(errorsAfter(sealed => {
            const [first] = scenesOf(sealed);
            ownRoute(sealed).when = { chose: `${first.decisions[0].id}:nobody` };
        }), ['route.own-way:solo-not-always-open']);
    });

    it('refuses an ending that does not belong to exactly one route, and reads the conditions of every ending', () => {
        const extra = when => sealed => { sealed.endings.push({ id: 'stray', class: 'victory', priority: 1, title: 'A Stray', when: when(sealed), epilogueFacts: ['It ends.'] }); };
        const moon = { meter: 'moonlight', op: '>=', value: 1 };
        const cases = {
            'no conditions': () => undefined,
            'no route': () => moon,
            'a route one level too deep': sealed => ({ all: [{ all: [{ route: ownRoute(sealed).id }, moon] }] }),
            'a route that need not hold': sealed => ({ any: [{ route: ownRoute(sealed).id }, moon] }),
            'a route it must not be': sealed => ({ not: { route: ownRoute(sealed).id } }),
            'two routes': sealed => ({ all: ledRoutes(sealed).map(route => ({ route: route.id })) }),
        };
        for (const [name, when] of Object.entries(cases)) {
            const errors = errorsAfter(extra(when));
            assert.ok(errors.includes('ending.stray:not-one-route'), `${name}: ${errors}`);
            assert.equal(errors.includes('ending.stray:meter-unknown:moonlight'), JSON.stringify(when(story().sealed) ?? '').includes('moonlight'), name);
        }
        const beside = part => extra(sealed => ({ all: [{ route: ownRoute(sealed).id }, part] }));
        for (const [part, error] of [
            [{ flag: 'never-declared' }, 'flag-unknown:never-declared'],
            [{ carried: 'no-such-fact' }, 'fact-unknown:no-such-fact'],
            [{ seen: { route: 'no-such-route' } }, 'seen-unknown:no-such-route'],
            [{ seen: { ending: 'no-such-ending' } }, 'seen-unknown:no-such-ending'],
            // The game would read the first and drop the second, so asking two things at once is refused.
            [{ telling: true, op: '>=', value: 1, flag: 'never-declared' }, 'condition'],
        ]) assert.ok(errorsAfter(beside(part)).includes(`ending.stray:${error}`), error);
        // A stage hidden deeper still counts against the highest a good ending may ask.
        refuses(sealed => {
            const [route] = ledRoutes(sealed);
            endingsOf(sealed, route)[0].when = { all: [{ route: route.id }, { all: [{ stage: true, npc: route.npc, op: '>=', value: 'devoted' }] }] };
        }, /:stage-too-high:devoted$/);
    });

    it('refuses a later telling with no ending, whichever routes were finished before it', () => {
        const seen = route => ({ seen: { route: route.id } });
        const ownEndings = build => sealed => {
            const own = ownRoute(sealed);
            const [good, other] = endingsOf(sealed, own);
            const [a, b] = ledRoutes(sealed);
            const parts = build(seen(a), seen(b));
            good.when = { all: [{ route: own.id }, good.when.all[1], parts] };
            other.when = { all: [{ route: own.id }, parts] };
        };
        // Fine with nothing seen and with everything seen; only a player who finished just the first is stranded.
        refuses(ownEndings((a, b) => ({ any: [{ not: a }, b] })), /^scene\..+:no-ending$/);
        refuses(ownEndings((a, b) => ({ any: [{ not: b }, a] })), /^scene\..+:no-ending$/);
        // One ending for each route still unfinished: nothing is left once both are.
        refuses(ownEndings((a, b) => ({ any: [{ not: a }, { not: b }] })), /^scene\..+:no-ending$/);
        assert.deepEqual(errorsAfter(ownEndings((a, b) => ({ any: [{ not: a }, a, b] }))), [], 'an ending for every history passes');
    });

    it('refuses a telling with no ending after a game that broke off early', () => {
        refuses(sealed => {
            const [route] = ledRoutes(sealed);
            const own = ownRoute(sealed);
            const fact = 'what-was-said';
            sealed.facts.push({ id: fact, text: 'What was said that night.' });
            // Learned only on this route: whoever finishes it has seen it, whoever breaks off knows the fact alone.
            const scene = scenesOf(sealed).find(entry => entry.route === route.id && entry.decisions.length);
            for (const option of optionsOf(scene)) option.effects.push({ type: 'fact.reveal', id: fact });
            for (const ending of endingsOf(sealed, own)) ending.when = { all: [...ending.when.all ?? [ending.when], { any: [{ not: { carried: fact } }, { seen: { route: route.id } }] }] };
        }, /^scene\..+:no-ending$/);
    });

    it('refuses parts that should be lists and are not, and a dice check the game cannot roll', () => {
        const effect = { type: 'meter.add', meter: 'heart', npc: story().sealed.kamige.bonded[0], amount: 1 };
        const line = extra => sealed => {
            const scene = firstStory(sealed);
            sealed.kamige.talks[scene.id] = [{ id: 'a-line', npc: scene.present[0], kind: 'ask', label: 'Ask about it', gist: 'An answer.', ...extra }];
        };
        refuses(sealed => { optionsOf(firstStory(sealed))[0].effects = effect; }, /^scene\..+:decision\..+:effects-not-a-list$/);
        refuses(line({ effects: effect }), /^scene\..+:line\.a-line:effects-not-a-list$/);
        refuses(sealed => { firstStory(sealed).required = 'a-line'; }, /^scene\..+:required-not-a-list$/);
        refuses(sealed => { sealed.kamige.talks[firstStory(sealed).id] = { id: 'a-line' }; }, /^scene\..+:lines-not-a-list$/);
        refuses(sealed => { optionsOf(firstStory(sealed))[0].effects = [null]; }, /^scene\..+:effect:undefined$/);
        const check = { skills: ['notice'], band: 'easy', risk: 'low' };
        assert.deepEqual(errorsAfter(line({ check })), []);
        for (const [wrong, error] of [
            [{ ...check, skills: [] }, 'check-skills'], [{ ...check, skills: ['juggling'] }, 'check-skills'], [{ ...check, skills: 'notice' }, 'check-skills'],
            [{ ...check, band: 'tricky' }, 'check-band'], [{ ...check, risk: 'safe' }, 'check-risk'], ['notice', 'check-skills'], [null, 'check-band'],
        ]) refuses(line({ check: wrong }), new RegExp(`^scene\\..+:line\\.a-line:${error}$`));
    });

    it('refuses a chart that asks for more replays than can be checked', () => {
        refuses(sealed => {
            const own = ownRoute(sealed);
            endingsOf(sealed, own)[1].when = { all: [{ route: own.id }, { telling: true, op: '<=', value: 100000 }] };
        }, /^chart:too-many-replays$/);
    });

    it('lets many lines remember earlier tellings, and still refuses one nobody can ever hear', () => {
        const recall = (...whens) => sealed => {
            const scene = firstStory(sealed);
            sealed.kamige.talks[scene.id] = whens.flat().map((when, index) => ({ id: `recall-${index}`, npc: scene.present[0], kind: 'banter', label: 'Remember it', gist: 'You remember.', when }));
        };
        const every = story('epic', 5).sealed.endings.map(ending => ({ seen: { ending: ending.id } }));
        assert.equal(every.length, 12);
        assert.deepEqual(errorsAfter(recall(every, { telling: true, op: '==', value: 3 }), 'epic', 5), []);
        const [a, b] = ledRoutes(story().sealed).map(route => ({ seen: { route: route.id } }));
        assert.deepEqual(errorsAfter(recall({ all: [a, { not: b }] }, { all: [a, b] })), []);
        assert.deepEqual(errorsAfter(recall({ all: [a, { not: a }] })), [`scene.${firstStory(story().sealed).id}:line.recall-0:unreachable`]);
        refuses(sealed => {
            sealed.facts.push({ id: 'never-told', text: 'Nobody ever says this.' });
            recall({ carried: 'never-told' })(sealed);
        }, /:line\.recall-0:unreachable$/);
        // A remembering line that moves the story still counts: heard only after one route, it hides the ending of the player's own.
        refuses(sealed => {
            const own = ownRoute(sealed);
            sealed.facts.push({ id: 'the-truth', text: 'The truth.' });
            recall(a)(sealed);
            sealed.kamige.talks[firstStory(sealed).id][0].effects = [{ type: 'fact.reveal', id: 'the-truth' }];
            for (const ending of endingsOf(sealed, own)) ending.when = { all: [...ending.when.all ?? [ending.when], { not: { fact: 'the-truth' } }] };
        }, /^scene\..+:no-ending$/);
    });

    it('follows a game broken off halfway through a scene', () => {
        // Two needed lines in one scene: whoever finishes it knows both facts, whoever stops between them knows one.
        const halfway = held => sealed => {
            const scene = firstStory(sealed);
            const line = fact => ({ id: `tell-${fact}`, npc: scene.present[0], kind: 'ask', label: `Ask about the ${fact}`, gist: 'They tell you.', effects: [{ type: 'fact.reveal', id: fact }] });
            for (const fact of ['key', 'door']) sealed.facts.push({ id: fact, text: `The ${fact}.` });
            sealed.kamige.talks[scene.id] = [...sealed.kamige.talks[scene.id] ?? [], line('key'), line('door')];
            scene.required = [...scene.required ?? [], 'tell-key', 'tell-door'];
            for (const ending of endingsOf(sealed, ownRoute(sealed))) ending.when = { all: [...ending.when.all ?? [ending.when], held] };
        };
        refuses(halfway({ any: [{ not: { carried: 'key' } }, { carried: 'door' }] }), /^scene\..+:no-ending$/);
        // The other way round is safe: nobody can know the second fact without the first.
        assert.deepEqual(errorsAfter(halfway({ any: [{ not: { carried: 'door' } }, { carried: 'key' }] })), []);
    });

    it('lets a line remember some routes and miss another, but only as games can really leave them', () => {
        const { sealed: plain } = story();
        const [a, b] = ledRoutes(plain).map(route => ({ seen: { route: route.id } }));
        const own = { seen: { route: ownRoute(plain).id } };
        const remember = when => sealed => {
            const scene = firstStory(sealed);
            sealed.kamige.talks[scene.id] = [...sealed.kamige.talks[scene.id] ?? [], { id: 'recall-mix', npc: scene.present[0], kind: 'banter', label: 'Remember it', gist: 'You remember.', when }];
        };
        for (const when of [
            { all: [a, b, { not: own }] },
            { all: [own, { not: a }, { not: b }] },
            { all: [a, { not: b }, { telling: true, op: '==', value: 2 }] },
        ]) assert.deepEqual(errorsAfter(remember(when)), [], JSON.stringify(when));
        const [ending] = endingsOf(plain, ledRoutes(plain)[0]);
        // An ending always finishes its route, and two routes take two games.
        refuses(remember({ all: [{ seen: { ending: ending.id } }, { not: a }] }), /line\.recall-mix:unreachable$/);
        refuses(remember({ all: [a, b, { telling: true, op: '==', value: 2 }] }), /line\.recall-mix:unreachable$/);
    });

    it('refuses a line id used in two scenes', () => {
        refuses(sealed => {
            const [first, second] = scenesOf(sealed).filter(scene => scene.present.length);
            const line = npc => ({ id: 'same-words', npc, kind: 'ask', label: 'Ask the same thing', gist: 'The same answer.' });
            sealed.kamige.talks[first.id] = [...sealed.kamige.talks[first.id] ?? [], line(first.present[0])];
            sealed.kamige.talks[second.id] = [...sealed.kamige.talks[second.id] ?? [], line(second.present[0])];
        }, /^scene\..+:line-repeated:same-words$/);
    });

    it('refuses a route lock nobody was warned about and a route that waits for one that does not exist', () => {
        refuses(sealed => { for (const scene of scenesOf(sealed)) delete scene.announces; }, /:lock-not-announced$/);
        refuses(sealed => { sealed.kamige.routes.routes[0].opensAfter = { routes: ['nobody'] }; }, /^route\./);
        refuses(sealed => { for (const route of sealed.kamige.routes.routes) route.when = { flag: 'never-set' }; }, /never-set|never-opens|none-in-first-telling/);
    });

    it('refuses a route title that is empty or too long for the page', () => {
        for (const title of ['', 'x'.repeat(61)]) {
            refuses(sealed => { sealed.kamige.routes.routes[0].title = title; }, /^route\..+:title$/);
        }
    });

    it('refuses a route lock whose question does not say what it decides', () => {
        const lockOf = sealed => scenesOf(sealed).find(scene => scene.id === sealed.kamige.routes.lock.scene);
        const chosen = edit => sealed => {
            const { lock, routes } = sealed.kamige.routes;
            const options = routes.map(route => ({ route: route.id, label: `Spend the evening on ${route.id}` }));
            Object.assign(lock, { mode: 'chosen', ask: { prompt: 'Where to? This choice decides whose story you follow.', options } });
            delete lock.stage;
            edit(lock, sealed);
        };
        assert.deepEqual(errorsAfter(chosen(() => {})), []);
        refuses(sealed => { lockOf(sealed).decisions[0].prompt = 'Who do you ask?'; }, /:lock-says-nothing$/);
        refuses(sealed => { sealed.kamige.routes.lock.ask = {}; }, /:lock-asks-twice$/);
        refuses(chosen(lock => { lock.ask.prompt = 'Where do you go tonight?'; }), /:lock-says-nothing$/);
        refuses(chosen(lock => { lock.ask.options.pop(); }), /:lock-options$/);
        refuses(chosen(lock => { lock.ask.options[0].label = 'Go'; }), /:lock-label$/);
        refuses(chosen((lock, sealed) => { lockOf(sealed).decisions[0].id = 'route'; }), /:decision-id-taken$/);
        refuses(chosen((lock, sealed) => { const [route] = ledRoutes(sealed); route.when = { stage: true, npc: route.npc, op: '>=', value: 'noticed' }; }), /:lock-asks-a-word$/);
    });

    it('takes a heart event only where it can open, and never for less than the hour it stands in for', () => {
        const hearted = edit => sealed => {
            const [npc] = sealed.kamige.bonded;
            const gains = (effects, amount) => effects.some(effect => effect.npc === npc && (amount ?? effect.amount) > 0);
            const hours = scenesOf(sealed).filter(scene => scene.kind === 'free-time' && scene.present.includes(npc))
                .flatMap(optionsOf).filter(option => gains(option.effects ?? []));
            for (const option of hours) option.npc = npc;
            const { id: meter } = sealed.kamige.meters.find(entry => entry.role === 'closeness');
            const event = (id, atStage) => ({ id, atStage, title: 'A small thing', goal: 'They show you a small thing.', effects: [{ type: 'meter.add', npc, meter, amount: 2 }] });
            const events = [event('first-thing', 'familiar'), event('second-thing', 'friendly')];
            sealed.kamige.people[npc] = { ...sealed.kamige.people[npc], events };
            edit(events, sealed, npc);
        };
        assert.deepEqual(errorsAfter(hearted(() => {})), []);
        refuses(hearted(events => { events[0].effects[0].amount = 3; }), /:event\.first-thing:points:/);
        refuses(hearted(events => { events[0].effects[0].npc = 'somebody-else'; }), /:event\.first-thing:effects$/);
        refuses(hearted(events => { events[1].atStage = 'familiar'; }), /:event\.second-thing:stage$/);
        refuses(hearted(events => { events[1].id = 'first-thing'; }), /first-thing:repeated$/);
        refuses(hearted(events => { events[0].title = ''; }), /:event\.first-thing:title$/);
        refuses(hearted((events, sealed) => { for (const option of scenesOf(sealed).flatMap(optionsOf)) delete option.npc; }), /:events-never-open$/);
        refuses(hearted((events, sealed, npc) => { optionsOf(firstStory(sealed))[0].npc = npc; }), /:person$/);
    });

    it('refuses counts, lengths, people and tags out of range', () => {
        const cases = [
            sealed => { firstStory(sealed).title = 'A'.repeat(61); },
            sealed => { firstStory(sealed).present = sealed.cast.slice(0, 4).map(person => person.id); },
            sealed => { firstStory(sealed).present = ['nobody']; },
            sealed => { firstStory(sealed).place = 'nowhere'; },
            sealed => { firstStory(sealed).decisions[0].options.length = 1; },
            sealed => { optionsOf(firstStory(sealed))[0].label = 'Too short'; },
            sealed => { firstStory(sealed).required = ['no-such-line']; },
        ];
        for (const edit of cases) refuses(edit, /^scene\.[^:]+:/);
        const [npc] = story().sealed.kamige.bonded;
        refuses(sealed => { sealed.kamige.people = { [npc]: { likes: ['punctual'], dislikes: [] } }; }, /^people\..+:tag-unknown:punctual$/);
        refuses(sealed => { sealed.kamige.people = { [npc]: { likes: ['honest'], dislikes: ['honest'] } }; }, /^people\..+:tag-both:honest$/);
    });

    it('refuses an answer nobody can have found by then', () => {
        const ask = named => sealed => {
            const { scene, question } = argued(sealed);
            const { scenes } = sealed.kamige.chart;
            const met = scenes.slice(0, scenes.indexOf(scene) + 1).flatMap(entry => entry.present);
            const stranger = sealed.cast.find(person => !met.includes(person.id));
            question.answer = { npc: stranger.id };
            if (named) sealed.facts.find(fact => fact.id === 'left-hand').text = `The place is laid for ${stranger.name}.`;
        };
        refuses(ask(false), /deduction\.who-sat:evidence-unreachable/);
        assert.deepEqual(errorsAfter(ask(true)), []);
    });

    it('refuses a costly way that a player might not be able to pay', () => {
        for (const effect of [{ type: 'resolve', value: -1 }, { type: 'supplies', value: -1 }, { type: 'doom', value: 1 }]) {
            refuses(sealed => { argued(sealed).hearing.routes.costly.effects = [effect]; }, new RegExp(`costly-way:cost-not-always-payable:${effect.type}`));
        }
    });

    it('still asks a campaign for every written part', () => {
        const campaign = authoredWorld(INPUT, {});
        assert.equal(campaign.ok, false);
        assert.equal(campaign.world, null);
    });

    it('passes a story with a hearing and a question, and one whose last hearing is final', () => {
        assert.deepEqual(errorsAfter(sealed => { argued(sealed); }), []);
        assert.deepEqual(errorsAfter(sealed => { lastHearing(sealed); }), []);
    });

    it('only counts a final hearing loss when the player can actually show the wrong evidence', () => {
        const last = keepSlip => sealed => {
            const { scene, hearing, finale } = lastHearing(sealed);
            sealed.kamige.lostHearing = 'answers';
            const first = hearing.contradictions[0];
            hearing.contradictions = hearing.statements.map(({ id }) => ({ ...first, statement: id, next: 'solved' }));
            const route = ownRoute(sealed);
            const [good, other] = endingsOf(sealed, route);
            good.when = { all: [{ route: route.id }, { scene: finale.id }] };
            other.when = { all: [{ route: route.id }, { not: { scene: finale.id } }] };
            if (!keepSlip) sealed.kamige.talks[scene.id][0].effects.pop();
        };
        assert.deepEqual(errorsAfter(last(true)), []);
        refuses(last(false), /ending\..+-other:unreachable/);
    });

    it('rejects a final hearing rule without an actual final hearing or supported value', () => {
        refuses(sealed => { sealed.kamige.lostHearing = 'answers'; }, /^lost-hearing:no-final-hearing$/);
        refuses(sealed => { sealed.kamige.lostHearing = null; }, /^lost-hearing:unknown$/);
    });

    it('refuses a hearing or a question whose evidence nobody can hold by then', () => {
        refuses(sealed => {
            const { scene } = argued(sealed);
            sealed.kamige.talks[scene.id][0].effects = [{ type: 'fact.reveal', id: 'left-hand' }];
            // The slip exists in the story, but only after the hearing.
            const later = scenesOf(sealed).find(entry => entry.act === 2 && entry.kind === 'story' && entry.decisions.length);
            later.decisions[0].options[0].effects.push({ type: 'item.add', item: { key: 'van-slip', name: 'Van slip', tags: ['key'], kind: 'key' } });
        }, /:testimony\.the-table:evidence-unreachable$/);
        refuses(sealed => {
            const { question } = argued(sealed);
            sealed.facts.push({ id: 'never-learned', text: 'Nobody ever says this.' });
            question.answer = { fact: 'never-learned' };
        }, /:deduction\.who-sat:evidence-unreachable$/);
        refuses(sealed => { argued(sealed).hearing.contradictions[0].evidence = { fact: 'no-such-fact' }; }, /:testimony\.the-table:contradiction\..*(fact|evidence)/);
    });

    it('refuses a hearing without its skill way or its costly way', () => {
        refuses(sealed => { delete argued(sealed).hearing.routes.skill; }, /:testimony\.the-table:no-skill-way$/);
        refuses(sealed => { delete argued(sealed).hearing.routes.costly; }, /:testimony\.the-table:no-costly-way$/);
        for (const says of ['', 'x'.repeat(281)]) refuses(sealed => { argued(sealed).hearing.routes.costly.says = says; }, /:testimony\.the-table:costly-way:says$/);
    });

    it('keeps a final hearing in a finale, and every hearing in a finale final', () => {
        refuses(sealed => { argued(sealed).hearing.decisive = true; }, /:testimony\.the-table:decisive-outside-finale$/);
        refuses(sealed => { delete lastHearing(sealed).hearing.decisive; }, /:testimony\.the-table:finale-not-decisive$/);
    });

    it('refuses speakers, statements, ids and endings that lead nowhere', () => {
        const cases = [
            [sealed => { argued(sealed).hearing.npc = 'nobody'; }, /:speaker-(absent|unknown)/],
            [sealed => { argued(sealed).hearing.statements.length = 2; }, /:statements$/],
            [sealed => { argued(sealed).scene.testimony = 'no-such-hearing'; }, /testimony-unknown/],
            [sealed => { argued(sealed).scene.deduction = 'no-such-question'; }, /deduction-unknown/],
            [sealed => { delete argued(sealed).scene.testimony; }, /the-table:needs-one-scene$/],
            [sealed => { argued(sealed); sealed.kamige.testimonies.push(structuredClone(sealed.kamige.testimonies[0])); }, /the-table:repeated$/],
            [sealed => { argued(sealed).hearing.contradictions[0].hints = []; }, /hints/],
            [sealed => { argued(sealed); sealed.endings[0].when = { all: [sealed.endings[0].when, { testimony: 'no-such-hearing', solved: true }] }; }, /no-such-hearing/],
        ];
        for (const [edit, pattern] of cases) refuses(edit, pattern);
    });

    it('refuses more hearings than the length allows and more than two questions in a chapter', () => {
        const again = (sealed, field, entries, times) => {
            const [first] = entries;
            const free = scenesOf(sealed).filter(scene => scene.act < 3 && scene.route === 'common' && !scene[field] && scene.present.includes(first.npc ?? first.answer.npc));
            for (const scene of free.slice(0, times)) {
                scene[field] = `${first.id}-${scene.id}`;
                entries.push({ ...structuredClone(first), id: scene[field], scene: scene.id, act: scene.act });
            }
            return entries.length;
        };
        refuses(sealed => {
            argued(sealed);
            assert.ok(again(sealed, 'testimony', sealed.kamige.testimonies, 1) > 1);
        }, /too-many-testimonies$/);
        refuses(sealed => {
            const { question } = argued(sealed);
            for (const scene of scenesOf(sealed).filter(entry => entry.act === 1 && !entry.deduction)) {
                scene.deduction = `${question.id}-${scene.id}`;
                sealed.kamige.deductions.push({ ...structuredClone(question), id: scene.deduction, scene: scene.id });
            }
        }, /too-many-deductions$/);
    });

    it('takes one proof as an item or a Journal note, and a line that waits for a failed question', () => {
        assert.deepEqual(errorsAfter(sealed => {
            const { scene, hearing, question } = argued(sealed);
            hearing.contradictions[0].evidence = { fact: 'left-hand', item: 'van-slip' };
            sealed.kamige.talks[scene.id].push({
                id: 'after-failing', npc: scene.present[0], kind: 'ask', label: 'Ask what you missed', gist: 'They will not say.', when: { deduction: question.id, solved: false },
            });
        }), []);
    });

    it('refuses a person joined with an item, and a first decision that stands behind another', () => {
        refuses(sealed => {
            const { question } = argued(sealed);
            question.answer = { ...question.answer, item: 'van-slip' };
        }, /evidence/);
        refuses(sealed => {
            const { scene } = argued(sealed);
            if (scene.decisions.length < 2) scene.decisions.push({ ...structuredClone(scene.decisions[0]), id: 'behind' });
            scene.decisions[1].first = true;
        }, /decision-first-order$/);
    });

    it('counts an approach somebody likes as a point, and knows only the listed ones', () => {
        const liked = (tags, likes = ['honest'], effects) => sealed => {
            const scene = firstStory(sealed);
            const [option] = optionsOf(scene);
            option.tags = tags;
            if (effects) option.effects = effects(scene.present[0]);
            sealed.kamige.people = { [scene.present[0]]: { likes, dislikes: [] } };
        };
        const two = npc => [{ type: 'meter.add', meter: 'heart', npc, amount: 2 }];
        assert.deepEqual(errorsAfter(liked(['honest'], ['blunt'], two)), []);
        refuses(liked(['honest'], ['honest'], two), /points:.*heart$/);
        refuses(liked(['friendly']), /tag-unknown:friendly$/);
        refuses(liked(['honest', 'blunt', 'bold']), /:tags$/);
        refuses(liked('honest'), /:tags$/);
    });

    it('lets the stage word climb one rung a scene, as the game does', () => {
        const asks = nth => sealed => {
            const [first, ...later] = scenesOf(sealed).filter(scene => scene.act < 3 && scene.decisions.length);
            const [npc] = first.present;
            const [option] = optionsOf(first);
            option.effects = [{ type: 'meter.add', meter: 'heart', npc, amount: 2 }, { type: 'meter.add', meter: 'trust', npc, amount: 1 }];
            optionsOf(later[nth])[0].when = { stage: true, npc, op: '>=', value: 'acquaintance' };
        };
        refuses(asks(0), /decision\..*:unreachable$/);
        assert.deepEqual(errorsAfter(asks(1)).filter(error => error.endsWith(':unreachable')), []);
    });

    it('checks what is written about a person', () => {
        const person = entry => sealed => { sealed.kamige.people = { [sealed.kamige.bonded[0]]: entry }; };
        assert.deepEqual(errorsAfter(person({ start: { trust: 1 }, clues: { noticed: 'She keeps the lamp.' }, words: { want: 'To be asked.' }, routeType: 'Slow Burn' })), []);
        assert.deepEqual(errorsAfter(person({ routeType: 'She trusts you with the keys before she trusts you with the truth.' })), []);
        refuses(person({ start: { heart: 11 } }), /:start:heart$/);
        refuses(person({ start: { luck: 1 } }), /:start:luck$/);
        refuses(person({ clues: { bestest: 'Soon.' } }), /:clue:bestest$/);
        refuses(person({ words: { want: 'x'.repeat(161) } }), /:words:want$/);
        refuses(person({ routeType: '' }), /:route-type$/);
        refuses(person({ routeType: 'x'.repeat(121) }), /:route-type$/);
        refuses(person({ start: { heart: 10, trust: 10 } }), /top-stage/);
    });
});
