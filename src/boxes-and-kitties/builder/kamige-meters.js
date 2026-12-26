// What a kamige's answers pay goes into its meters, so when somebody adds, swaps or removes
// a meter the points follow. Nothing is left pointing at a meter that the page cannot show.

import { formatLocaleSlots } from '../../../public/scripts/localization-format.js';
import { uiText } from '../../../public/scripts/ui-text.js';
import { ROUTE_WARNING } from '../rules/routes.js';
import { KAMIGE_TABLES } from '../rules/tables/kamige-v1.js';
import { crowdedPoints, sceneOffers } from '../worldgen/kamige.js';
import { kamigeWritten } from './kamige-compile.js';
import { skeletonOf } from './kamige-frame.js';
import { labelsOf } from './kamige-names.js';
import { kamigeSettings } from './kamige-parts.js';

const PAID = Object.freeze(['scenes', 'talks', 'testimonies', 'bonds']);
const ROLES = Object.freeze(['closeness', 'safety']);
const SOLO = 'solo';
const MOST = 2;

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isPoint = effect => effect?.type === 'meter.add';
const bondOf = meter => (ROLES.includes(meter?.role) ? meter.role : null);
const bondsOf = meters => Object.fromEntries(meters.filter(bondOf).map(meter => [meter.role, meter.id]));
const shapeOf = meters => JSON.stringify(meters.map(meter => [meter.id, bondOf(meter)]));

/** One person's points, given by role, laid on the bond meters there are now. */
function laid(npc, points, had, has, answer) {
    const total = (points.closeness ?? 0) + (points.safety ?? 0);
    const roles = ROLES.filter(role => has[role]);
    let next = points;
    // One meter counts double: two become one at half the points, and an answer on one becomes two with a point on the other as well.
    const worth = had.closeness && had.safety ? Math.sign(total) * Math.ceil(Math.abs(total) / 2) : total;
    if (roles.length === 1) next = { [roles[0]]: Math.max(-MOST, Math.min(MOST, worth)) };
    else if (!had.closeness || !had.safety) next = { closeness: total, safety: answer && total > 0 ? 1 : 0 };
    return roles.filter(role => next[role]).map(role => ({ type: 'meter.add', meter: has[role], npc, amount: next[role] }));
}

/** A story meter that is swapped for another hands its points on. */
const heirOf = (was, now) => now.find(meter => !bondOf(meter) && !was.some(old => old.id === meter.id));

function moveEffects(list, was, now, answer) {
    if (!list.some(isPoint)) return list;
    const [had, has] = [bondsOf(was), bondsOf(now)];
    const people = new Map();
    const rest = [];
    for (const effect of list) {
        const old = isPoint(effect) ? was.find(meter => meter.id === effect.meter) : null;
        if (!old) rest.push(effect);
        else if (!bondOf(old)) {
            const next = now.find(meter => meter.id === old.id && !bondOf(meter)) ?? heirOf(was, now);
            if (next) rest.push({ ...effect, meter: next.id });
        } else if (typeof effect.npc === 'string') {
            const points = people.get(effect.npc) ?? {};
            people.set(effect.npc, { ...points, [old.role]: (points[old.role] ?? 0) + effect.amount });
        }
    }
    return [...[...people].flatMap(([npc, points]) => laid(npc, points, had, has, answer)), ...rest];
}

function move(value, was, now, answer) {
    if (Array.isArray(value)) return moveEffects(value.map(item => move(item, was, now, answer)), was, now, answer);
    if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, move(item, was, now, answer)]));
    return value;
}

/** Where people start belongs to the meter of the same role, and goes when no meter has it. */
function restart(bonds, had, has) {
    const moved = start => Object.fromEntries(ROLES.filter(role => has[role] && start[had[role]] !== undefined).map(role => [has[role], start[had[role]]]));
    return { ...bonds, people: Object.fromEntries(Object.entries(bonds.people ?? {}).map(([npc, person]) => [npc, person?.start ? { ...person, start: moved(person.start) } : person])) };
}

/** The costly way of a hearing must cost something, so a price whose meter or person is gone is asked of another. */
function reprice(value, saved, { meters, bonded, bonds }, charged) {
    const has = bondsOf(bonds ? meters : []);
    const story = meters.filter(meter => !bondOf(meter)).map(meter => meter.id);
    const stands = effect => isPoint(effect) && (effect.npc ? Object.values(has).includes(effect.meter) && bonded.includes(effect.npc) : story.includes(effect.meter));
    return { ...value, testimonies: value.testimonies.map(hearing => {
        const costly = hearing.routes?.costly;
        const effects = costly?.effects ?? [];
        if (!costly?.text || effects.some(stands)) return hearing;
        const old = saved.testimonies.find(entry => entry.id === hearing.id)?.routes?.costly?.effects?.find(isPoint);
        const worth = Math.min(MOST, Math.abs(old?.amount ?? 1));
        const meter = has.safety ?? has.closeness;
        const taken = npc => (meter && npc ? { type: 'meter.add', meter, npc, amount: -worth } : null);
        const told = story.length ? { type: 'meter.add', meter: story[0], amount: old && !old.npc ? old.amount : worth } : null;
        const own = bonded.includes(hearing.npc) ? taken(hearing.npc) : null;
        const price = own ?? told ?? taken(bonded[0]);
        if (price?.npc && !own) charged?.(hearing, price);
        return price ? { ...hearing, routes: { ...hearing.routes, costly: { ...costly, effects: [...effects.filter(effect => !isPoint(effect)), price] } } } : hearing;
    }) };
}

/** Says when a hearing is paid by somebody other than the person it is with. */
const chargedIn = (build, notices, castOf) => (hearing, { meter, npc }) => {
    const { gm = null, invited = [] } = castOf();
    const names = labelsOf(build, gm, invited);
    const title = hearing.title || build.parts.scenes.value.scenes.find(scene => scene.id === hearing.scene)?.title;
    // Only names may fill a gap: a page in another language keeps those as they are.
    const told = title
        ? names[npc]
            ? uiText('The costly way in \'${0}\' now takes points of ${1} from ${2}, because the person in that hearing is nobody to bond with. You can change the price on the Puzzles tab.')
            : uiText('The costly way in \'${0}\' now takes points of ${1} from somebody who is no longer invited, because the person in that hearing is nobody to bond with. You can change the price on the Puzzles tab.')
        : names[npc]
            ? uiText('The costly way in a testimony without a title now takes points of ${0} from ${1}, because the person in that hearing is nobody to bond with. You can change the price on the Puzzles tab.')
            : uiText('The costly way in a testimony without a title now takes points of ${0} from somebody who is no longer invited, because the person in that hearing is nobody to bond with. You can change the price on the Puzzles tab.');
    notices.push(formatLocaleSlots(told, ...[title, names[meter] ?? meter, names[npc]].filter(Boolean)));
};

const quoted = names => names.map(name => `'${name}'`).join(', ');

/** Says how many points were taken off, and in which scenes. */
function loweredNotice({ points, titles }) {
    const named = quoted(titles.slice(0, 3));
    if (points === 1) return formatLocaleSlots(uiText('Some answers or lines paid more than the changed meters allow, so 1 point was taken off in ${0}. Look at them on the Scenes tab.'), named);
    if (titles.length === 1) return formatLocaleSlots(uiText('Some answers or lines paid more than the changed meters allow, so ${0} points were taken off in ${1}. Look at them on the Scenes tab.'), points, named);
    if (titles.length <= 3) return formatLocaleSlots(uiText('Some answers or lines paid more than the changed meters allow, so ${0} points were taken off in these scenes: ${1}. Look at them on the Scenes tab.'), points, named);
    return formatLocaleSlots(uiText('Some answers or lines paid more than the changed meters allow, so ${0} points were taken off in ${1} scenes, such as ${2}. Look at them on the Scenes tab.'), points, titles.length, named);
}

/**
 * The build with a price on every hearing whose way out is written.
 * @param {() => {gm?: object|null, invited?: object[]}} [castOf] who leads and who was invited, asked only when a notice names somebody
 */
export const withPrices = (build, notices = [], castOf = () => ({})) => {
    const { value } = build.parts.testimonies;
    return { ...build, parts: { ...build.parts, testimonies: { ...build.parts.testimonies, value: reprice(value, value, kamigeSettings(build), chargedIn(build, notices, castOf)) } } };
};

/**
 * What is wrong when bonds were switched after the chapters were laid out: 'bonds:off' while route
 * chapters stand without them, 'bonds:on' while a plain story stands with them, otherwise null.
 */
export function bondsClash(build) {
    const { scenes } = build.parts.scenes.value;
    if (!scenes.length) return null;
    const { bonds } = kamigeSettings(build);
    const routed = build.parts.routes.value.routes.length > 0 || scenes.some(scene => scene.kind === 'route-lock');
    return routed === bonds ? null : bonds ? 'bonds:on' : 'bonds:off';
}

/** Says which meters have to make room, and which come back with bonds. */
function fullNotices(over, meters, waiting) {
    const has = quoted(meters.map(meter => meter.name));
    return [
        !meters.every(meter => meter.name)
            ? over === 1 ? uiText('Bonds stay off until you take out one meter.') : uiText('Bonds stay off until you take out two meters.')
            : over === 1
                ? formatLocaleSlots(uiText('Bonds stay off until you take out one of these meters: ${0}.'), has)
                : formatLocaleSlots(uiText('Bonds stay off until you take out two of these meters: ${0}.'), has),
        waiting.every(meter => meter.name)
            ? formatLocaleSlots(uiText('Bonds bring back these meters: ${0}. A kamige holds four meters at most.'), quoted(waiting.map(meter => meter.name)))
            : uiText('Bonds bring back the meters for people. A kamige holds four meters at most.'),
    ];
}

/** Without bonds a story counts no meter for people: they wait in `kept` until bonds are on again. */
function keepMeters(build, before, notices) {
    const { kept: own, ...saved } = build.brief?.kamige ?? {};
    const [old, now] = [kamigeSettings(before), kamigeSettings(build)];
    const waiting = own ?? before.brief?.kamige?.kept ?? [];
    const put = kamige => ({ ...build, brief: { ...build.brief, kamige } });
    if (now.bonds) {
        if (!own && !waiting.length) return build;
        const { meters = [] } = saved;
        const over = meters.some(bondOf) ? 0 : waiting.length + meters.length - KAMIGE_TABLES.meters.max;
        if (over > 0) {
            // No meter is ever dropped for another: the switch waits until there is room.
            const { focus, bonds } = before.brief?.kamige ?? {};
            const rest = { ...saved };
            delete rest.focus;
            delete rest.bonds;
            notices.push(...fullNotices(over, meters, waiting));
            return put({ ...rest, ...(focus === undefined ? {} : { focus }), ...(bonds === undefined ? {} : { bonds }), kept: waiting });
        }
        return put({ ...saved, ...(!meters.some(bondOf) && waiting.length ? { meters: [...waiting, ...meters].slice(0, KAMIGE_TABLES.meters.max) } : {}) });
    }
    const people = now.meters.filter(bondOf);
    const kept = people.length ? people : old.bonds ? old.meters.filter(bondOf) : waiting;
    const { meters, ...rest } = saved;
    const story = (meters ?? []).filter(meter => !bondOf(meter));
    return put({ ...rest, ...(story.length ? { meters: story } : {}), ...(kept.length ? { kept } : {}) });
}

/** Points on meters that are gone: the story's go to its first meter, a person's go. */
function sweep(value, meters) {
    if (Array.isArray(value)) {
        const bonds = Object.values(bondsOf(meters));
        const story = meters.filter(meter => !bondOf(meter)).map(meter => meter.id);
        return value.map(item => sweep(item, meters)).flatMap(item => {
            if (!isPoint(item) || (item.npc ? bonds : story).includes(item.meter)) return [item];
            return item.npc || !story.length ? [] : [{ ...item, meter: story[0] }];
        });
    }
    if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, sweep(item, meters)]));
    return value;
}

/**
 * Points moved to other meters can add up to more than a story may pay: answers give one back at a
 * time, then lines. Whatever turns out to have room after all is paid again.
 */
function fit(build) {
    const story = structuredClone(kamigeWritten(build).written);
    const { length } = build.parts.premise.value;
    const bonds = Object.values(bondsOf(story.meters));
    // Counting a large story takes long, so a scene is only counted again once it pays something else.
    const counted = new Map();
    const fine = new Set();
    const offersOf = scene => counted.get(scene) ?? counted.set(scene, sceneOffers(story, scene)).get(scene);
    const pay = ({ scene, effect }, amount) => {
        effect.amount += amount;
        for (const other of story.chart.scenes) if (other.id === scene.id && counted.delete(other)) fine.delete(other);
    };
    const crowded = () => crowdedPoints(story, length, offersOf, fine);
    const from = (crowd, choices) => crowd.scenes.flatMap(scene => choices(scene).flatMap(choice => (choice.effects ?? [])
        .filter(effect => isPoint(effect) && effect.npc === crowd.npc && effect.amount > 0 && bonds.includes(effect.meter) && (!crowd.meter || effect.meter === crowd.meter))
        .map(effect => ({ scene, choice, effect, paid: offersOf(scene).people.get(crowd.npc) ?? 0 }))))
        .sort((a, b) => b.paid - a.paid || b.effect.amount - a.effect.amount)[0];
    const taken = [];
    for (let crowd = crowded(); crowd; crowd = crowded()) {
        const found = from(crowd, scene => (scene.decisions ?? []).flatMap(decision => decision.options ?? [])) ?? from(crowd, scene => story.talks[scene.id] ?? []);
        if (!found) break;
        pay(found, -1);
        taken.push(found);
    }
    const lost = taken.reverse().filter(step => {
        const offers = offersOf(step.scene);
        pay(step, 1);
        if (!crowded()) return false;
        pay(step, -1);
        counted.set(step.scene, offers);
        return true;
    });
    for (const { choice } of lost) choice.effects = choice.effects.filter(effect => !isPoint(effect) || effect.amount);
    const scenes = new Set(lost.map(step => step.scene));
    return { scenes: story.chart.scenes, talks: story.talks, lowered: { points: lost.length, titles: story.chart.scenes.filter(scene => scenes.has(scene)).map(scene => scene.title || scene.id) } };
}

/** Answers that still pay what the frame laid out for the old meters pay what it lays out for the new ones. */
function repay(scenes, saved, build, was, now) {
    const chart = settings => new Map((skeletonOf(build, settings)?.chart.scenes ?? []).map(scene => [scene.id, scene]));
    const [old, next] = [chart(was), chart(now)];
    const bonding = meters => effect => isPoint(effect) && Object.values(bondsOf(meters)).includes(effect.meter);
    const paid = option => JSON.stringify((option?.effects ?? []).filter(bonding(was.meters)));
    return scenes.map((scene, n) => ({ ...scene, decisions: (scene.decisions ?? []).map((decision, d) => {
        const [before, after] = [old, next].map(frame => frame.get(scene.id)?.decisions.find(entry => entry.id === decision.id)?.options);
        return { ...decision, options: (decision.options ?? []).map((option, at) => {
            if (!after?.[at] || paid(saved[n].decisions[d].options[at]) !== paid(before?.[at])) return option;
            return { ...option, effects: [...after[at].effects, ...(option.effects ?? []).filter(effect => !bonding(now.meters)(effect))] };
        }) };
    }) }));
}

/** A good ending asks how close somebody is, or for one answer where no meter can say. */
function askEndings(endings, scenes, routes, byStage) {
    return endings.map(ending => {
        const all = ending.when?.all;
        const route = routes.find(entry => entry.id === all?.find(leaf => leaf?.route)?.route);
        const asked = scenes.find(scene => scene.route === route?.id && scene.kind === 'story')?.decisions?.[0];
        if (!route || route.npc === SOLO || !asked?.options?.length) return ending;
        const chose = `${asked.id}:${asked.options[0].id}`;
        return { ...ending, when: { ...ending.when, all: all.map(leaf => {
            if (byStage) return leaf?.chose === chose ? { stage: true, npc: route.npc, op: '>=', value: 'close' } : leaf;
            return leaf?.stage === true ? { chose } : leaf;
        }) } };
    });
}

/** The question that settles the route belongs to the lock when the player says it aloud, and to the scene when the meters decide. */
function settleLock({ scenes, lock, routes }, mode, has) {
    const at = scenes.findIndex(scene => scene.id === lock.scene);
    if (at < 0 || !routes.length) return { scenes, lock };
    const scene = scenes[at];
    const own = `${scene.id}-spend`;
    const swap = decisions => scenes.with(at, { ...scene, decisions });
    if (mode === 'chosen' && !lock.ask) {
        const question = (scene.decisions ?? []).find(decision => decision.id === own);
        const people = (question?.options ?? []).filter(option => option.id !== 'alone');
        const alone = question?.options?.find(option => option.id === 'alone');
        let next = 0;
        const options = routes.map(route => ({ route: route.id, label: (route.npc === SOLO ? alone : people[next++])?.label ?? lock.said?.[route.id] ?? '' }));
        const prompt = question?.prompt?.includes(ROUTE_WARNING) ? question.prompt : `${ROUTE_WARNING}.`;
        return { scenes: swap((scene.decisions ?? []).filter(decision => decision !== question)), lock: { scene: lock.scene, mode, ...(lock.stage ? { stage: lock.stage } : {}), ask: { prompt, options } } };
    }
    if (mode === 'earned' && lock.ask) {
        const label = route => lock.ask.options?.find(option => option.route === route.id)?.label ?? '';
        const people = routes.filter(route => route.npc !== SOLO).slice(0, 3);
        const solo = routes.find(route => route.npc === SOLO);
        const pays = route => {
            const meter = has.closeness ?? has.safety;
            return meter ? [{ type: 'meter.add', meter, npc: route.npc, amount: 1 }] : [];
        };
        const options = [
            ...people.map(route => ({ id: route.npc, label: label(route), effects: pays(route) })),
            { id: 'alone', label: solo ? label(solo) : '', effects: [] },
        ];
        const { ask, ...kept } = lock;
        // The scene's question has room for three people; what the others were asked waits here.
        const others = routes.filter(route => route.npc !== SOLO).slice(3).filter(label);
        if (others.length) kept.said = Object.fromEntries(others.map(route => [route.id, label(route)]));
        return { scenes: swap([{ id: own, prompt: ask.prompt ?? `${ROUTE_WARNING}.`, options }, ...(scene.decisions ?? [])]), lock: { stage: 'friendly', ...kept, mode } };
    }
    return { scenes, lock: lock.mode === mode ? lock : { ...lock, mode } };
}

/**
 * The build with its points, its good endings and its route question in step with its meters.
 * What this changed in a way nobody asked for is said in `notices`.
 */
export function withMeters(given, before, notices = [], castOf = () => ({})) {
    if (given.kind !== 'kamige') return given;
    const build = keepMeters(given, before, notices);
    const [was, now] = [kamigeSettings(before), kamigeSettings(build)];
    const [stood, stands] = [bondsClash(before), bondsClash(build)];
    // Chapters laid out for the other choice wait as they are; only a hearing keeps a price that can be paid.
    if (stands) return shapeOf(was.meters) !== shapeOf(now.meters) || was.bonded.join() !== now.bonded.join() ? withPrices(build, notices, castOf) : build;
    const old = stood ? { ...now } : was;
    const [had, has] = [bondsOf(old.meters), bondsOf(now.meters)];
    const changed = shapeOf(old.meters) !== shapeOf(now.meters);
    const parts = { ...build.parts };
    const put = (part, value) => void (parts[part] = { ...parts[part], value });
    if (stood) for (const part of PAID) put(part, sweep(parts[part].value, now.meters));
    if (changed) {
        for (const part of PAID) put(part, move(parts[part].value, old.meters, now.meters, part === 'scenes'));
        put('bonds', restart(parts.bonds.value, had, has));
    }
    if (changed || stood || was.bonded.join() !== now.bonded.join()) put('testimonies', reprice(parts.testimonies.value, build.parts.testimonies.value, now, chargedIn(build, notices, castOf)));
    const { lock, routes } = parts.routes.value;
    if (!now.bonds || !lock?.scene) return { ...build, parts };
    const [did, does] = [Object.keys(had).length > 0, Object.keys(has).length > 0];
    let { scenes } = parts.scenes.value;
    if (changed && does) scenes = repay(scenes, build.parts.scenes.value.scenes, build, { ...now, meters: old.meters }, now);
    if (changed && did !== does) put('endings', askEndings(parts.endings.value, scenes, routes, does));
    const mode = !does ? 'chosen' : changed && !did ? 'earned' : lock.mode ?? 'earned';
    const settled = settleLock({ scenes, lock, routes }, mode, has);
    put('scenes', { ...parts.scenes.value, scenes: settled.scenes });
    put('routes', { ...parts.routes.value, lock: settled.lock });
    if (changed && does) {
        try {
            const fitted = fit({ ...build, parts });
            put('scenes', { ...parts.scenes.value, scenes: fitted.scenes });
            put('talks', fitted.talks);
            if (fitted.lowered.points) notices.push(loweredNotice(fitted.lowered));
        } catch {
            // Rules that are only half written cannot be counted; saving goes on, and Play says what is wrong.
        }
    }
    return { ...build, parts };
}
