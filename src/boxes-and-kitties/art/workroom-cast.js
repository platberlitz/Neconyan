import { STORY_GENDERS, WORKROOM_PEOPLE } from '../rules/story-gender.js';
import { ASSET_MAP } from './manifest.js';

const ASSISTANT_EXPRESSIONS = Object.freeze({
    neutral: 'neutral',
    flustered: 'embarrassment',
    grim: 'disapproval',
    laughing: 'amusement',
    mourning: 'grief',
    pleased: 'approval',
    proud: 'pride',
    shocked: 'surprise',
    smug: 'pride',
    thinking: 'curiosity',
    wince: 'remorse',
    worried: 'nervousness',
});

const SUPPORTING_CAST = ['ottoline-brannigan', 'priyanka-dossou', 'osgood-pym', 'wilf-halloran'];
const personOf = actor => actor.npcId ?? actor.id;

/** The fixed cast doesn't use a generic or model-selected replacement picture. */
export function isWorkroomPerson(actor, genders) {
    const person = personOf(actor);
    return Boolean(genders && (WORKROOM_PEOPLE.includes(person) || SUPPORTING_CAST.includes(person)));
}

/** The bundled faces remain available without any download. */
export function workroomFace(actor, genders, installedChapters) {
    const person = personOf(actor);
    if (!genders || !WORKROOM_PEOPLE.includes(person)) return null;
    const gender = STORY_GENDERS.includes(genders[person]) ? genders[person] : 'neutral';
    const packGender = gender === 'neutral' ? 'neutral-gender' : gender;
    const base = `sc-workroom-${person}-${packGender}-`;
    const neutral = ASSET_MAP.get(`${base}neutral`);
    const inPack = neutral && installedChapters?.has(neutral.chapter);
    const expressions = Object.fromEntries(Object.entries(ASSISTANT_EXPRESSIONS).map(([expression, fallback]) => {
        const id = `${base}${expression}`;
        const url = inPack && ASSET_MAP.has(id)
            ? `api/boxes-and-kitties/art/asset/${id}`
            : `api/characters/assistants/${person}-${gender}/expressions/${fallback}`;
        return [expression, url];
    }));
    const focus = inPack && neutral.focus
        ? { x: neutral.focus.x * 100, y: neutral.focus.y * 100, framing: 'standing' }
        : { x: 50, y: 24, framing: 'portrait' };
    return { url: expressions.neutral, expressions, focus };
}
