// The tabs only a kamige has (Scenes, Puzzles, Routes) and its own fields on World and Story.
// The cards themselves are the Maker's; this file says what stands on them.

import { button, h, sectionTitle } from '../ui.js';
import { buildPath } from './api-builder.js';
import { checkField, linesField, textField } from './fields.js';
import {
    SKILLS, STAGES, choice, drawer, edit, effectRows, factsOf, fresh, itemsOf, nameOf, pairs, people, places, read, resultFields, rows, scenesOf, settings, shutter,
} from './kamige-form.js';
import { note, renderTab as renderCards } from './parts.js';

const KINDS = { 'free-time': 'Free time', 'route-lock': 'The route choice', testimony: 'A hearing', finale: 'The finale' };
const TAGS = pairs(...['honest', 'teasing', 'protective', 'blunt', 'playful', 'gentle', 'patient', 'bold', 'practical', 'curious', 'flattering', 'generous', 'humble', 'loyal',
    'independent', 'secretive', 'reckless', 'careful', 'formal', 'romantic', 'sarcastic', 'forgiving', 'stubborn', 'pushy'].map(tag => [tag, tag[0].toUpperCase() + tag.slice(1)]));
const CLASSES = pairs(['triumph', 'Triumph'], ['victory', 'Victory'], ['pyrrhic', 'Pyrrhic victory'], ['defeat', 'Defeat'], ['death', 'Death']);
const PATTERNS = pairs(['lie', 'The lie'], ['slip', 'The slip'], ['timeline', 'The timeline'], ['missing', 'The missing thing'], ['impossible', 'The impossible witness']);
const TALKS = pairs(['ask', 'Ask'], ['tell', 'Tell'], ['banter', 'Banter']);

/** The mark of one card among several of a part: the part's own, once the card holds something. */
function mark(state, part, empty) {
    const chip = state.chip(part);
    return empty ? 'empty' : chip === 'empty' ? 'edited' : chip;
}

/** Fields of one entry: `find` gives it inside its part, so a field always changes what is there now. */
function bind(state, part, name, find) {
    const now = () => find(read(state, part)) ?? {};
    const change = work => edit(state, part, value => { const entry = find(value); if (entry) work(entry); });
    const set = (key, value) => change(entry => { entry[key] = value; });
    const text = (key, label, max, extra = {}) => textField({ name: `${name}.${key}`, label, value: now()[key] ?? '', max, onInput: value => set(key, value), ...extra }).element;
    return {
        now, change, set, text,
        area: (key, label, max, extra) => text(key, label, max, { area: true, ...extra }),
        pick: (key, label, options, extra) => choice(`${name}.${key}`, label, now()[key], options, value => set(key, value || null), extra),
        lines: (key, label, max, each, extra) => linesField({ name: `${name}.${key}`, label, value: now()[key] ?? [], max, each, rows: 3, onInput: value => set(key, value), ...extra }).element,
        effects: (key, extra) => effectRows({ state }, { name: `${name}.${key}`, list: () => now()[key] ?? [], change: work => change(entry => work(entry[key] ??= [])), ...extra }),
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
    const limit = () => { for (const box of boxes) box.control.disabled = !chosen().includes(box.id) && chosen().length >= max; };
    limit();
    return h('div', { class: 'bk-bld-item', role: 'group', 'aria-label': label }, [h('span', { class: 'bk-bld-item-title', text: label }), ...boxes.map(box => box.element)]);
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
            const lay = button('Lay out the chapters', { iconName: 'fa-list-ol', className: 'bk-bld-lay', onclick: async () => {
                lay.disabled = true;
                said.textContent = '';
                try {
                    await state.flush();
                    const answer = await ctx.api.call('POST', buildPath(state.id, '/frame'), { revision: state.build.revision });
                    state.adopt(answer.build);
                    await ctx.select('scenes');
                } catch (error) {
                    said.textContent = error?.message || 'The chapters could not be laid out. Try again.';
                    lay.disabled = false;
                }
            } });
            const clear = button('Clear the chapters', { iconName: 'fa-trash-can', className: 'bk-bld-clear', onclick: () => {
                if (!sure) {
                    sure = true;
                    clear.lastChild.textContent = 'Clear them for good';
                    said.textContent = 'This empties every scene, line, route, ending and script of this kamige.';
                    return;
                }
                state.editPart('scenes', { scenes: [], flags: [] });
                state.editPart('talks', {});
                state.editPart('script', {});
                state.editPart('routes', {});
                state.editPart('endings', []);
                void ctx.select('scenes');
            } });
            return laid()
                ? [note('The order of the scenes, who has a route and what an answer is worth are laid out. Open each scene below and write its words.'), clear, said]
                : [note('The game lays out the scenes of all three chapters from the length, the places and the people you chose, and leaves every word to you. No model is asked.'), lay, said];
        },
    };
}

function answers(ctx, scene, at) {
    const { state } = ctx;
    const find = value => value.scenes.find(entry => entry.id === scene.id)?.decisions[at];
    const decision = bind(state, 'scenes', `scenes.${scene.id}.${at}`, find);
    return [
        decision.text('prompt', 'What it asks', 160),
        rows({
            label: 'Answer', add: 'Add an answer', min: 2, max: 4, fixed: scene.kind === 'route-lock',
            list: () => decision.now().options ?? [],
            change: work => decision.change(entry => work(entry.options)),
            blank: list => ({ id: fresh('answer', list.map(option => option.id)), label: '', effects: [] }),
            title: option => (scene.kind === 'route-lock' ? nameOf(state, option.id) : ''),
            body: (option, row) => {
                const one = bind(state, 'scenes', `scenes.${scene.id}.${at}.${row}`, value => find(value)?.options[row]);
                return [
                    one.text('label', 'What the player can say or do', 140, { hint: 'At least 12 characters.' }),
                    drawer('What this answer changes', () => [one.effects('effects')]),
                ];
            },
        }),
    ];
}

function talkRows(ctx, id) {
    const { state } = ctx;
    const present = scenesOf(state).find(scene => scene.id === id)?.present ?? [];
    if (!present.length) return note('Choose who is there first.');
    const speakers = present.map(npc => ({ id: npc, label: nameOf(state, npc) }));
    const find = value => (value[id] ??= []);
    return rows({
        label: 'Line', add: 'Add a line', max: 6, list: () => read(state, 'talks')[id] ?? [], change: work => edit(state, 'talks', value => work(find(value))),
        blank: () => ({ id: fresh(`${id}-line`, Object.values(read(state, 'talks')).flat().map(line => line.id)), npc: present[0], kind: 'ask', label: '', gist: '', effects: [] }),
        body: (line, at) => {
            const one = bind(state, 'talks', `talks.${id}.${at}`, value => find(value)[at]);
            const needed = () => scenesOf(state).find(scene => scene.id === id)?.required ?? [];
            return [
                h('div', { class: 'bk-scn-row' }, [one.pick('npc', 'With whom', speakers, { none: '' }), one.pick('kind', 'How', TALKS, { none: '' })]),
                one.text('label', 'What the player presses', 140, { hint: 'At least 12 characters.' }),
                one.area('gist', 'What they answer, in short', 300),
                checkField({ name: `talks.${id}.${at}.needed`, label: 'The scene waits until this was heard', checked: needed().includes(line.id), onChange: on => edit(state, 'scenes', value => {
                    const scene = value.scenes.find(entry => entry.id === id);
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
    const find = value => value.scenes.find(entry => entry.id === id);
    const one = bind(state, 'scenes', `scenes.${id}`, find);
    const route = read(state, 'routes').routes.find(entry => entry.id === scene.route);
    const whose = route ? routeName(state, route) : '';
    return {
        id, label: [`Chapter ${scene.act}, scene ${n}`, KINDS[scene.kind], whose].filter(Boolean).join(' · '), parts: [], uses: ['scenes', 'talks', 'script'],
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
                one.pick('place', 'Place', places(state)),
                ticks(`scenes.${id}.present`, 'Who is there (up to three)', people(state), () => one.now().present ?? [], 3, list => one.set('present', list)),
                ...decisions.flatMap((_, at) => [
                    h('div', { class: 'bk-bld-item-head' }, [sectionTitle(decisions.length > 1 ? `Question ${at + 1}` : 'Question'), asks ? button('Remove', {
                        iconName: 'fa-trash-can', className: 'bk-bld-remove', 'aria-label': `Remove question ${at + 1}`,
                        onclick: () => { one.change(entry => entry.decisions.splice(at, 1)); redraw(); },
                    }) : null]),
                    ...answers(ctx, scene, at),
                ]),
                asks && decisions.length < 2 ? button('Add a question', { iconName: 'fa-plus', className: 'bk-bld-add', onclick: () => {
                    one.change(entry => (entry.decisions ??= []).push({
                        id: fresh(`${id}-question`, entry.decisions.map(decision => decision.id)), prompt: '', options: [1, 2].map(row => ({ id: `answer-${row}`, label: '', effects: [] })),
                    }));
                    redraw();
                } }) : null,
                scene.kind === 'finale' ? note('The five final actions stand on the Story tab.') : drawer('Lines to talk about', () => [talkRows(ctx, id)]),
                here.length && scene.kind !== 'finale' ? drawer('Things to do here', () => [ticks(`scenes.${id}.checked`, 'Actions that roll dice (up to two)', here, () => one.now().checked ?? [], 2, list => one.set('checked', list))]) : null,
                one.now().when ? shutter(ctx, 'when this scene happens', () => [note('This scene has a condition. It stays as it is.')]) : null,
                settings(state).script === 'ahead' ? drawer('Script', () => {
                    const host = h('div', { class: 'bk-bld-list' }, [note('Opening the script.')]);
                    import('./kamige-script.js').then(m => host.replaceChildren(...m.sceneScript(ctx, id)), () => host.replaceChildren(note('The script did not load. Close it and open it again.')));
                    return [host];
                }) : null,
            ].filter(Boolean);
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
    ...factsOf(state).map(fact => ({ id: `fact|${fact.id}`, label: `Fact: ${fact.label}` })),
    ...itemsOf(state).map(item => ({ id: `item|${item.id}`, label: `Item: ${item.label}` })),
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
        scene = value.scenes.find(entry => entry.id === sceneId);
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
    const find = value => value.testimonies.find(entry => entry.id === id);
    const one = bind(state, 'testimonies', `testimonies.${id}`, find);
    const at = path => bind(state, 'testimonies', `testimonies.${id}.${path}`, value => path.split('.').reduce((node, key) => (node[key] ??= {}), find(value)));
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
            const skill = at('routes.skill');
            const costly = at('routes.costly');
            return [
                one.text('title', 'Title', 60),
                h('div', { class: 'bk-scn-row' }, [
                    choice(`testimonies.${id}.scene`, 'Scene', one.now().scene, sceneOptions(state, ['story', 'testimony', 'finale']), scene => { one.set('scene', scene); place(); }),
                    choice(`testimonies.${id}.npc`, 'Who testifies', one.now().npc, people(state), npc => { one.set('npc', npc); place(); }),
                    one.pick('pattern', 'What is wrong with it', PATTERNS),
                ]),
                sectionTitle('Statements'),
                rows({
                    label: 'Statement', add: 'Add a statement', min: 3, max: 6, list: () => one.now().statements ?? [], change: work => one.change(entry => work(entry.statements)),
                    blank: list => ({ id: fresh('statement', list.map(entry => entry.id)), text: '', press: { gist: '' } }),
                    body: (_, row) => {
                        const line = bind(state, 'testimonies', `testimonies.${id}.statements.${row}`, value => find(value).statements[row]);
                        return [line.area('text', 'What they claim', 200), bind(state, 'testimonies', `testimonies.${id}.statements.${row}.press`, value => (find(value).statements[row].press ??= {})).area('gist', 'What they add when pressed', 280)];
                    },
                }),
                shutter(ctx, 'the false statement and what breaks it', () => [rows({
                    label: 'Contradiction', add: 'Add a contradiction', min: 1, max: 3, list: () => one.now().contradictions ?? [], change: work => one.change(entry => work(entry.contradictions)),
                    blank: () => ({ statement: one.now().statements[0]?.id, evidence: {}, effects: [], next: 'solved', reveal: '', hints: [] }),
                    body: (_, row) => {
                        const entry = bind(state, 'testimonies', `testimonies.${id}.contradictions.${row}`, value => find(value).contradictions[row]);
                        return [
                            entry.pick('statement', 'The false statement', statements(), { none: '' }),
                            choice(`testimonies.${id}.contradictions.${row}.evidence`, 'What breaks it', keyOf(entry.now().evidence), evidence(state), key => entry.set('evidence', valueOf(key))),
                            entry.area('reveal', 'What comes out', 280),
                            entry.lines('hints', 'Three hints, from vague to plain (one per line)', 3, 200),
                            entry.pick('next', 'Then', [{ id: 'solved', label: 'The hearing is won' }, ...statements()], { none: '' }),
                        ];
                    },
                })]),
                sectionTitle('Press hard'),
                skill.text('text', 'What the player does', 140, { hint: 'At least 12 characters.' }),
                choice(`testimonies.${id}.skill`, 'Skill', skill.now().skills?.[0], SKILLS, value => skill.set('skills', [value]), { none: '' }),
                ...(settings(state).script === 'ahead' ? resultFields(`testimonies.${id}.results`, skill.now().results, (key, text) => skill.change(entry => { (entry.results ??= {})[key] = text; }), textField) : []),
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
    const one = bind(state, 'testimonies', `deductions.${id}`, value => value.deductions.find(entry => entry.id === id));
    return {
        id, label: 'Question to work out', parts: [], uses: ['testimonies'], prepare: () => state.flush(),
        chip: () => mark(state, 'testimonies', isBlank(one.now().question) || !keyOf(one.now().answer)),
        sum: () => one.now().question,
        body: () => [
            choice(`deductions.${id}.scene`, 'Scene', one.now().scene, sceneOptions(state, ['story']), scene => { one.set('scene', scene); moveTo(state, 'deduction', id, scene); }),
            one.area('question', 'Question', 160),
            shutter(ctx, 'the answer', () => [
                choice(`deductions.${id}.answer`, 'Answer', keyOf(one.now().answer), evidence(state, true), key => one.set('answer', valueOf(key))),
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
    return button(label, { iconName: 'fa-trash-can', className: 'bk-bld-remove', onclick: () => {
        moveTo(ctx.state, key, id, null);
        edit(ctx.state, 'testimonies', value => { value[list] = value[list].filter(entry => entry.id !== id); });
        void ctx.select('puzzles');
    } });
}

function puzzleCards(ctx) {
    const { state } = ctx;
    const { testimonies, deductions } = read(state, 'testimonies');
    const add = (list, prefix, entry) => {
        const id = fresh(prefix, [...testimonies, ...deductions].map(other => other.id));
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
                button('Add a testimony', { iconName: 'fa-plus', className: 'bk-bld-add', dataset: { bkBldAdd: 'testimony' }, onclick: () => add('testimonies', 'hearing', {
                    title: '', statements: [1, 2, 3].map(n => ({ id: `statement-${n}`, text: '', press: { gist: '' } })),
                    contradictions: [{ statement: 'statement-1', evidence: {}, effects: [], next: 'solved', reveal: '', hints: [] }],
                    routes: { skill: { text: '', skills: ['persuade'], band: 'easy', risk: 'low', stakes: ['nerve'] }, costly: { text: '', says: '', effects: [] } }, rewards: [],
                }) }),
                button('Add a question', { iconName: 'fa-plus', className: 'bk-bld-add', dataset: { bkBldAdd: 'question' }, onclick: () => add('deductions', 'question', { question: '', answer: {}, effects: [], hints: [], reveal: '', missed: '' }) }),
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
    const tags = (key, label) => h('div', { class: 'bk-bld-item', role: 'group', 'aria-label': label }, [
        h('span', { class: 'bk-bld-item-title', text: label }),
        h('div', { class: 'bk-scn-row' }, [0, 1, 2, 3].map(at => choice(`bonds.${npc}.${key}.${at}`, `Approach ${at + 1}`, one.now()[key]?.[at], TAGS, value => one.change(entry => {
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
            h('div', { class: 'bk-scn-row' }, [
                textField({ name: `bonds.${npc}.age`, label: 'Age', value: String(one.now().age ?? ''), max: 3, onInput: text => one.change(entry => { if (Number(text)) entry.age = Number(text); else delete entry.age; }) }).element,
                one.text('pronouns', 'Pronouns', 40),
            ]),
            one.area('hook', 'Who they are to you', 200),
            tags('likes', 'What brings them closer'),
            tags('dislikes', 'What pushes them away'),
            shutter(ctx, 'heart events', () => [
                note('A heart event happens once, when the bond first reaches its stage.'),
                rows({
                    label: 'Heart event', add: 'Add a heart event', max: 3, list: () => one.now().events ?? [], change: work => one.change(entry => work(entry.events ??= [])),
                    blank: () => ({
                        id: fresh(`${npc.slice(0, 40)}-heart`, Object.values(read(state, 'bonds').people).flatMap(person => person.events ?? []).map(event => event.id)),
                        atStage: 'familiar', title: '', goal: '', effects: [...worth('closeness'), ...worth('safety')],
                    }),
                    body: (event, at) => {
                        const entry = bind(state, 'bonds', `bonds.${npc}.events.${at}`, value => value.people[npc]?.events?.[at]);
                        return [
                            entry.text('title', 'Title', 60),
                            entry.area('goal', 'What happens', 200),
                            entry.pick('atStage', 'Stage', STAGES, { none: '' }),
                            settings(state).script === 'ahead' ? drawer('Script', () => {
                                const host = h('div', { class: 'bk-bld-list' }, [note('Opening the script.')]);
                                import('./kamige-script.js').then(m => host.replaceChildren(m.heartScript(ctx, event.id, npc)), () => host.replaceChildren(note('The script did not load. Close it and open it again.')));
                                return [host];
                            }) : null,
                        ].filter(Boolean);
                    },
                }),
            ]),
        ],
    };
}

const routeName = (state, route) => (route.npc === 'solo' ? 'Your own way' : nameOf(state, route.npc));

function routeCards(ctx) {
    const { state } = ctx;
    const { bonded, loops } = settings(state);
    const list = read(state, 'routes').routes;
    const lock = bind(state, 'routes', 'routes.lock', value => value.lock);
    return [
        ...bonded.map(npc => bondCard(ctx, npc)),
        {
            id: 'routes', label: 'The route choice', parts: ['routes'], none: 'Lay out the chapters on the Scenes tab first.',
            slice: values => values.routes?.routes,
            sum: () => list.map(route => routeName(state, route)).join(', '),
            body: () => (list.length ? [
                lock.pick('mode', 'How a route opens', pairs(['earned', 'Whoever is closest enough'], ['chosen', 'Whoever the player asks']), { none: '' }),
                lock.pick('stage', 'The stage a bond must reach', STAGES, { none: '' }),
                ...list.map((route, at) => bind(state, 'routes', `routes.${route.id}`, value => value.routes[at]).text('title', `Name of the story: ${routeName(state, route)}`, 60, { hint: 'Optional.' })),
            ] : [note('Lay out the chapters on the Scenes tab first.')]),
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

function actionFields(ctx, part, name, find, { results = false } = {}) {
    const one = bind(ctx.state, part, name, find);
    return [
        choice(`${name}.skill`, 'Skill', one.now().skill, SKILLS, value => one.set('skill', value), { none: '' }),
        one.text('text', 'What the player does', 140, { hint: 'At least 12 characters.' }),
        results && settings(ctx.state).script === 'ahead'
            ? drawer('What each result says', () => resultFields(`${name}.results`, one.now().results, (key, text) => one.change(entry => { (entry.results ??= {})[key] = text; }), textField)) : null,
    ].filter(Boolean);
}

const action = value => (typeof value === 'object' && value ? value : { skill: 'notice', text: value || '' });

/** Drawn again when what the game needs changes: a new genre or length can do that while a card is open. */
function live(state, needs, draw) {
    const host = h('div', { class: 'bk-bld-list' });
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
            while (places.length <= at) places.push({ about: '', actions: [] });
            const actions = (places[at].actions ?? []).map(action);
            while (actions.length < needs) actions.push(action(''));
            return (places[at].actions = actions);
        };
        return [
            needs ? note(needs === 1 ? 'This place takes one action.' : `This place takes ${needs} actions.`) : null,
            // Rows a former genre needed stay until they are taken out by hand.
            rows({
                label: 'Action', min: needs,
                list: () => whole(structuredClone(read(state, 'places'))),
                change: work => edit(state, 'places', value => { work(whole(value)); }),
                body: (_action, row) => actionFields(ctx, 'places', `places.${at}.${row}`, value => whole(value)[row], { results: true }),
            }),
        ].filter(Boolean);
    });
}

function placesBody(ctx) {
    const { state } = ctx;
    const first = live(state, () => Boolean(state.answer?.slots), known => (known ? [] : [note('Choose a genre and a length on the Premise tab first. They decide how many actions each place takes.')]));
    return [first, ...Array.from({ length: 6 }, (_, at) => h('div', { class: 'bk-bld-item', role: 'group', 'aria-label': `Place ${at + 1}` }, [
        h('span', { class: 'bk-bld-item-title', text: `Place ${at + 1}` }),
        textField({ name: `core.places.${at}`, label: 'Name', value: state.value('core')?.places?.[at] ?? '', max: 48, onInput: text => {
            const core = { digest: '', acts: [], ...state.value('core') };
            const names = Array.from({ length: Math.max(at + 1, core.places?.length ?? 0) }, (__, n) => core.places?.[n] ?? '');
            names[at] = text;
            state.editPart('core', { ...core, places: names });
        } }).element,
        actionRows(ctx, at),
    ]))];
}

function factsBody({ state }) {
    return [note('Things the player can learn. Lines, answers and hearings give them, and a hearing is broken with them.'), rows({
        label: 'Fact', add: 'Add a fact', max: 40, list: () => read(state, 'facts'), change: work => edit(state, 'facts', work),
        blank: list => ({ id: fresh('fact', list.map(fact => fact?.id)), text: '' }),
        body: (fact, at) => [textField({ name: `facts.${at}`, label: 'Fact', value: typeof fact === 'string' ? fact : fact.text, max: 200, area: true, onInput: text => edit(state, 'facts', list => {
            list[at] = typeof list[at] === 'string' ? text : { ...list[at], text };
        }) }).element],
    })];
}

/** The forms an ending's condition can take here. Any other one is kept as it came. */
function endingRule(ctx, at) {
    const { state } = ctx;
    const one = bind(state, 'endings', `endings.${at}`, value => value[at]);
    const parts = when => (when?.all ?? (when ? [when] : []));
    const host = h('div', { class: 'bk-bld-list' });
    const redraw = () => {
        const now = parts(one.now().when);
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
        const led = read(state, 'routes').routes.find(entry => entry.id === route)?.npc;
        const npc = other?.npc ?? led;
        const kinds = pairs(['always', 'No other ending of this route was reached'], ...(npc && npc !== 'solo' ? [['stage', 'The bond is close enough']] : []), ['chose', 'The player gave a certain answer'], ...(kind === 'kept' ? [['kept', 'A condition of its own']] : []));
        host.replaceChildren(...[
            choice(`endings.${at}.rule`, 'Reached when', kind, kinds, value => {
                if (value === 'kept') return;
                save(value === 'stage' ? { stage: true, npc, op: '>=', value: 'close' } : value === 'chose' ? { chose: asked[0]?.id ?? '' } : null);
            }, { none: '' }),
            kind === 'stage' ? choice(`endings.${at}.stage`, 'Stage', other.value, STAGES, value => save({ ...other, value }), { none: '' }) : null,
            kind === 'chose' ? choice(`endings.${at}.chose`, 'Answer', other.chose, asked, chose => save({ chose }), { none: '' }) : null,
            kind === 'kept' ? note('This condition stays as it is until you choose another.') : null,
        ].filter(Boolean));
    };
    redraw();
    return host;
}

function endingsBody(ctx) {
    const { state } = ctx;
    const whose = ending => {
        const id = (ending.when?.all ?? [ending.when]).find(entry => entry?.route)?.route;
        const route = read(state, 'routes').routes.find(entry => entry.id === id);
        return route ? routeName(state, route) : '';
    };
    if (!read(state, 'endings').length) return [note('Lay out the chapters on the Scenes tab first. Every route then gets its endings here.')];
    return [rows({
        label: 'Ending', fixed: true, list: () => read(state, 'endings'), change: work => edit(state, 'endings', work),
        title: (ending, at) => [`Ending ${at + 1}`, whose(ending)].filter(Boolean).join(' · '),
        body: (_, at) => {
            const one = bind(state, 'endings', `endings.${at}`, value => value[at]);
            return [
                one.text('title', 'Title', 60),
                linesField({ name: `endings.${at}.epilogue`, label: 'How it ends (one paragraph per line)', value: one.now().epilogueFacts?.length ? one.now().epilogueFacts : [one.now().epilogue].filter(Boolean), max: 3, each: 200, rows: 4, onInput: lines => one.set('epilogueFacts', lines) }).element,
                one.pick('class', 'What kind of ending', CLASSES, { none: '' }),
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
            linesField({ name: 'loot', label: 'Item names (one per line)', value: state.value('loot') ?? [], max: 24, each: 40, rows: 6, onInput: value => state.editPart('loot', value) }).element,
        ] },
        finale: {
            sum: values => (values.finale ?? []).map(entry => entry?.text ?? entry).join(', '),
            body: () => Array.from({ length: 5 }, (_, at) => h('div', { class: 'bk-bld-item', role: 'group', 'aria-label': `Final action ${at + 1}` }, [
                h('span', { class: 'bk-bld-item-title', text: `Final action ${at + 1}` }),
                ...actionFields(ctx, 'finale', `finale.${at}`, value => {
                    while (value.length <= at) value.push(action(''));
                    return (value[at] = action(value[at]));
                }, { results: true }),
            ])),
        },
        endings: { prepare: () => state.flush(), body: () => endingsBody(ctx) },
        opening: { body: () => [textField({ name: 'opening.direction', label: 'How the story opens', value: state.value('opening')?.direction ?? '', max: 2000, area: true, rows: 5, hint: 'Where it starts, who is there, the mood. It guides a story written as you play.', onInput: direction => state.editPart('opening', { ...state.value('opening'), direction }) }).element] },
    };
    const hidden = { ally: true, levels: !systems.levels, encounters: !systems.fights, calamities: !systems.calamities };
    return [
        ...specs.filter(spec => !hidden[spec.id]).map(spec => ({ ...spec, ...swap[spec.id] })),
        ...(id === 'story' && script === 'ahead' ? [{
            id: 'early', label: 'When the story stops early', parts: ['script'], none: 'Nothing written yet.',
            slice: values => values.script?.earlyEndings,
            sum: () => Object.values(read(state, 'script').earlyEndings).map(entry => entry.title).filter(Boolean).join(', '),
            body: () => {
                const host = h('div', { class: 'bk-bld-list' }, [note('Opening the script.')]);
                import('./kamige-script.js').then(m => host.replaceChildren(...m.earlyEndings(ctx)), () => host.replaceChildren(note('The script did not load. Close it and open it again.')));
                return [host];
            },
        }] : []),
    ];
}

const OWN = { scenes: sceneCards, puzzles: puzzleCards, routes: routeCards };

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
