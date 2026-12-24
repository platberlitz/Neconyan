// What a kamige's answers pay goes into its meters, so when somebody adds, swaps or removes
// a meter the points follow. Nothing is left pointing at a meter that the page cannot show.

import { ROUTE_WARNING } from '../rules/routes.js';
import { skeletonOf } from './kamige-frame.js';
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
function laid(npc, points, had, has) {
    const total = (points.closeness ?? 0) + (points.safety ?? 0);
    const roles = ROLES.filter(role => has[role]);
    let next = points;
    // One meter counts double: two become one at half the points, and one becomes two with a point on the other as well.
    const worth = had.closeness && had.safety ? Math.sign(total) * Math.ceil(Math.abs(total) / 2) : total;
    if (roles.length === 1) next = { [roles[0]]: Math.max(-MOST, Math.min(MOST, worth)) };
    else if (!had.closeness || !had.safety) next = { closeness: total, safety: total > 0 ? 1 : 0 };
    return roles.filter(role => next[role]).map(role => ({ type: 'meter.add', meter: has[role], npc, amount: next[role] }));
}

function moveEffects(list, was, now) {
    if (!list.some(isPoint)) return list;
    const [had, has] = [bondsOf(was), bondsOf(now)];
    const people = new Map();
    const rest = [];
    for (const effect of list) {
        const old = isPoint(effect) ? was.find(meter => meter.id === effect.meter) : null;
        if (!old) rest.push(effect);
        else if (!bondOf(old)) {
            if (now.some(meter => meter.id === old.id && !bondOf(meter))) rest.push(effect);
        } else if (typeof effect.npc === 'string') {
            const points = people.get(effect.npc) ?? {};
            people.set(effect.npc, { ...points, [old.role]: (points[old.role] ?? 0) + effect.amount });
        }
    }
    return [...[...people].flatMap(([npc, points]) => laid(npc, points, had, has)), ...rest];
}

function move(value, was, now) {
    if (Array.isArray(value)) return moveEffects(value.map(item => move(item, was, now)), was, now);
    if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, move(item, was, now)]));
    return value;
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
        const options = routes.map(route => ({ route: route.id, label: (route.npc === SOLO ? alone : people[next++])?.label ?? '' }));
        const prompt = question?.prompt?.includes(ROUTE_WARNING) ? question.prompt : `${ROUTE_WARNING}.`;
        return { scenes: swap((scene.decisions ?? []).filter(decision => decision !== question)), lock: { scene: lock.scene, mode, ask: { prompt, options } } };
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
        return { scenes: swap([{ id: own, prompt: ask.prompt ?? `${ROUTE_WARNING}.`, options }, ...(scene.decisions ?? [])]), lock: { stage: 'friendly', ...kept, mode } };
    }
    return { scenes, lock: lock.mode === mode ? lock : { ...lock, mode } };
}

/** The build with its points, its good endings and its route question in step with its meters. */
export function withMeters(build, before) {
    if (build.kind !== 'kamige') return build;
    const [old, now] = [kamigeSettings(before), kamigeSettings(build)];
    const [had, has] = [bondsOf(old.meters), bondsOf(now.meters)];
    const changed = shapeOf(old.meters) !== shapeOf(now.meters);
    const parts = { ...build.parts };
    const put = (part, value) => void (parts[part] = { ...parts[part], value });
    if (changed) for (const part of PAID) put(part, move(parts[part].value, old.meters, now.meters));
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
    return { ...build, parts };
}
