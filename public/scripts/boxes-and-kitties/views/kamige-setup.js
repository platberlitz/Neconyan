// What Setup says and offers for a kamige in place of the campaign words.
import { h } from '../ui.js';
import { mountMore } from '../components/kamige-more.js';
import { SPEEDS, readingPrefs, saveReadingPrefs } from '../components/kamige-prefs.js';

const FOCUS = Object.freeze({ mystery: 'Mystery', romance: 'Romance', both: 'Mystery and romance' });
const HUES = Object.freeze({ romance: 345 });

/** Setup scrolls as a whole, so its bar says when a step goes on below. */
export const followSetup = root => mountMore(root.querySelector('.bk-setup-pager'), root, root);

export function createKamigeSetup(cards = []) {
    const prefs = readingPrefs();
    const focus = h('span');
    const speed = h('select', {
        class: 'bk-input',
        id: 'bk-kamige-speed',
        onchange: event => saveReadingPrefs({ speed: event.target.value }),
    }, SPEEDS.map(({ id, label }) => h('option', { value: id, text: label, selected: id === prefs.speed })));
    const auto = h('input', {
        type: 'checkbox',
        id: 'bk-kamige-auto',
        checked: prefs.auto,
        onchange: event => saveReadingPrefs({ auto: event.target.checked }),
    });
    const again = h('li', { text: 'You\'ve finished this one before. You\'ll start from the beginning, but you\'ll remember a few things.' });
    // A build can come here straight from the Maker, so what it warns of is said once more before Begin.
    const warns = h('li', { 'data-i18n-ignore': 'true' });
    const bonds = h('p');
    const show = card => {
        focus.textContent = `Focus: ${FOCUS[card?.focus] ?? FOCUS.both}`;
        again.hidden = !card?.finished;
        warns.textContent = card?.source === 'build' ? card.description ?? '' : '';
        warns.hidden = !warns.textContent;
        bonds.textContent = card?.bonds === false ? 'Bonds and routes: off. This story sets both.' : 'Bonds and routes: on. This story sets both.';
    };
    show(cards[0]);
    return {
        icon: 'fa-book-open-reader',
        title: 'New kamige',
        rolls: 'Every roll is final, and a visual novel has no rerolls.',
        saves: 'You can save and load freely, even after the story ends. A roll already made stays the same.',
        ending: 'An ending you reach is kept. You can still load a save and look for another one.',
        notes: [warns, h('li', { text: 'You can save and load freely. Endings you reach are kept in the Album.' }), again],
        // The campaign notes of these two speak of rerolls.
        tiers: { feral: 'Hard odds, with no Second Winds.', ironcat: 'Brutal odds, with no Second Winds.' },
        accept: 'I understand my choices decide whose story I follow',
        // Campaign lists leave these genres out, so their names come with the cards.
        genres: cards.filter(card => card.genreLabel).map(card => ({ id: card.genre, label: card.genreLabel, atmosphere: { hue: HUES[card.genre] }, content: { allowed: card.levels } })),
        show,
        element: h('div', { class: 'bk-field' }, [
            h('p', {}, [focus]),
            bonds,
            h('label', { class: 'bk-field-label', for: 'bk-kamige-speed', text: 'Text speed' }),
            speed,
            h('label', { class: 'bk-accept', for: 'bk-kamige-auto' }, [auto, h('span', { text: 'Turn pages by themselves (Auto)' })]),
            h('p', { class: 'bk-quiet', text: 'You can change these while you read. They are kept on this device.' }),
        ]),
    };
}
