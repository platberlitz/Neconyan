// The steps that write a kamige's words (milestone V11): a reply fills in blanks and nothing else.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { buildSkeleton, compileBuild } from '../src/boxes-and-kitties/builder/compile.js';
import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { draftFrame } from '../src/boxes-and-kitties/builder/kamige-draft.js';
import { factsBy, sceneKnowledge } from '../src/boxes-and-kitties/builder/kamige-facts.js';
import { namesOf } from '../src/boxes-and-kitties/builder/kamige-names.js';
import { checkQuestions } from '../src/boxes-and-kitties/modules/build-kamige-check.js';
import { kamigePolishModule } from '../src/boxes-and-kitties/modules/build-polish.js';
import { emptyPartValue, newBuild } from '../src/boxes-and-kitties/builder/model.js';
import { kamigeModule, kamigeSpec, kamigeSteps, mergeKamigeStep, slotsFor, wordless } from '../src/boxes-and-kitties/modules/build-kamige.js';
import { kamigeReviseModule } from '../src/boxes-and-kitties/modules/build-revise.js';
import { AT, ID } from './boxes-and-kitties-build-fixture.js';

const STORY = ['scenes', 'talks', 'script', 'testimonies', 'bonds', 'routes', 'endings', 'loops'];
const fileOf = id => JSON.parse(fs.readFileSync(new URL(`../default/content/boxes-and-kitties/kamige/${id}.json`, import.meta.url), 'utf8'));

function worldOnly(length, kamige) {
    const { parts, brief, ...rest } = buildFromKamige(fileOf('twelve-for-supper'));
    const { build, errors } = newBuild({ id: ID, seed: 'seed', at: AT, ...rest, parts, brief: { ...brief, kamige } });
    assert.deepEqual(errors, []);
    build.parts.premise.value.length = length;
    for (const part of [...STORY, 'places', 'finale', 'facts']) build.parts[part] = { ...build.parts[part], value: emptyPartValue(part, 'kamige'), status: 'empty' };
    return build;
}

const contextOf = build => ({ build, skeleton: buildSkeleton(build), material: null, cards: [], people: [], genres: null, secondaryGenres: null });
/** A plain reply to every blank a step asks for. */
function replyTo(slots) {
    return Object.fromEntries(slots.map((slot, n) => [slot.key,
        slot.speakers ? [{ tag: 'narrate', text: 'The rain has not stopped.' }, ...slot.speakers.slice(0, 1).map(speaker => ({ tag: 'say', speaker, expression: 'thinking', text: 'You came back.' }))]
            : slot.from ? (slot.key.endsWith('dislikes') ? slot.from.slice(4, 7) : slot.from.slice(0, slot.least))
                : `Plain words for blank ${n + 1}`.slice(0, slot.max)]));
}
function write(build, part) {
    for (const step of kamigeSteps(part, build)) {
        const ctx = contextOf(build);
        const read = kamigeModule(part, step).validate({ value: replyTo(slotsFor(part, ctx, step)) }, ctx);
        assert.deepEqual(read.errors ?? [], [], `${part} ${step ?? ''}`);
        build.parts[part] = { ...build.parts[part], value: mergeKamigeStep(part, build.parts[part].value, read.value.value), status: 'drafted' };
    }
}
function layOut(build, options) {
    const { parts, brief } = draftFrame(build, options);
    Object.assign(build.brief.kamige, brief);
    for (const [part, value] of Object.entries(parts)) build.parts[part] = { ...build.parts[part], value, status: 'drafted' };
}
function drafted(length, kamige) {
    const build = worldOnly(length, kamige);
    for (const part of ['places', 'finale', 'facts']) write(build, part);
    layOut(build);
    for (const part of ['scenes', 'endings', 'testimonies', 'talks']) assert.equal(wordless(part, build), true, part);
    const order = ['scenes', 'endings', 'testimonies', 'bonds', 'talks', 'routes', 'loops', 'script'];
    for (const part of order.filter(id => (build.brief.kamige.bonded?.length || !['bonds', 'routes'].includes(id)) && (kamige.script === 'ahead' || id !== 'script'))) write(build, part);
    return build;
}

describe('The words of a kamige', () => {
    for (const [name, kamige] of Object.entries({ romance: { focus: 'romance' }, 'a mystery without bonds': { focus: 'mystery' }, 'a mystery and romance': { focus: 'both' } })) {
        for (const script of ['live', 'ahead']) {
            for (const length of ['short', 'epic']) {
                it(`fill every blank of ${name}, ${script}, ${length}`, () => {
                    const compiled = compileBuild(drafted(length, { ...kamige, script }));
                    assert.deepEqual([compiled.missing, compiled.errors.map(error => error.code)], [[], []]);
                });
            }
        }
    }

    it('leave everything the game decides as it was laid out', () => {
        const build = worldOnly('short', { focus: 'both' });
        for (const part of ['places', 'finale', 'facts']) write(build, part);
        layOut(build);
        const ctx = contextOf(build);
        const reply = { ...replyTo(slotsFor('scenes', ctx)), effects: [{ type: 'meter.add', meter: 'heart', amount: 9 }], 'c1s1.kind': 'finale' };
        const read = kamigeModule('scenes').validate({ value: reply }, ctx);
        assert.equal(read.ok, true);
        const bare = scenes => scenes.map(({ title, goal, decisions, ...scene }) => ({ ...scene, words: Boolean(title && goal), decisions: decisions?.map(({ prompt, options, ...rest }) => ({ ...rest, asked: Boolean(prompt), options: options.map(({ label, ...option }) => ({ ...option, said: Boolean(label) })) })) }));
        const before = bare(build.parts.scenes.value.scenes).map(scene => JSON.stringify(scene).replace(/"(words|asked|said)":false/g, '"$1":true'));
        assert.deepEqual(bare(read.value.value.scenes).map(scene => JSON.stringify(scene)), before);
        assert.deepEqual(read.advisories, ['ignored:effects', 'ignored:c1s1.kind']);
    });

    it('repairs menus copied by a model without asking it to write again', () => {
        const invited = [{ id: 'guest-makiri', name: 'Makiri', role: 'guest' }];
        const build = worldOnly('short', { focus: 'romance', bonded: [invited[0].id] });
        for (const part of ['places', 'finale', 'facts']) write(build, part);
        layOut(build, { invited });
        const ctx = { ...contextOf(build), invited };
        const before = build.parts.scenes.value.scenes;
        const reply = replyTo(slotsFor('scenes', ctx));
        for (const scene of before) {
            for (const decision of scene.decisions) {
                reply[`${decision.id}.ask`] = 'What happens here?';
                for (const [index, option] of decision.options.entries()) {
                    reply[`${decision.id}.${option.id}`] = ['Watch by the lantern', 'Look away from the lantern', 'Put out the lantern', 'Carry the lantern'][index];
                }
            }
        }
        const read = kamigeModule('scenes').validate({ value: reply }, ctx);
        assert.deepEqual(read.errors ?? [], []);
        assert.ok(read.advisories.some(note => note.endsWith(':restored-copied-menu')));
        const sceneMenus = read.value.value.scenes;
        const side = sceneMenus.find(scene => scene.kind === 'story').decisions[0];
        const hour = sceneMenus.find(scene => scene.kind === 'free-time').decisions[0];
        assert.match(side.prompt, /Whose side do you take\?/);
        assert.match(hour.prompt, /Who would you like to spend this time with\?/);
        assert.ok(side.options.some(option => option.label === 'Stay out of it'));
        assert.equal(side.options.find(option => option.id === invited[0].id)?.label, 'Speak up for Makiri');
        assert.equal(hour.options.find(option => option.id === invited[0].id)?.label, 'Ask Makiri to stay and talk');
        assert.ok(hour.options.some(option => option.label === 'Take the time for yourself'));
        const commonMatters = sceneMenus.filter(scene => scene.act === 1 && scene.kind === 'story');
        assert.ok(commonMatters.length >= 3);
        assert.equal(new Set(commonMatters.map(scene => scene.decisions[0].options.map(option => option.label).join('|'))).size, commonMatters.length);
        const mechanics = scenes => scenes.map(scene => scene.decisions.map(({ id, options }) => ({
            id, options: options.map(({ label: _label, ...option }) => option),
        })));
        assert.deepEqual(mechanics(sceneMenus), mechanics(before));

        const written = before[0].decisions[0];
        written.prompt = 'A question I wrote myself';
        for (const option of written.options) option.label = reply[`${written.id}.${option.id}`];
        const halfWritten = before[1].decisions[0];
        halfWritten.prompt = 'A second question I wrote myself';
        const partial = kamigeModule('scenes').validate({ value: reply }, ctx);
        assert.deepEqual(partial.errors ?? [], []);
        assert.deepEqual(partial.value.value.scenes[0].decisions[0], written);
        assert.equal(partial.value.value.scenes[1].decisions[0].prompt, halfWritten.prompt);
        assert.ok(!partial.advisories.includes(`${written.id}:restored-copied-menu`));
        assert.ok(!partial.advisories.includes(`${halfWritten.id}:restored-copied-menu`));
    });

    it('tell the model what each blank means, in a kamige\'s own words', () => {
        const build = drafted('short', { focus: 'both', script: 'ahead' });
        const ctx = { ...contextOf(build), genres: ['gothic-horror'], secondaryGenres: [], again: true, chip: 'write-again' };
        const told = (part, step) => [kamigeSpec(part, step).job, kamigeSpec(part, step).slots(ctx)].join('\n');
        for (const part of ['premise', 'core', 'cast', 'facts', 'bible', 'puzzles']) assert.doesNotMatch(told(part), /campaign/i, part);
        assert.match(told('cast'), /grow close to[^\n]*adult/);
        const endings = told('endings');
        assert.match(endings, /a victory on the route of [^\n]*, reached when the two have grown close enough/);
        assert.match(endings, /a defeat on the route of [^\n]*, reached when they have not/);
        assert.match(told('scenes'), /an answer to 'This choice decides whose story you follow[^\n]*that means/);
        assert.match(told('scenes'), /Ground each menu in a different event in the story/);
        const free = build.parts.scenes.value.scenes.find(scene => scene.kind === 'free-time');
        assert.ok(told('scenes').includes(`a question to the player that means`));
        assert.ok(told('scenes').includes(`asked in ${free.id}`));
        assert.match(told('script', [free.id]), /may be shown in the narration/);
        assert.match(told('script', [free.id]), /holds only the words spoken, without quotation marks/);
        assert.match(told('testimonies'), /THE FALSE ONE[^\n]*Deny outright something it says/);
        const alone = drafted('short', { focus: 'mystery' });
        assert.doesNotMatch(kamigeSpec('cast').slots(contextOf(alone)), /grow close to/);
    });

    it('know the facts, and what is still a secret in each scene', () => {
        const build = drafted('short', { focus: 'both', script: 'ahead' });
        const ctx = { ...contextOf(build), again: true, chip: 'write-again' };
        const { scenes } = build.parts.scenes.value;
        const facts = build.parts.facts.value;
        const [opener] = Object.entries(build.parts.talks.value).filter(([, lines]) => lines.some(line => line.effects?.some(effect => effect.type === 'fact.reveal')));
        const told = opener[1].flatMap(line => line.effects ?? []).find(effect => effect.type === 'fact.reveal').id;
        const at = factsBy(build);
        const knowledge = sceneKnowledge(build);
        const scene = scenes.find(one => one.id === opener[0]);
        const text = facts.find(fact => fact.id === told).text;
        const revealingTalk = opener[1].find(line => line.effects?.some(effect => effect.type === 'fact.reveal' && effect.id === told));
        // An optional or in-scene reveal is NOT guaranteed before the player earns it.
        assert.ok(!at(scene).known.includes(text), 'in-scene reveal is not treated as already known at scene entry');
        assert.ok(at(scene).later.includes(text), 'in-scene reveal remains held back until its reveal branch');
        assert.ok(knowledge(scene).opening.hidden.includes(text), 'opening holds back in-scene reveals');
        assert.ok(knowledge(scene).branch(`line:${revealingTalk.id}`).revealedHere.includes(text), 'the revealing branch itself knows what it reveals');
        const before = scenes.slice(0, scenes.indexOf(scene));
        for (const one of before) assert.ok(at(one).later.includes(text), one.id);
        // A fact no scene brings out is nobody's secret, and stays true.
        const never = facts.filter(fact => scenes.every(one => at(one).open.includes(fact.text)));
        assert.ok(never.length > 0);
        for (const part of ['scenes', 'endings', 'bonds']) assert.ok(kamigeSpec(part).slots(ctx).includes(`- ${text}`), part);
        assert.match(kamigeSpec('facts').slots(ctx), /The scenes take place at: [^\n]+no fact may close one off/);
        const first = scenes[0];
        const prompt = kamigeSpec('script', [first.id]).slots(ctx);
        for (const fact of facts) assert.ok(prompt.includes(`- ${fact.text}`));
        const { hidden } = knowledge(first).opening;
        assert.equal(prompt.includes(`Still a secret in ${first.id} opening`), hidden.length > 0);
        const secrets = prompt.split('\n').filter(line => line.startsWith(`Still a secret in ${first.id} opening`)).flatMap(line => line.split(': ').slice(1).join(': ').split(' / '));
        assert.deepEqual(secrets, hidden);
    });

    it('separates in-scene and conditional reveals per branch for scene checks', () => {
        const build = drafted('short', { focus: 'both', script: 'ahead' });
        const { scenes } = build.parts.scenes.value;
        const facts = build.parts.facts.value;
        const [f1, f2, f3] = facts;
        const [s1, s2] = scenes;
        s1.required = ['req-talk'];
        s1.decisions = [{
            id: 'pick-1',
            prompt: 'Which side?',
            options: [
                { id: 'opt-a', label: 'A', effects: [{ type: 'fact.reveal', id: f2.id }] },
                { id: 'opt-b', label: 'B', effects: [] },
            ],
        }];
        build.parts.talks.value[s1.id] = [
            { id: 'req-talk', npc: s1.present[0], kind: 'ask', label: 'Ask', gist: 'Tell', effects: [{ type: 'fact.reveal', id: f1.id }] },
            { id: 'opt-talk', npc: s1.present[0], kind: 'ask', label: 'Side', gist: 'Side', effects: [{ type: 'fact.reveal', id: f3.id }] },
        ];
        const info = sceneKnowledge(build);
        const one = info(s1);
        assert.ok(one.opening.hidden.includes(f1.text), 'required talk reveal is still hidden during opening lines');
        assert.ok(one.opening.hidden.includes(f2.text), 'decision option reveal is still hidden during opening lines');
        assert.ok(one.branch('line:req-talk').revealedHere.includes(f1.text), 'required talk branch may reveal its own fact');
        assert.ok(one.branch('line:req-talk').hidden.includes(f2.text), 'other branches stay hidden inside req-talk');
        assert.ok(one.branch('pick-1:opt-a').revealedHere.includes(f2.text), 'chosen option reveals its own fact');
        assert.ok(one.branch('pick-1:opt-b').hidden.includes(f2.text), 'sibling option keeps opt-a reveal hidden');
        assert.ok(one.closing.known.includes(f1.text), 'unconditional required talk is known by closing');
        assert.ok(one.closing.conditional.includes(f2.text), 'single-option reveal is conditional by closing');
        assert.ok(one.closing.conditional.includes(f3.text), 'optional talk reveal is conditional by closing');

        const two = info(s2);
        assert.ok(two.beforeKnown.includes(f1.text), 'prior unconditional reveal is known before the next scene');
        assert.ok(!two.beforeKnown.includes(f2.text) && two.beforeConditional.includes(f2.text), 'prior single-option reveal stays conditional in the next scene');
        assert.ok(!two.beforeKnown.includes(f3.text) && two.beforeConditional.includes(f3.text), 'prior optional talk stays conditional in the next scene');
        assert.ok(two.opening.unearned.includes(f2.text) && two.opening.unearned.includes(f3.text), 'optional earlier reveals are marked unearned at opening');

        // A branch whose `when` requires an optional earlier clue gets ONLY that clue, not sibling optional clues.
        build.parts.talks.value[s2.id] = [
            { id: 'cond-talk', npc: s2.present[0], kind: 'ask', label: 'Follow up', gist: 'Follow up', when: { fact: f2.id }, effects: [] },
        ];
        const twoWithCond = sceneKnowledge(build)(s2);
        const condBranch = twoWithCond.branch('line:cond-talk');
        assert.ok(condBranch.required.includes(f2.text) && condBranch.known.includes(f2.text), 'matching branch requires and knows f2');
        assert.ok(!condBranch.unearned.includes(f2.text), 'f2 is earned on the branch that requires it');
        assert.ok(condBranch.unearned.includes(f3.text), 'unrelated optional clue f3 stays unearned on cond-talk');

        // Duplicate scene titles stay uniquely identified by scene id, and checkQuestions covers unearned facts, presence, witness and recall.
        s1.title = 'The Parlour';
        s2.title = 'The Parlour';
        const [first, second] = build.parts.endings.value;
        build.brief.kamige.loops = true;
        build.parts.loops.value = { opens: { 'late-route': [first.id, second.id] }, learned: { [first.id]: [f1.id, f3.id] } };
        build.parts.script.value.scenes[s1.id] = { lines: [{ tag: 'narrate', text: 'Lanterns swing.' }], after: { 'line:req-talk': [{ tag: 'narrate', text: 'She lowers her voice.' }] }, closing: [] };
        build.parts.script.value.scenes[s2.id] = { lines: [{ tag: 'narrate', text: 'The room remembers.', recalls: 'The latch was left open last time.' }], after: { 'line:cond-talk': [{ tag: 'narrate', text: 'You raise the clue.' }] }, closing: [] };
        const qs = checkQuestions(build).flat();
        const q1 = qs.find(q => q.part === 'script' && q.at === s1.id);
        const q2 = qs.find(q => q.part === 'script' && q.at === s2.id);
        assert.ok(q1 && q2, 'both duplicate-title scenes receive distinct questions by id');
        const inChapter = one => build.parts.scenes.value.scenes.filter(scene => scene.act === one.act).indexOf(one) + 1;
        assert.deepEqual([q1.where, q2.where], [s1, s2].map(one => `The Parlour (chapter ${one.act}, scene ${inChapter(one)})`), 'scenes that share a title are told apart as the Scenes tab counts them');
        assert.notEqual(q1.where, q2.where);
        const untitled = structuredClone(build);
        untitled.parts.scenes.value.scenes.find(one => one.id === s2.id).title = ' ';
        const heads = checkQuestions(untitled).flat().filter(q => [s1.id, s2.id].includes(q.at)).map(q => q.where);
        assert.deepEqual(heads, ['The Parlour', `Chapter ${s2.act}, scene ${inChapter(s2)}`], 'a title nobody shares stands alone, and a scene without one is still named');
        for (const head of [q1.where, q2.where, ...heads]) for (const one of [s1, s2]) assert.ok(!head.includes(one.id), head);
        assert.ok(q2.show.parts[0].factsNotYetEarned?.includes(f2.text), 'opening flags unearned optional earlier facts');
        assert.ok(q2.show.parts.find(p => p.part === 'line:cond-talk')?.factsRequiredHere?.includes(f2.text), 'conditional branch lists required fact');
        assert.ok(q2.show.parts.find(p => p.part === 'line:cond-talk')?.factsNotYetEarned?.includes(f3.text), 'conditional branch still flags other unearned facts');
        assert.ok(q2.show.recallsLines?.length === 1, 'scene check includes recalls lines');
        assert.deepEqual(q2.show.rememberedFromEarlierTellings, {
            opens: [{ route: 'late-route', afterEnding: first.title }, { route: 'late-route', afterEnding: second.title }],
            carriedByEndings: [{ ending: first.title, facts: [f1.text, f3.text] }],
        }, 'the scene check receives what earlier endings open and teach');
    });

    it('refuse a reply that leaves a blank, says too much or picks what is not in the list', () => {
        const build = worldOnly('short', { focus: 'romance' });
        for (const part of ['places', 'finale', 'facts']) write(build, part);
        layOut(build);
        const ctx = contextOf(build);
        const refusal = (part, change, step) => kamigeModule(part, step).validate({ value: { ...replyTo(slotsFor(part, ctx, step)), ...change } }, ctx).errors;
        assert.deepEqual(refusal('scenes', { 'c1s1.title': ' ', 'c1s1.goal': 'x'.repeat(201) }), ['c1s1.title:missing', 'c1s1.goal:over-200-characters']);
        const [who] = build.brief.kamige.bonded;
        assert.deepEqual(refusal('bonds', { [`${who}.likes`]: ['honest', 'gentle', 'explosive'] }), [`${who}.likes:not-in-the-list:explosive`]);
        const scene = build.parts.scenes.value.scenes[0];
        assert.deepEqual(refusal('script', { [`${scene.id}.lines`]: [{ tag: 'say', speaker: 'nobody-here', text: 'Hello.' }] }, [scene.id]), [`${scene.id}.lines.1:speaker-not-there`]);
        assert.deepEqual(refusal('script', { [`${scene.id}.lines`]: [{ tag: 'narrate', text: 'x'.repeat(601) }] }, [scene.id]), [`${scene.id}.lines.1:too-long`]);
    });

    it('tell scenes of the last chapter apart by route when they share a title', () => {
        const build = drafted('short', { focus: 'romance', script: 'ahead' });
        const { routes } = build.parts.routes.value;
        const { people } = namesOf(build);
        const { scenes } = build.parts.scenes.value;
        const firsts = routes.map(route => scenes.find(scene => scene.act === 3 && scene.route === route.id));
        for (const scene of firsts) scene.title = 'The Last Night';
        const asked = checkQuestions(build).flat();
        const heads = firsts.map(scene => asked.find(question => question.at === scene.id).where);
        assert.deepEqual(heads, routes.map(route => `The Last Night (chapter 3, scene 1, ${route.npc === 'solo' ? 'your own way' : `the route of ${people.find(person => person.id === route.npc).name}`})`));
        assert.equal(new Set(heads).size, routes.length);
    });

    it('ask for shorter scene goals than they accept, and say how long a refused one was', () => {
        const build = worldOnly('short', { focus: 'romance' });
        for (const part of ['places', 'finale', 'facts']) write(build, part);
        layOut(build);
        const ctx = contextOf(build);
        const { scenes } = build.parts.scenes.value;
        const told = kamigeSpec('scenes').slots(ctx).split('\n');
        for (const { id } of scenes) assert.ok(told.includes(`- "${id}.goal" (about 170 characters, never more than 200): what this scene is about and what it has to reach, for the Game Master`), id);
        assert.ok(told.some(line => line.startsWith('- "c1s1.title" (at most 60 characters): ')), 'the other blanks are asked for as before');

        const drafting = kamigeModule('scenes');
        const reply = change => ({ value: { ...replyTo(slotsFor('scenes', ctx)), ...change } });
        assert.equal(drafting.validate(reply({ 'c1s1.goal': 'x'.repeat(200) }), ctx).ok, true, '200 characters are still taken');
        const long = reply(Object.fromEntries(scenes.map(({ id }, at) => [`${id}.goal`, `  ${'x'.repeat(201 + at)} `])));
        const { errors } = drafting.validate(long, ctx);
        assert.ok(errors.length > 8, 'more than the hint lists by code');
        for (const part of [drafting, kamigeReviseModule('scenes')]) {
            const hint = part.repairHint(errors, null, JSON.stringify(long));
            for (const [at, { id }] of scenes.entries()) assert.ok(hint.includes(`"${id}.goal" was ${201 + at} characters`), id);
            assert.match(hint, /Write each of these again in about 170 characters, never more than 200\./);
            const other = part.repairHint(['c1s1.title:missing'], null, JSON.stringify(long));
            assert.doesNotMatch(other, /170/, 'nothing is said about goals that were short enough');
            assert.equal(part.repairHint(['c1s1.title:missing']), other);
        }
    });

    it('leave room for the longest replies', () => {
        for (const [part, step] of [['scenes'], ['testimonies'], ['script', ['c1s1']]]) assert.equal(kamigeModule(part, step).maxTokens, 24000, part);
    });

    it('trim a world text that runs over, as a campaign does', () => {
        const build = worldOnly('short', { focus: 'romance' });
        const { value } = kamigeModule('premise').validate({ value: { ...build.parts.premise.value, title: 'Long '.repeat(60) } }, contextOf(build));
        assert.ok(value.value.title.length < 300 && value.value.title.startsWith('Long'));
    });

    it('take an entry of a list that was repeated whole', () => {
        const build = worldOnly('short', { focus: 'romance' });
        for (const part of ['places', 'finale', 'facts']) write(build, part);
        layOut(build);
        const ctx = contextOf(build);
        const [who] = build.brief.kamige.bonded;
        const said = replyTo(slotsFor('bonds', ctx));
        const likes = said[`${who}.likes`];
        said[`${who}.likes`] = [`${likes[0]}: says what is so`, ...likes.slice(1)];
        const read = kamigeModule('bonds').validate({ value: said, coverage: 'Words.', questions: [], characterChecks: [] }, ctx);
        assert.deepEqual(read.errors ?? [], []);
        assert.deepEqual(read.value.value.people[who].likes, likes);
    });

    it('keep the length somebody chose before the premise was written', () => {
        const premise = worldOnly('short', { focus: 'both' }).parts.premise.value;
        const written = chosen => {
            const build = worldOnly('short', { focus: 'both' });
            build.parts.premise = { ...build.parts.premise, status: 'empty', value: { ...emptyPartValue('premise', 'kamige'), length: chosen } };
            const read = kamigeModule('premise').validate({ value: { ...premise, length: 'standard' }, coverage: 'Words.', questions: [], characterChecks: [] }, contextOf(build));
            assert.deepEqual(read.errors ?? [], []);
            return read.value.value.length;
        };
        assert.equal(written('epic'), 'epic');
        assert.equal(written(null), 'standard');
    });

    it('keep invited keepsakes only when the character card mentions them', () => {
        const build = worldOnly('short', { focus: 'romance' });
        const ctx = {
            ...contextOf(build),
            cards: [{ key: 'card-mira', name: 'Mira', text: 'Mira always carries a chipped brass compass in her coat pocket.' }],
            allyAllowed: true,
        };
        const given = [
            { owner: 'player', name: 'Pressed Flower', about: 'Kept between pages.' },
            { owner: 'card-mira', name: 'Brass Compass', about: 'Slightly chipped.' },
            { owner: 'card-mira', name: 'Silver Dagger', about: 'Invented by the model.' },
        ];
        const read = kamigeModule('keepsakes').validate({ value: given, coverage: 'Words.', questions: [], characterChecks: [] }, ctx);
        assert.deepEqual(read.errors ?? [], []);
        assert.deepEqual(read.value.value.map(item => item.name), ['Pressed Flower', 'Brass Compass']);
    });

    it('preserve a pinned sample scene when opening is revised', () => {
        const build = worldOnly('short', { focus: 'romance' });
        const pinned = { text: '@narrate: The lantern swings above the porch.' };
        build.parts.opening = { ...build.parts.opening, status: 'edited', value: { direction: 'Start at the porch.', pinned } };
        const read = kamigeModule('opening').validate(
            { value: { direction: 'Start on the rain-slick porch at dusk.' }, coverage: 'Tighter.', questions: [], characterChecks: [] },
            { ...contextOf(build), again: true },
        );
        assert.deepEqual(read.errors ?? [], []);
        assert.equal(read.value.value.direction, 'Start on the rain-slick porch at dusk.');
        assert.equal(read.value.value.pinned?.text, pinned.text);
    });

    it('treats manual press text and deduction hints as non-empty in wordless()', () => {
        const build = worldOnly('short', { focus: 'mystery', script: 'live' });
        for (const part of ['places', 'finale', 'facts']) write(build, part);
        layOut(build);
        assert.equal(wordless('testimonies', build), true, 'fresh blank hearings and deductions are wordless');

        const withPress = structuredClone(build);
        withPress.parts.testimonies.value.testimonies[0].statements[0].press = { gist: 'She insists the pantry key never left her apron.' };
        assert.equal(wordless('testimonies', withPress), false, 'manual press text is recognised as authored content');

        const withHint = structuredClone(build);
        withHint.parts.testimonies.value.deductions[0].hints[0] = 'Check the grease smudge beside the second chime.';
        assert.equal(wordless('testimonies', withHint), false, 'manual deduction hint is recognised as authored content');
    });

    it('rejects malformed polish payloads without a value object while allowing valid unchanged {}', () => {
        const build = worldOnly('short', { focus: 'romance', script: 'live' });
        for (const part of ['places', 'finale', 'facts']) write(build, part);
        layOut(build);
        write(build, 'scenes');
        const mod = kamigePolishModule('proofread', 'scenes');
        const ctx = { ...contextOf(build), part: 'scenes', again: true };
        for (const bad of [{ error: 'editor unavailable' }, { value: null }, { value: [] }, { value: 'none' }, null]) {
            const verdict = mod.validate(bad, ctx);
            assert.equal(verdict.ok, false, `must reject ${JSON.stringify(bad)}`);
            assert.ok(verdict.errors.includes('value:missing'));
        }
        const ok = mod.validate({ value: {} }, ctx);
        assert.equal(ok.ok, true, 'explicit empty value object is valid unchanged');
    });
});
