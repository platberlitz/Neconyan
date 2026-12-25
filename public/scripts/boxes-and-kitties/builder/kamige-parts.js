// The tabs only a kamige has (Scenes, Puzzles, Routes) and its own fields on World and Story.
// The cards themselves are the Maker's; this file says what stands on them.

import { button, h, sectionTitle } from '../ui.js';
import { buildPath } from './api-builder.js';
import { checkField, linesField, textField } from './fields.js';
import {
    SET, SKILLS, STAGES, choice, drawer, edit, effectRows, growing, known, nameOf, only, people, places, read, resultFields, scenesOf, settings, shutter, side,
} from './kamige-form.js';
import { field, bin, fresh, note, pairs, renderTab as renderCards, rows, wordy } from './parts.js';

const KINDS = { 'free-time': 'Free time', 'route-lock': 'The route choice', testimony: 'A hearing', finale: 'The finale' };
const TAGS = pairs(...('honest teasing protective blunt playful gentle patient bold practical curious flattering generous humble loyal '
    + 'independent secretive reckless careful formal romantic sarcastic forgiving stubborn pushy').split(' ').map(tag => [tag, tag[0].toUpperCase() + tag.slice(1)]));
export const CLASSES = pairs(['triumph', 'Triumph'], ['victory', 'Victory'], ['pyrrhic', 'Victory at a price'], ['defeat', 'Defeat'], ['death', 'Death']);
const PATTERNS = pairs(['lie', 'The lie'], ['slip', 'The slip'], ['timeline', 'The timeline'], ['missing', 'The missing thing'], ['impossible', 'The impossible witness']);
const TALKS = pairs(['ask', 'Ask'], ['tell', 'Tell'], ['banter', 'Banter']);

/** The mark of one card among several of a part: the part's own, once the card holds something. */
function mark(state, part, empty) {
    const chip = state.chip(part);
    return empty ? 'empty' : chip === 'empty' ? 'edited' : chip;
}

const ahead = state => settings(state).script === 'ahead';
const byId = (list, id) => value => value[list].find(entry => entry.id === id);
const pad = (list, length, blank) => { while (list.length < length) list.push(blank()); return list; };
const rulesOf = when => when?.all ?? (when ? [when] : []);
const claim = id => ({ id, text: '', press: { gist: '' } });
const clash = statement => ({ statement, evidence: {}, effects: [], next: 'solved', reveal: '', hints: [] });
const LAY = 'Lay out the chapters on the Scenes tab first.';
const LONG = { hint: 'At least 12 characters.' };
const box = (label, nodes) => h('div', { class: 'bk-bld-item', role: 'group', 'aria-label': label }, [h('span', { class: 'bk-bld-item-title', text: label }), ...nodes]);
const plus = (label, onclick, dataset = {}) => button(label, { iconName: 'fa-plus', className: 'bk-bld-add', dataset, onclick });
const routeOf = (state, id) => byId('routes', id)(read(state, 'routes'));
const routeName = (state, route) => (route.npc === 'solo' ? 'Your own way' : nameOf(state, route.npc));
const whose = (state, id) => { const route = routeOf(state, id); return route ? routeName(state, route) : ''; };

const listBox = kids => h('div', { class: 'bk-bld-list' }, kids);

/** The script's own file is fetched when its drawer or card opens. */
function scripted(draw) {
    const host = listBox([note('Opening the script.')]);
    import('./kamige-script.js').then(m => host.replaceChildren(...draw(m)), () => host.replaceChildren(note('The script did not load. Close it and open it again.')));
    return [host];
}

/** Fields of one entry: `find` gives it inside its part, so a field always changes what is there now. */
function bind(state, part, name, find) {
    const now = () => find(read(state, part)) ?? {};
    const change = work => edit(state, part, value => { const entry = find(value); if (entry) work(entry); });
    const set = (key, value) => change(entry => { entry[key] = value; });
    const text = (key, label, max, extra = {}) => growing(textField({ name: `${name}.${key}`, label, value: now()[key] ?? '', max, onInput: value => set(key, value), ...extra }));
    const entries = key => ({ list: () => now()[key] ?? [], change: work => change(entry => work(entry[key] ??= [])) });
    const choose = (key, ...rest) => choice(`${name}.${key}`, ...rest);
    return {
        now, change, set, text, choose,
        /** An entry inside this one; `as` is its name in the fields where that is not its path. */
        at: (path, as = path) => bind(state, part, `${name}.${as}`, value => String(path).split('.').reduce((node, key) => (Array.isArray(node) ? node[key] : node && (node[key] ??= {})), find(value))),
        rows: (key, spec) => rows({ ...entries(key), ...spec }),
        results: (ctx, as) => resultFields(ctx, as, now().results, (key, value) => change(entry => { (entry.results ??= {})[key] = value; })),
        area: (key, label, max, extra) => text(key, label, max, { area: true, ...extra }),
        pick: (key, label, options, extra = SET) => choose(key, label, now()[key], options, value => set(key, value || null), extra),
        lines: (key, label, max, each, extra) => linesField({ name: `${name}.${key}`, label, value: now()[key] ?? [], max, each, rows: 3, onInput: value => set(key, value), ...extra }).element,
        effects: (key, extra) => effectRows({ state }, { name: `${name}.${key}`, ...entries(key), ...extra }),
    };
}

/** Tick up to `max` of a list. */
function ticks(name, label, options, chosen, max, onChange) {
    const boxes = options.map(option => {
        const field = checkField({ name: `${name}.${option.id}`, label: option.label, checked: chosen().includes(option.id), onChange: on => {
            onChange(on ? [...chosen(), option.id] : chosen().filter(id => id !== option.id));
            limit();
        } });
        return { ...field, id: option.id };
    });
    const limit = () => { for (const { id, control } of boxes) control.disabled = !chosen().includes(id) && chosen().length >= max; };
    limit();
    return box(label, boxes.map(field => field.element));
}

// ---------------------------------------------------------------- Scenes

const isBlank = text => !String(text ?? '').trim();
const unfinished = scene => isBlank(scene.title) || isBlank(scene.goal) || (scene.decisions ?? []).some(decision => isBlank(decision.prompt) || decision.options.some(option => isBlank(option.label)));

function layoutCard(ctx) {
    const { state } = ctx;
    const laid = () => scenesOf(state).length;
    return {
        id: 'layout', label: 'Chapters', parts: ['scenes'], none: 'Not laid out yet.',
        slice: values => values.scenes?.scenes,
        sum: () => (laid() ? `${laid()} scenes` : ''),
        body: () => {
            const said = h('p', { class: 'bk-bld-note', role: 'status' });
            let sure = false;
            const send = async (node, clear) => {
                node.disabled = true;
                said.textContent = '';
                try {
                    await state.flush();
                    if (state.dirty) throw new Error();
                    const answer = await ctx.api.call('POST', buildPath(state.id, '/frame'), { revision: state.build.revision, clear });
                    state.adopt(answer.build, answer);
                    if (clear) ctx.versions?.();
                    await ctx.select('scenes', clear && { card: 'layout' });
                } catch (error) {
                    said.textContent = error?.message || 'That did not work, so nothing was changed. Try again.';
                    node.disabled = false;
                }
            };
            const lay = button('Lay out the chapters', { iconName: 'fa-list-ol', className: 'bk-bld-lay', onclick: () => send(lay, false) });
            const clear = button('Clear the chapters', { iconName: 'fa-trash-can', className: 'bk-bld-clear', onclick: () => {
                if (sure) return send(clear, true);
                sure = true;
                clear.lastChild.textContent = 'Save a version and clear';
                said.textContent = 'This empties every scene, line, route, ending and script. A version is saved first: Fine-tuning on the Brief tab restores it when Simple Mode is off.';
            } });
            return laid()
                ? [note('The order of the scenes, who has a route and what an answer is worth are laid out. Open each scene below and write its words.'), clear, said]
                : [note('The game lays out the scenes of all three chapters from the length, the places and the people you chose, and leaves every word to you. No model is asked.'), lay, said];
        },
    };
}

function answers(state, scene, decision) {
    return [
        decision.text('prompt', 'What it asks', 160),
        decision.rows('options', {
            label: 'Answer', add: 'Add an answer', min: 2, max: 4, fixed: scene.kind === 'route-lock',
            blank: () => ({ id: fresh('answer'), label: '', effects: [] }),
            title: option => (scene.kind !== 'route-lock' ? '' : option.id === 'alone' ? 'Your own way' : whose(state, option.id)),
            body: (option, row) => {
                const one = decision.at(`options.${row}`, row);
                return [
                    one.text('label', 'What the player can say or do', 140, LONG),
                    drawer('What this answer changes', () => [one.effects('effects')]),
                ];
            },
        }),
    ];
}

function talkRows(ctx, id) {
    const { state } = ctx;
    const here = () => byId('scenes', id)(read(state, 'scenes')) ?? {};
    const present = here().present ?? [];
    if (!present.length) return note('Choose who is there first.');
    const speakers = present.map(npc => ({ id: npc, label: nameOf(state, npc) }));
    const lines = bind(state, 'talks', `talks.${id}`, value => (value[id] ??= []));
    return rows({
        label: 'Line', add: 'Add a line', max: 6, list: lines.now, change: lines.change,
        blank: () => ({ id: fresh(`${id}-line`), npc: present[0], kind: 'ask', label: '', gist: '', effects: [] }),
        body: (line, at) => {
            const one = lines.at(at);
            return [
                side(one.pick('npc', 'With whom', speakers), one.pick('kind', 'How', TALKS)),
                one.text('label', 'What the player presses', 140, LONG),
                one.area('gist', 'What they answer, in short', 300),
                checkField({ name: `talks.${id}.${at}.needed`, label: 'The scene waits until this was heard', checked: (here().required ?? []).includes(line.id), onChange: on => edit(state, 'scenes', value => {
                    const scene = byId('scenes', id)(value);
                    scene.required = [...(scene.required ?? []).filter(other => other !== line.id), ...(on ? [line.id] : [])];
                }) }).element,
                drawer('What this line changes', () => [one.effects('effects')]),
            ];
        },
    });
}

function sceneCard(ctx, scene, n) {
    const { state } = ctx;
    const { id } = scene;
    const one = bind(state, 'scenes', `scenes.${id}`, byId('scenes', id));
    return {
        id, label: [`Chapter ${scene.act}, scene ${n}`, KINDS[scene.kind], whose(state, scene.route)].filter(Boolean).join(' · '), parts: [], uses: ['scenes', 'talks', 'script'],
        prepare: () => state.flush(),
        chip: () => (state.answer?.staleScenes?.includes(id) ? 'stale' : mark(state, 'scenes', unfinished(one.now()))),
        sum: () => one.now().title,
        body: () => {
            const decisions = one.now().decisions ?? [];
            const here = (state.names?.actions ?? []).filter(action => action.place === one.now().place).map(action => ({ id: action.id, label: action.name }));
            const asks = ['story', 'free-time', 'testimony'].includes(scene.kind);
            const redraw = () => void ctx.select('scenes', { card: id });
            return [
                one.text('title', 'Title', 60),
                one.area('goal', 'What the player wants here', 200),
                one.pick('place', 'Place', places(state), {}),
                ticks(`scenes.${id}.present`, 'Who is there (up to three)', people(state), () => one.now().present ?? [], 3, list => one.set('present', list)),
                ...decisions.flatMap((_, at) => [
                    h('div', { class: 'bk-bld-item-head' }, [sectionTitle(decisions.length > 1 ? ctx.translate('Question ${0}', 'scoped.mewmory.question_number').replace('${0}', at + 1) : 'Question'), asks ? bin('Remove', () => { one.change(entry => entry.decisions.splice(at, 1)); redraw(); }, `Remove question ${at + 1}`, () => wordy(one.now().decisions[at])) : null]),
                    ...answers(state, scene, one.at(`decisions.${at}`, at)),
                ]),
                asks && decisions.length < 2 ? plus('Add a question', () => {
                    one.change(entry => (entry.decisions ??= []).push({
                        id: fresh(`${id}-question`), prompt: '', options: [1, 2].map(row => ({ id: `answer-${row}`, label: '', effects: [] })),
                    }));
                    redraw();
                }) : null,
                scene.kind === 'finale' ? note('The five final actions stand on the Story tab.') : drawer('Lines to talk about', () => [talkRows(ctx, id)]),
                here.length && scene.kind !== 'finale' ? drawer('Things to do here', () => [ticks(`scenes.${id}.checked`, 'Actions that roll dice (up to two)', here, () => one.now().checked ?? [], 2, list => one.set('checked', list))]) : null,
                one.now().when ? shutter(ctx, 'when this scene happens', () => [only(state, one.now().when, 'Happens only when this holds, which cannot be changed here:')]) : null,
                ahead(state) ? drawer('Script', () => scripted(m => m.sceneScript(ctx, id))) : null,
            ];
        },
    };
}

function sceneCards(ctx) {
    const counts = {};
    return [layoutCard(ctx), ...scenesOf(ctx.state).map(scene => {
        const key = `${scene.act}|${scene.act === 3 ? scene.route : ''}`;
        counts[key] = (counts[key] ?? 0) + 1;
        return sceneCard(ctx, scene, counts[key]);
    })];
}

// ---------------------------------------------------------------- Puzzles

const evidence = (state, withPeople = false) => [
    ...known(state, name => `Fact: ${name}`, name => `Item: ${name}`),
    ...(withPeople ? people(state).map(person => ({ id: `npc|${person.id}`, label: `Person: ${person.label}` })) : []),
];
const keyOf = value => { const [kind, id] = Object.entries(value ?? {})[0] ?? []; return kind ? `${kind}|${id}` : ''; };
const valueOf = key => { const [kind, id] = key.split('|'); return kind ? { [kind]: id } : {}; };

/** Moves a hearing or a question to a scene, and lets go of the one it stood in. */
function moveTo(state, key, id, sceneId, npc) {
    let scene = null;
    edit(state, 'scenes', value => {
        for (const entry of value.scenes.filter(other => other[key] === id)) {
            delete entry[key];
            if (entry.kind === 'testimony') entry.kind = 'story';
        }
        scene = byId('scenes', sceneId)(value);
        if (!scene) return;
        scene[key] = id;
        if (key === 'testimony' && scene.kind === 'story') scene.kind = 'testimony';
        if (npc && !(scene.present ?? []).includes(npc)) scene.present = [...(scene.present ?? []), npc].slice(-3);
    });
    return scene;
}

const sceneOptions = (state, kinds) => scenesOf(state).filter(scene => kinds.includes(scene.kind)).map(scene => ({ id: scene.id, label: `${scene.act}. ${scene.title || scene.id}` }));

function hearingCard(ctx, { id }) {
    const { state } = ctx;
    const one = bind(state, 'testimonies', `testimonies.${id}`, byId('testimonies', id));
    const statements = () => (one.now().statements ?? []).map((entry, row) => ({ id: entry.id, label: `${row + 1}. ${entry.text || '...'}` }));
    const place = () => {
        const { scene, npc } = one.now();
        const found = moveTo(state, 'testimony', id, scene, npc);
        one.change(entry => {
            entry.act = found?.act ?? entry.act;
            if (found?.kind === 'finale') entry.decisive = true;
            else delete entry.decisive;
        });
    };
    return {
        id, label: 'Testimony', parts: [], uses: ['testimonies'], prepare: () => state.flush(),
        chip: () => mark(state, 'testimonies', isBlank(one.now().title) || (one.now().statements ?? []).some(entry => isBlank(entry.text))),
        sum: () => [one.now().title, one.now().npc && nameOf(state, one.now().npc)].filter(Boolean).join(' · '),
        body: () => {
            const skill = one.at('routes.skill');
            const costly = one.at('routes.costly');
            return [
                one.text('title', 'Title', 60),
                side(
                    one.choose('scene', 'Scene', one.now().scene, sceneOptions(state, ['story', 'testimony', 'finale']), scene => { one.set('scene', scene); place(); }),
                    one.choose('npc', 'Who testifies', one.now().npc, people(state), npc => { one.set('npc', npc); place(); }),
                    one.pick('pattern', 'What is wrong with it', PATTERNS, {}),
                ),
                sectionTitle('Statements'),
                one.rows('statements', {
                    label: 'Statement', add: 'Add a statement', min: 3, max: 6,
                    blank: () => claim(fresh('statement')),
                    body: (_, row) => [one.at(`statements.${row}`).area('text', 'What they claim', 200), one.at(`statements.${row}.press`).area('gist', 'What they add when pressed', 280)],
                }),
                shutter(ctx, 'the false statement and what breaks it', () => [one.rows('contradictions', {
                    label: 'Contradiction', add: 'Add a contradiction', min: 1, max: 3,
                    blank: () => clash(one.now().statements[0]?.id),
                    body: (_, row) => {
                        const entry = one.at(`contradictions.${row}`);
                        return [
                            entry.pick('statement', 'The false statement', statements()),
                            entry.choose('evidence', 'What breaks it', keyOf(entry.now().evidence), evidence(state), key => entry.set('evidence', valueOf(key))),
                            entry.area('reveal', 'What comes out', 280),
                            entry.lines('hints', 'Three hints, from vague to plain (one per line)', 3, 200),
                            entry.pick('next', 'Then', [{ id: 'solved', label: 'The hearing is won' }, ...statements()]),
                        ];
                    },
                })]),
                sectionTitle('Press hard'),
                skill.text('text', 'What the player does', 140, LONG),
                one.choose('skill', 'Skill', skill.now().skills?.[0], SKILLS, value => skill.set('skills', [value]), SET),
                ...(ahead(state) ? skill.results(ctx, `testimonies.${id}.results`) : []),
                sectionTitle('The costly way'),
                costly.text('text', 'What the player does instead', 140, { hint: 'At least 12 characters. It always works.' }),
                costly.area('says', 'What they admit then', 280),
                costly.effects('effects', { add: 'Add the price', max: 1, metersOnly: true }),
                drawer('What the player learns', () => [one.effects('rewards')]),
                remover(ctx, 'testimonies', id, 'testimony', 'Remove this testimony'),
            ];
        },
    };
}

function questionCard(ctx, { id }) {
    const { state } = ctx;
    const one = bind(state, 'testimonies', `deductions.${id}`, byId('deductions', id));
    return {
        id, label: 'Question to work out', parts: [], uses: ['testimonies'], prepare: () => state.flush(),
        chip: () => mark(state, 'testimonies', isBlank(one.now().question) || !keyOf(one.now().answer)),
        sum: () => one.now().question,
        body: () => [
            one.choose('scene', 'Scene', one.now().scene, sceneOptions(state, ['story']), scene => { one.set('scene', scene); moveTo(state, 'deduction', id, scene); }),
            one.area('question', 'Question', 160),
            shutter(ctx, 'the answer', () => [
                one.choose('answer', 'Answer', keyOf(one.now().answer), evidence(state, true), key => one.set('answer', valueOf(key))),
                one.lines('hints', 'Hints, from vague to plain (one per line)', 3, 200),
                one.area('reveal', 'What the right answer reveals', 280),
                one.area('missed', 'What happens when nobody works it out', 280),
            ]),
            drawer('What the player learns', () => [one.effects('rewards')]),
            remover(ctx, 'deductions', id, 'deduction', 'Remove this question'),
        ],
    };
}

function remover(ctx, list, id, key, label) {
    return bin(label, () => {
        moveTo(ctx.state, key, id, null);
        edit(ctx.state, 'testimonies', value => { value[list] = value[list].filter(entry => entry.id !== id); });
        void ctx.select('puzzles');
    }, null, () => wordy(byId(list, id)(read(ctx.state, 'testimonies'))));
}

function puzzleCards(ctx) {
    const { state } = ctx;
    const { testimonies, deductions } = read(state, 'testimonies');
    const add = (list, prefix, entry) => {
        const id = fresh(prefix);
        edit(state, 'testimonies', value => value[list].push({ id, ...entry }));
        void ctx.select('puzzles', { card: id });
    };
    return [
        {
            id: 'puzzle-list', label: 'Hearings and questions', parts: ['testimonies'], none: 'Nothing written yet.',
            slice: values => [values.testimonies?.testimonies, values.testimonies?.deductions],
            sum: () => (testimonies.length + deductions.length ? [testimonies.length === 1 ? '1 testimony' : `${testimonies.length} testimonies`, deductions.length === 1 ? '1 question' : `${deductions.length} questions`].join(', ') : ''),
            body: () => [
                note('In a hearing the player breaks what somebody claims with something found earlier. A question asks the player to put the facts together.'),
                plus('Add a testimony', () => add('testimonies', 'hearing', {
                    title: '', statements: [1, 2, 3].map(n => claim(`statement-${n}`)), contradictions: [clash('statement-1')],
                    routes: { skill: { text: '', skills: ['persuade'], band: 'easy', risk: 'low', stakes: ['nerve'] }, costly: { text: '', says: '', effects: [] } }, rewards: [],
                }), { bkBldAdd: 'testimony' }),
                plus('Add a question', () => add('deductions', 'question', { question: '', answer: {}, effects: [], hints: [], reveal: '', missed: '' }), { bkBldAdd: 'question' }),
            ],
        },
        ...testimonies.map(entry => hearingCard(ctx, entry)),
        ...deductions.map(entry => questionCard(ctx, entry)),
    ];
}

// ---------------------------------------------------------------- Routes

function bondCard(ctx, npc) {
    const { state } = ctx;
    const one = bind(state, 'bonds', `bonds.${npc}`, value => (value.people[npc] ??= {}));
    const tags = (key, label) => box(label, [
        side(...[0, 1, 2, 3].map(at => one.choose(`${key}.${at}`, `Approach ${at + 1}`, one.now()[key]?.[at], TAGS, value => one.change(entry => {
            const list = [...(entry[key] ?? [])];
            list[at] = value;
            entry[key] = [...new Set(list.filter(Boolean))];
        }), { none: 'None' }))),
    ]);
    const { meters } = settings(state);
    const worth = role => meters.filter(meter => meter.role === role).map(meter => ({ type: 'meter.add', meter: meter.id, npc, amount: role === 'closeness' ? 2 : 1 }));
    return {
        id: `bond-${npc}`, label: nameOf(state, npc), parts: [], uses: ['bonds'], none: 'Nothing written yet.',
        chip: () => mark(state, 'bonds', Object.values(one.now()).every(value => !value || (typeof value === 'object' && !Object.keys(value).length))),
        sum: () => one.now().hook || (one.now().likes ?? []).join(', '),
        body: () => [
            side(
                textField({ name: `bonds.${npc}.age`, label: 'Age', value: String(one.now().age ?? ''), max: 3, onInput: text => one.change(entry => { if (Number(text)) entry.age = Number(text); else delete entry.age; }) }).element,
                one.text('pronouns', 'Pronouns', 40),
            ),
            one.area('hook', 'Who they are to you', 200),
            tags('likes', 'What brings them closer'),
            tags('dislikes', 'What pushes them away'),
            shutter(ctx, 'heart events', () => [
                note('A heart event happens once, when the bond first reaches its stage.'),
                one.rows('events', {
                    label: 'Heart event', add: 'Add a heart event', max: 3,
                    blank: () => ({
                        id: fresh(`${npc.slice(0, 40)}-heart`),
                        atStage: 'familiar', title: '', goal: '', effects: [...worth('closeness'), ...worth('safety')],
                    }),
                    body: (event, at) => {
                        const entry = one.at(`events.${at}`);
                        return [
                            entry.text('title', 'Title', 60),
                            entry.area('goal', 'What happens', 200),
                            entry.pick('atStage', 'Stage', STAGES),
                            ahead(state) ? drawer('Script', () => scripted(m => [m.heartScript(ctx, event.id, npc)])) : null,
                        ];
                    },
                }),
            ]),
        ],
    };
}

function routeCards(ctx) {
    const { state } = ctx;
    const { bonded, loops } = settings(state);
    const list = read(state, 'routes').routes;
    const lock = bind(state, 'routes', 'routes.lock', value => value.lock);
    const opening = () => {
        const host = listBox();
        const draw = () => {
            const { mode, ask } = lock.now();
            const asked = (ask?.options ?? []).map((option, at) => lock.at(`ask.options.${at}`).text('label', `Answer for ${whose(state, option.route)}`, 140, LONG));
            host.replaceChildren(
                // The save moves the question between the scene and this card.
                lock.choose('mode', 'How a route opens', mode, pairs(['earned', 'Whoever is closest, if close enough'], ['chosen', 'Whoever the player asks']), next => { lock.set('mode', next); void state.flush().then(draw); }, SET),
                ...(mode === 'chosen'
                    ? [lock.at('ask').area('prompt', 'The question that settles the route', 160, { hint: 'It has to say: This choice decides whose story you follow.' }), ...asked]
                    : [shutter(ctx, 'what opens a route', () => [lock.pick('stage', 'The stage a bond must reach', STAGES)])]),
            );
        };
        draw();
        return host;
    };
    return [
        ...bonded.map(npc => bondCard(ctx, npc)),
        ...(bonded.length ? [whole(ctx, 'bonds', 'The bonds', 'Each person above has a card.')] : []),
        {
            id: 'routes', label: 'The route choice', parts: ['routes'], none: LAY,
            slice: values => values.routes?.routes,
            sum: () => list.map(route => routeName(state, route)).join(', '),
            body: () => (list.length ? [
                opening(),
                ...list.map((route, at) => bind(state, 'routes', `routes.${route.id}`, value => value.routes[at]).text('title', `Name of the story: ${routeName(state, route)}`, 60, { hint: 'Optional.' })),
            ] : [note(LAY)]),
        },
        ...(loops ? [{
            id: 'loops', label: 'What a new telling remembers', parts: ['loops'], none: 'Nothing opens later.',
            slice: values => values.loops,
            sum: () => (Object.keys(read(state, 'loops').opens).length ? 'Some routes open later' : ''),
            body: () => [shutter(ctx, 'what opens a route', () => list.filter(route => route.npc !== 'solo').map(route => choice(
                `loops.opens.${route.id}`, `${routeName(state, route)} opens after`, read(state, 'loops').opens[route.id]?.[0],
                list.filter(other => other.id !== route.id).map(other => ({ id: other.id, label: routeName(state, other) })),
                id => edit(state, 'loops', value => { if (id) value.opens[route.id] = [id]; else delete value.opens[route.id]; }), { none: 'Open from the start' },
            )))],
        }] : []),
    ];
}

// ---------------------------------------------------------------- World and Story

function actionFields(ctx, part, name, find) {
    const one = bind(ctx.state, part, name, find);
    return [
        one.pick('skill', 'Skill', SKILLS),
        one.text('text', 'What the player does', 140, LONG),
        ahead(ctx.state) ? drawer('What each result says', () => one.results(ctx, `${name}.results`)) : null,
    ];
}

const action = value => (typeof value === 'object' && value ? value : { skill: 'notice', text: value || '' });

/** Drawn again when what the game needs changes: a new genre or length can do that while a card is open. */
function live(state, needs, draw) {
    const host = listBox();
    let drawn = needs();
    host.replaceChildren(...draw(drawn));
    const stop = state.subscribe(() => {
        if (!host.isConnected) return stop();
        if (needs() !== drawn) host.replaceChildren(...draw(drawn = needs()));
    });
    return host;
}

function actionRows(ctx, at) {
    const { state } = ctx;
    return live(state, () => state.answer?.slots?.places[at] ?? 0, needs => {
        /** The place's actions, with a blank row for each one still to write. */
        const whole = places => {
            const place = pad(places, at + 1, () => ({ about: '', actions: [] }))[at];
            return (place.actions = pad((place.actions ?? []).map(action), needs, () => ({ key: fresh('action'), ...action('') })));
        };
        return [
            needs ? note(needs === 1 ? 'This place takes one action.' : `This place takes ${needs} actions.`) : null,
            // Rows a former genre needed stay until they are taken out by hand.
            rows({
                label: 'Action', min: needs,
                list: () => whole(read(state, 'places')),
                change: work => edit(state, 'places', value => { work(whole(value)); }),
                body: (_action, row) => actionFields(ctx, 'places', `places.${at}.${row}`, value => whole(value)[row]),
            }),
        ].filter(Boolean);
    });
}

function placesBody(ctx) {
    const { state } = ctx;
    const first = live(state, () => Boolean(state.answer?.slots), known => (known ? [] : [note('Choose a genre and a length on the Premise tab first. They decide how many actions each place takes.')]));
    return [first, ...Array.from({ length: 6 }, (_, at) => box(`Place ${at + 1}`, [
        textField({ name: `core.places.${at}`, label: 'Name', value: state.value('core')?.places?.[at] ?? '', max: 48, onInput: text => {
            const core = { digest: '', acts: [], ...state.value('core') };
            const names = pad([...(core.places ?? [])], at + 1, () => '');
            names[at] = text;
            state.editPart('core', { ...core, places: names });
        } }).element,
        actionRows(ctx, at),
    ]))];
}

function factsBody({ state }) {
    return [note('Things the player can learn. Lines, answers and hearings give them, and a hearing is broken with them.'), rows({
        label: 'Fact', add: 'Add a fact', max: 40, list: () => read(state, 'facts'), change: work => edit(state, 'facts', work),
        blank: () => ({ id: fresh('fact'), text: '' }),
        body: (fact, at) => [textField({ name: `facts.${at}`, label: 'Fact', value: typeof fact === 'string' ? fact : fact.text, max: 200, area: true, onInput: text => edit(state, 'facts', list => {
            list[at] = typeof list[at] === 'string' ? text : { ...list[at], text };
        }) }).element],
    })];
}

/** The forms an ending's condition can take here. Any other one is kept as it came. */
function endingRule(ctx, at) {
    const { state } = ctx;
    const one = bind(state, 'endings', `endings.${at}`, value => value[at]);
    const host = listBox();
    const redraw = () => {
        const now = rulesOf(one.now().when);
        const route = now.find(entry => 'route' in entry)?.route;
        const extra = now.filter(entry => !('route' in entry));
        const other = extra[0];
        const kind = !extra.length ? 'always' : extra.length > 1 ? 'kept' : other.stage === true && other.op === '>=' ? 'stage' : typeof other.chose === 'string' ? 'chose' : 'kept';
        const save = rule => {
            const list = [...(route ? [{ route }] : []), ...(rule ? [rule] : [])];
            one.change(entry => {
                if (!list.length) delete entry.when;
                else entry.when = list.length > 1 ? { all: list } : list[0];
            });
            redraw();
        };
        const asked = scenesOf(state).filter(scene => !route || scene.route === route || scene.route === 'common').flatMap(scene => (scene.decisions ?? [])
            .flatMap(decision => decision.options.map(option => ({ id: `${decision.id}:${option.id}`, label: `${scene.title || scene.id}: ${option.label || option.id}` }))));
        const npc = other?.npc ?? routeOf(state, route)?.npc;
        const kinds = pairs(['always', 'No other ending of this route was reached'], ...(npc && npc !== 'solo' ? [['stage', 'The bond is close enough']] : []), ['chose', 'The player gave a certain answer'], ...(kind === 'kept' ? [['kept', 'A condition of its own']] : []));
        host.replaceChildren(...[
            one.choose('rule', 'Reached when', kind, kinds, value => {
                if (value === 'kept') return;
                save(value === 'stage' ? { stage: true, npc, op: '>=', value: 'close' } : value === 'chose' ? { chose: asked[0]?.id ?? '' } : null);
            }, SET),
            kind === 'stage' ? one.choose('stage', 'Stage', other.value, STAGES, value => save({ ...other, value }), SET) : null,
            kind === 'chose' ? one.choose('chose', 'Answer', other.chose, asked, chose => save({ chose }), SET) : null,
            kind === 'kept' ? note('This condition stays as it is until you choose another.') : null,
        ].filter(Boolean));
    };
    redraw();
    return host;
}

function endingsBody(ctx) {
    const { state } = ctx;
    if (!read(state, 'endings').length) return [note('Lay out the chapters on the Scenes tab first. Every route then gets its endings here.')];
    return [rows({
        label: 'Ending', fixed: true, list: () => read(state, 'endings'), change: work => edit(state, 'endings', work),
        title: (ending, at) => [`Ending ${at + 1}`, whose(state, rulesOf(ending.when).find(entry => entry.route)?.route)].filter(Boolean).join(' · '),
        body: (_, at) => {
            const one = bind(state, 'endings', `endings.${at}`, value => value[at]);
            return [
                one.text('title', 'Title', 60),
                linesField({ name: `endings.${at}.epilogue`, label: 'How it ends (one paragraph per line)', value: one.now().epilogueFacts?.length ? one.now().epilogueFacts : [one.now().epilogue].filter(Boolean), max: 3, each: 200, rows: 4, onInput: lines => one.set('epilogueFacts', lines) }).element,
                one.pick('class', 'What kind of ending', CLASSES),
                shutter(ctx, 'when this ending is reached', () => [endingRule(ctx, at)]),
            ];
        },
    })];
}

function changed(id, ctx, specs) {
    const { state } = ctx;
    const { systems, script } = settings(state);
    const swap = {
        places: { body: () => placesBody(ctx) },
        facts: { sum: values => (values.facts ?? []).map(fact => fact?.text ?? fact).join(' '), body: () => factsBody(ctx) },
        puzzles: { label: 'Leads' },
        loot: { body: () => [
            live(state, () => state.answer?.slots?.loot ?? 0, needs => [note(needs ? `This story takes ${needs} items.` : 'Choose a genre and a length on the Premise tab first. They decide how many items the story takes.')]),
            field(state, ['l', 'loot', [], 'Item names (one per line)', 24, { each: 40, rows: 6 }]),
        ] },
        finale: {
            sum: values => (values.finale ?? []).map(entry => entry?.text ?? entry).join(', '),
            body: () => Array.from({ length: 5 }, (_, at) => box(`Final action ${at + 1}`,
                actionFields(ctx, 'finale', `finale.${at}`, value => {
                    pad(value, at + 1, () => '');
                    return (value[at] = action(value[at]));
                }))),
        },
        endings: { prepare: () => state.flush(), body: () => endingsBody(ctx) },
        opening: { body: () => [
            field(state, ['a', 'opening', ['direction'], 'How the story opens', 2000, { rows: 5, hint: script === 'ahead' ? 'Where it starts, who is there, the mood. Guides a sample scene.' : 'Where it starts, who is there, the mood. Guides the opening and a sample scene.' }]),
            field(state, ['a', 'opening', ['pinned', 'text'], 'Keep this opening (optional)', 8000, { rows: 6, hint: script === 'ahead' ? 'Guides the voice of talks, testimonies and the written script.' : 'Used as the opening as you play, and guides talks and testimonies.' }]),
        ] },
    };
    const hidden = { ally: true, levels: !systems.levels, encounters: !systems.fights, calamities: !systems.calamities };
    return [
        ...specs.filter(spec => !hidden[spec.id]).map(spec => ({ ...spec, ...swap[spec.id] })),
        ...(id === 'story' && script === 'ahead' ? [{
            id: 'early', label: 'When the story stops early', parts: [], uses: ['script'], chip: () => state.chip('script'), none: 'Nothing written yet.',
            slice: values => values.script?.earlyEndings,
            sum: () => Object.values(read(state, 'script').earlyEndings).map(entry => entry.title).filter(Boolean).join(', '),
            body: () => scripted(m => m.earlyEndings(ctx)),
        }] : []),
    ];
}

/** A part whose words stand on other cards: here a model writes or changes it as a whole. */
const whole = ({ state }, part, label, sum) => ({ id: part, label, parts: [part], none: 'Nothing written yet.', sum: () => (state.chip(part) === 'empty' ? '' : sum) });

function sceneTab(ctx) {
    const [layout, ...scenes] = sceneCards(ctx);
    return [
        layout,
        whole(ctx, 'talks', 'What people say', 'The lines stand in the scenes below.'),
        ...(settings(ctx.state).script === 'ahead' ? [whole(ctx, 'script', 'The script', 'Each scene below holds its own.')] : []),
        ...scenes,
    ];
}

const OWN = { scenes: sceneTab, puzzles: puzzleCards, routes: routeCards };

export function renderTab(id, ctx) {
    const sealed = ctx.state.build.sealed === true;
    const view = renderCards(id, ctx, specs => (OWN[id] ? (sealed ? [] : OWN[id](ctx)) : changed(id, ctx, specs)));
    if (sealed || ctx.simple?.() || (!OWN[id] && id !== 'story')) return view;
    const all = checkField({ name: 'spoilers', label: 'Show spoilers', checked: ctx.spoilers === true, onChange: on => {
        ctx.spoilers = on;
        for (const node of view.element.querySelectorAll('.bk-bld-shutter')) node.open = on;
    } });
    return { ...view, element: h('div', { class: 'bk-bld-tab-body' }, [all.element, view.element]) };
}
