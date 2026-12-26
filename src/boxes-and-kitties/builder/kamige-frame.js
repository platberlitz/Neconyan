// The chapters of a kamige laid out for somebody who writes by hand: which scenes there are,
// in what order, who is there, what an answer is worth and where each route ends. The game
// fixes all of that; every title, goal, question and answer is left blank for the person.

import { ROUTE_WARNING } from '../rules/routes.js';
import { KAMIGE_TABLES } from '../rules/tables/kamige-v1.js';
import { StoreError } from '../store/paths.js';
import { kamigeSkeleton } from '../worldgen/kamige.js';
import { namesOf } from './kamige-names.js';
import { kamigeSettings } from './kamige-parts.js';
import { kamigeReasons } from './kamige-reasons.js';
import { isEmptyPartValue } from './model.js';

const FRAMED = Object.freeze(['scenes', 'routes', 'endings']);

const blankDecision = lock => ({ id, options }) => ({
    id,
    prompt: lock ? `${ROUTE_WARNING}.` : '',
    options: options.map(option => ({ ...option, label: '' })),
});

const blankLock = ({ ask, ...lock }) => ({
    ...lock,
    ...(ask ? { ask: { prompt: `${ROUTE_WARNING}.`, options: ask.options.map(option => ({ ...option, label: '' })) } } : {}),
});

const blankScene = scene => ({ ...scene, title: '', goal: '', decisions: scene.decisions.map(blankDecision(scene.kind === 'route-lock')) });

/** Without bonds there is one story for everybody: no route question, no points, two endings told apart by an answer. */
function withoutRoutes({ chart, endings }) {
    const own = 'own-way';
    const scenes = chart.scenes.filter(scene => scene.act < 3 || scene.route === own).map(({ route: _route, ...scene }) => ({
        ...scene,
        kind: scene.kind === 'route-lock' ? 'story' : scene.kind,
        decisions: scene.decisions.map(decision => ({ ...decision, options: decision.options.map(option => ({ ...option, effects: [] })) })),
    }));
    const kept = endings.filter(ending => ending.id.startsWith(`end-${own}-`)).map(({ when, ...ending }) => {
        const chose = when.all?.find(entry => entry.chose);
        return chose ? { ...ending, when: chose } : ending;
    });
    return { scenes, endings: kept };
}

const wantedOf = (people, settings) => (settings.bonded.length ? people.filter(person => settings.bonded.includes(person.id)) : people.slice(0, KAMIGE_TABLES.bonded.min));

/** The plain story of this build's size, on its own meters, or null while the build cannot say how big it is. */
export function skeletonOf(build, settings = kamigeSettings(build)) {
    const { people, places } = namesOf(build);
    const lengthId = build.parts.premise.value.length;
    const wanted = wantedOf(people, settings);
    if (!lengthId || !places.length || !wanted.length) return null;
    return kamigeSkeleton({ lengthId, people: wanted, places: places.map(place => place.id), ...(settings.bonds ? { meters: settings.meters } : {}) });
}

/**
 * What the frame puts into a build: {parts, brief}. It never writes over a part that holds
 * something, and it needs the length, the places and the cast first.
 */
export function kamigeFrame(build) {
    const settings = kamigeSettings(build);
    const { people, places } = namesOf(build);
    const lengthId = build.parts.premise.value.length;
    const wanted = wantedOf(people, settings);
    if (!lengthId || !places.length || !people.length) {
        throw new StoreError(409, 'frame_needs_parts', 'Choose a length, name the places and name the cast first. The chapters are laid out from those.');
    }
    if (FRAMED.some(part => !isEmptyPartValue(part, build.parts[part].value) || build.parts[part].locked)) {
        throw new StoreError(409, 'frame_not_empty', 'The scenes, routes or endings already hold something. Empty them first, then lay out the chapters again.');
    }
    if (settings.bonds && wanted.length > KAMIGE_TABLES.routesWithPerson[lengthId]) {
        throw new StoreError(409, 'frame_too_many', kamigeReasons(['routes:too-many']));
    }
    const frame = skeletonOf(build, settings);
    const { scenes, endings } = settings.bonds ? { scenes: frame.chart.scenes, endings: frame.endings } : withoutRoutes(frame);
    return {
        parts: {
            scenes: { scenes: scenes.map(blankScene), flags: [] },
            endings: endings.map(({ epilogueFacts: _facts, ...ending }) => ({ ...ending, title: '', epilogue: '' })),
            ...(settings.bonds ? { routes: { lock: blankLock(frame.routes.lock), routes: frame.routes.routes } } : {}),
        },
        brief: settings.bonds ? { bonded: wanted.map(person => person.id) } : {},
    };
}
