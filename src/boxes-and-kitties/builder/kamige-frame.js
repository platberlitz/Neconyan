// The chapters of a kamige laid out for somebody who writes by hand: which scenes there are,
// in what order, who is there, what an answer is worth and where each route ends. The game
// fixes all of that; every title, goal, question and answer is left blank for the person.

import { uiText } from '../../../public/scripts/ui-text.js';
import { ROUTE_WARNING } from '../rules/routes.js';
import { KAMIGE_TABLES } from '../rules/tables/kamige-v1.js';
import { housePackFor } from '../content/gm-packs.js';
import { houseBond } from '../content/kamige-house-bonds.js';
import { StoreError } from '../store/paths.js';
import { GM_AVATAR_ID } from '../rules/gm-avatar.js';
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

function gmActorOf(build, gm) {
    const picked = gm ?? (build.setup?.gm ? housePackFor(build.setup.gm) : null);
    const name = picked?.displayName || picked?.name;
    return name ? { id: GM_AVATAR_ID, name, role: 'Game Master' } : null;
}

const wantedOf = (people, settings, gmActor = null) => {
    const pool = gmActor && settings.bonded.includes(GM_AVATAR_ID) ? [...people, gmActor] : people;
    return settings.bonded.length
        ? settings.bonded.map(id => pool.find(person => person.id === id)).filter(Boolean)
        : people.slice(0, KAMIGE_TABLES.bonded.min);
};

/** The plain story of this build's size, on its own meters, or null while the build cannot say how big it is. */
export function skeletonOf(build, settings = kamigeSettings(build), { gm = null, invited = [] } = {}) {
    const { people, places } = namesOf(build, { gm, invited });
    const lengthId = build.parts.premise.value.length;
    const wanted = wantedOf(people, settings, gmActorOf(build, gm));
    if (!lengthId || !places.length || !wanted.length) return null;
    const frame = kamigeSkeleton({ lengthId, people: wanted, places: places.map(place => place.id), ...(settings.bonds ? { meters: settings.meters } : {}) });
    const picked = gm ?? (build.setup?.gm ? housePackFor(build.setup.gm) : null);
    const house = settings.bonded.includes(GM_AVATAR_ID) && picked?.id ? houseBond(picked.id, { meters: settings.meters }) : null;
    if (house) {
        const route = frame.routes.routes.find(entry => entry.npc === GM_AVATAR_ID);
        if (route) route.when = house.route.when;
        for (const scene of frame.chart.scenes.filter(entry => entry.kind === 'free-time')) {
            for (const decision of scene.decisions) {
                const option = decision.options.find(entry => entry.id === GM_AVATAR_ID);
                if (!option) continue;
                option.npc = GM_AVATAR_ID;
                scene.present = [...new Set([...scene.present, GM_AVATAR_ID])];
            }
        }
    }
    return frame;
}

/**
 * What the frame puts into a build: {parts, brief}. It never writes over a part that holds
 * something, and it needs the length, the places and the cast first.
 */
export function kamigeFrame(build, { gm = null, invited = [] } = {}) {
    const settings = kamigeSettings(build);
    const { people, places } = namesOf(build, { gm, invited });
    const lengthId = build.parts.premise.value.length;
    const wanted = wantedOf(people, settings, gmActorOf(build, gm));
    if (!lengthId || !places.length || !people.length) {
        throw new StoreError(409, 'frame_needs_parts', 'Choose a length, name the places and name the cast first. The chapters are laid out from those.');
    }
    if (FRAMED.some(part => !isEmptyPartValue(part, build.parts[part].value) || build.parts[part].locked)) {
        throw new StoreError(409, 'frame_not_empty', uiText('The scenes, routes or endings already hold something. Empty them first, then lay out the chapters again.'));
    }
    if (settings.bonds && wanted.length > KAMIGE_TABLES.routesWithPerson[lengthId]) {
        throw new StoreError(409, 'frame_too_many', kamigeReasons(['routes:too-many']));
    }
    const frame = skeletonOf(build, settings, { gm, invited });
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

/**
 * The Brief once a frame has been laid out. A Game Master chosen as a bond but no longer in the
 * story stays chosen, so they count again as soon as they are put back; the chapters themselves
 * are laid out for the people who are in the story.
 */
export function framedBrief(build, brief) {
    const kamige = build.brief?.kamige ?? {};
    if (!brief.bonded || build.setup?.gmInStory === true || !kamige.bonded?.includes(GM_AVATAR_ID)) return { ...kamige, ...brief };
    return { ...kamige, ...brief, bonded: [...brief.bonded, GM_AVATAR_ID].slice(0, KAMIGE_TABLES.bonded.max) };
}
