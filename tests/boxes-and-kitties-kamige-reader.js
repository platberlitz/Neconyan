// Reads the two bundled kamige card by card to any of their endings, with no model.
import { decisionsOf } from '../src/boxes-and-kitties/rules/routes.js';
import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { named, newKamige, nextCard } from './boxes-and-kitties-kamige-fixture.js';

export const worldOf = id => bundledKamige().entries[id].world;
export const start = (id, { carried = null, tierId = 'housecat' } = {}) => {
    const { world, scenario } = bundledKamige().entries[id];
    const play = newKamige({ world, lengthId: scenario.length, tierId });
    if (carried) play.state.kamige.carried = carried;
    return play;
};

/** Hears everything, then gives the answers in `prefer`, else the one worth most to `npc`, else the last. */
export function player(world, { npc = null, prefer = [] } = {}) {
    const { kamige } = world.sealed;
    const worth = ({ decision: { scene, decision, option } }) => {
        const asked = decisionsOf(kamige, kamige.chart.scenes.find(entry => entry.id === scene)).find(entry => entry.id === decision);
        const { effects = [], tags = [] } = asked.options.find(entry => entry.id === option);
        const moved = effects.filter(effect => effect.type === 'meter.add').reduce((sum, effect) => sum + (effect.npc === npc ? effect.amount : -1), 0);
        const { likes = [], dislikes = [] } = kamige.people[npc] ?? {};
        return moved + tags.filter(tag => likes.includes(tag)).length - 2 * tags.filter(tag => dislikes.includes(tag)).length;
    };
    const answer = cards => named(cards, prefer) ?? (npc ? cards.reduce((best, card) => (worth(card) > worth(best) ? card : best)) : cards.at(-1));
    return (cards, state) => nextCard(state, world, answer);
}

/** Every ending of both stories, the answers that lead there, and what must be carried over from earlier tellings. */
export const ENDINGS = {
    'kneading-you': {
        'both-names-on-the-door': { route: 'toby', npc: 'tobias-toby-penhallow', prefer: ['toby-offer:tell'] },
        'a-very-good-reference': { route: 'toby', npc: 'tobias-toby-penhallow', avoid: 'toby-offer:tell' },
        'request-stop': { route: 'billie', npc: 'billie-oduya', prefer: ['billie-offer:ask'] },
        'see-you-at-the-terminus': { route: 'billie', npc: 'billie-oduya', avoid: 'billie-offer:ask' },
        'declared-interest': { route: 'noor', npc: 'noor-castellan', prefer: ['noor-report-choice:truth'], carried: { telling: 2, routes: ['toby'], endings: [], scenes: [], facts: [] } },
        'satisfactory-with-notes': { route: 'noor', npc: 'noor-castellan', avoid: 'noor-report-choice:truth', carried: { telling: 2, routes: ['toby'], endings: [], scenes: [], facts: [] } },
        'the-light-in-the-window': { route: 'own', prefer: ['own-purpose:open'] },
        'lease-expired-cat-retained': { route: 'own', avoid: 'own-purpose:open' },
    },
    'twelve-for-supper': {
        'two-tickets-out': { route: 'bryony', npc: 'bryony-sallow', prefer: ['route:bryony', 'cordial:refuse'] },
        'bryony-who': { route: 'bryony', npc: 'bryony-sallow', prefer: ['route:bryony', 'cordial:drink', 'at-the-table:stare', 'back-step:dark', 'at-the-back-door:press'] },
        'an-empty-grave': { route: 'kit', npc: 'kit-arkwright', prefer: ['route:kit', 'cordial:refuse'] },
        'kit-counts-to-twelve': { route: 'kit', npc: 'kit-arkwright', prefer: ['route:kit', 'cordial:drink', 'at-the-table:stare', 'new-graves:dark', 'by-the-spade:press'] },
        'thirteen-for-supper': { route: 'own', prefer: ['route:own', 'cordial:refuse', 'something-hot:rain'], carried: { telling: 3, routes: ['bryony', 'kit'], endings: [], scenes: [], facts: ['bryony-held-rumia-down', 'rumia-was-buried-alive'] } },
        'the-first-bus-home': { route: 'own', prefer: ['route:own', 'cordial:refuse'] },
        'a-place-laid-for-you': { route: 'own', prefer: ['route:own', 'cordial:drink', 'at-the-table:stare', 'the-van:dark', 'on-the-lane:press'] },
    },
};

/** The other answers to the same question, for a reader who must not give this one. */
export function othersThan(world, name) {
    const [id, given] = name.split(':');
    const asked = world.sealed.kamige.chart.scenes.flatMap(scene => scene.decisions ?? []).find(entry => entry.id === id);
    return asked.options.filter(option => option.id !== given).map(option => `${id}:${option.id}`);
}
