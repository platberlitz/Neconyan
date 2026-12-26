// The Brief's choices only a kamige has: what it is about, how its script is written, its
// meters, who can be bonded with, and whether one telling remembers another.

import { h, sectionTitle } from '../ui.js';
import { checkField, note, textField } from './fields.js';
import { SET, choice, drawer, people, read, setBrief, settings, side } from './kamige-form.js';
import { fresh, pairs, rows } from './parts.js';

const FOCUS = pairs(['mystery', 'Mystery'], ['romance', 'Romance'], ['both', 'Mystery and romance']);
const SCRIPT = pairs(['live', 'Written as you play'], ['ahead', 'Written ahead']);
export const ICONS = pairs(['heart', 'Heart'], ['shield', 'Shield'], ['eye', 'Eye'], ['star', 'Star'], ['flame', 'Flame'], ['moon', 'Moon'], ['leaf', 'Leaf'], ['key', 'Key'], ['bell', 'Bell'], ['crown', 'Crown'], ['drop', 'Drop'], ['paw', 'Paw']);
const MEANING = pairs(['closeness', 'Closeness'], ['safety', 'Safety'], ['free', 'Free']);
const SYSTEMS = pairs(['fights', 'Fights'], ['trading', 'Trading'], ['calamities', 'Complication cards'], ['levels', 'Levelling']);

export function kamigeBrief(ctx, live) {
    const { state } = ctx;
    const host = h('div', { class: 'bk-bld-section bk-bld-kamige' });
    const check = (name, label, checked, onChange, disabled = false) => {
        const field = checkField({ name, label, checked, onChange });
        field.control.disabled = disabled;
        return field.element;
    };

    // Bonds decide which meters there are, and the account answers with them.
    const turn = patch => {
        setBrief(state, patch);
        draw();
        void state.flush().then(draw);
    };

    function meters(simple) {
        const change = work => {
            const { meters: list } = settings(state);
            work(list);
            setBrief(state, { meters: list });
        };
        return rows({
            label: 'Meter', add: 'Add a meter', max: simple ? Math.max(2, settings(state).meters.length) : 4, change, list: () => settings(state).meters,
            blank: () => ({ id: fresh('meter'), name: '', icon: 'star', scope: 'story' }),
            body: (meter, at, draw) => [
                textField({ name: `meters.${at}.name`, label: 'Name', value: meter.name, max: 12, onInput: name => change(list => { list[at].name = name; }) }).element,
                side(
                    choice(`meters.${at}.icon`, 'Icon', meter.icon, ICONS, icon => change(list => { list[at].icon = icon; }), SET),
                    choice(`meters.${at}.role`, 'What it means', meter.role ?? 'free', MEANING, role => {
                        // Closeness and Safety each belong to a person, and there is one of each at most.
                        change(list => {
                            for (const other of list) if (other === list[at] || other.role === role) { delete other.role; other.scope = 'story'; }
                            if (role !== 'free') Object.assign(list[at], { role, scope: 'person' });
                        });
                        draw(at);
                    }, SET),
                ),
            ],
        });
    }

    function bonded(chosen) {
        const cast = people(state);
        if (!cast.length) return note('Name the cast first. Then choose here who can be bonded with.');
        const set = (id, on) => {
            const saved = state.brief().kamige?.bonded ?? [];
            // Somebody out of sight gives way when their place is needed.
            const now = (on && saved.length >= 5 ? settings(state).bonded : saved).filter(other => other !== id);
            setBrief(state, { bonded: on ? [...now, id] : now });
            draw();
        };
        const missing = id => state.answer?.castMissing?.some(gone => gone.id === id);
        return h('div', { class: 'bk-bld-list', role: 'group', 'aria-label': 'Who can be bonded with' }, [
            note('Two to five people. One is enough when the story has a single route.'),
            ...cast.flatMap(person => [
                check(`bonded.${person.id}`, person.label, chosen.includes(person.id), on => set(person.id, on), !chosen.includes(person.id) && (chosen.length >= 5 || missing(person.id))),
                // Listed from what the build remembers, so a bond chosen before is not lost without a word.
                missing(person.id) ? note('No longer invited.') : null,
            ]),
        ]);
    }

    let chooser;
    let shown;
    const whoIsThere = () => JSON.stringify([state.names?.people, state.answer?.castMissing]);
    // Inviting somebody further down this tab changes who can be chosen, and nothing else here.
    live?.push(() => {
        const now = whoIsThere();
        if (!chooser || shown === now) return;
        shown = now;
        chooser.replaceWith(chooser = bonded(settings(state).bonded));
    });

    function draw() {
        const active = globalThis.document?.activeElement?.dataset?.bkBldField;
        const now = settings(state);
        chooser = null;
        shown = whoIsThere();
        const simple = ctx.simple?.() === true;
        host.replaceChildren(...[
            sectionTitle('Focus'),
            choice('kamige.focus', 'What the story is about', now.focus, FOCUS, focus => turn({ focus }), SET),
            simple ? null : sectionTitle('Script'),
            simple ? null : choice('kamige.script', 'How the words are written', now.script, SCRIPT, script => { setBrief(state, { script }); draw(); }, {
                none: '', hint: now.script === 'ahead' ? 'Every word is written before the story starts. Each scene opens its script on the Scenes tab.' : 'The scenes, the questions and the answers are written first. The Game Master tells the rest during play.',
            }),
            sectionTitle('Meters'),
            meters(simple),
            sectionTitle('Bonds and routes'),
            check('kamige.bonds', 'People to bond with, each with a route of their own', now.bonds, bonds => turn({ bonds }), now.focus !== 'mystery'),
            now.bonds ? (chooser = bonded(now.bonded)) : null,
            simple ? null : sectionTitle('Loops'),
            simple ? null : check('kamige.loops', 'A new telling remembers the ones before', now.loops, loops => setBrief(state, { loops })),
            drawer('More rules', () => [
                simple ? null : check('kamige.exactNumbers', 'Show exact numbers', now.exactNumbers, exactNumbers => setBrief(state, { exactNumbers })),
                simple ? null : check('kamige.polish', 'Polish the script after writing', now.polish === true, polish => setBrief(state, { polish })),
                read(state, 'testimonies').testimonies.some(hearing => hearing.decisive) ? check('kamige.decisive', 'The last hearing can end the story', now.decisive, decisive => setBrief(state, { decisive })) : null,
                ...SYSTEMS.filter(({ id }) => !simple || id !== 'levels').map(({ id, label }) => check(`kamige.systems.${id}`, label, now.systems[id] === true, on => setBrief(state, { systems: { ...settings(state).systems, [id]: on } }))),
            ]),
        ].filter(Boolean));
        if (active) host.querySelector(`[data-bk-bld-field="${active}"]`)?.focus({ preventScroll: true });
    }
    draw();
    // The cast's names carry the ids chosen here, so what was just typed is saved first.
    void state.flush().then(() => {
        draw();
        if (ctx.seek) host.querySelector('[data-bk-bld-field="kamige.bonds"]').focus();
        ctx.seek = false;
    });
    return host;
}
