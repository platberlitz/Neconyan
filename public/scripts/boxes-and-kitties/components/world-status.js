import { h, icon, sectionTitle } from '../ui.js';

export const DISPOSITIONS = Object.freeze(['hostile', 'wary', 'neutral', 'friendly', 'devoted']);
const DISPOSITION_LABELS = Object.freeze({ hostile: 'Hostile', wary: 'Wary', neutral: 'Neutral', friendly: 'Friendly', devoted: 'Devoted' });
const TIME_LABELS = Object.freeze({ dawn: 'Dawn', day: 'Daytime', dusk: 'Dusk', night: 'Night' });

export function trackerViews(view) {
    const views = view?.frozen?.views || {};
    return {
        map: views.map !== false,
        cast: views.cast !== false,
        clues: views.clues !== false,
        journal: views.journal !== false,
        clock: views.clock !== false,
    };
}

export function dispositionLabel(value) {
    return DISPOSITION_LABELS[value] || DISPOSITION_LABELS.neutral;
}

// People in the scene right now, for the sheet's 'People here' widget.
let liveTranslate = null;
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    import('../../i18n.js').then((mod) => {
        if (typeof mod?.translate === 'function') liveTranslate = mod.translate;
    }).catch(() => {});
}

export function translate(text, key) {
    return liveTranslate ? liveTranslate(text, key) : text;
}

export function logPages(view) {
    const views = trackerViews(view);
    const hasInvited = Number(view?.invitedCast?.count) > 0;
    return [
        views.journal || views.clues ? { id: 'notes', label: views.journal ? 'Journal' : 'Clues', icon: 'fa-feather' } : null,
        (views.cast || hasInvited) ? { id: 'cast', label: translate('Cast', 'scoped.cast.title'), icon: 'fa-users' } : null,
        views.map ? { id: 'map', label: 'Map', icon: 'fa-map' } : null,
    ].filter(Boolean);
}

export function peopleHere(view) {
    const people = (Array.isArray(view?.state?.npcs) ? view.state.npcs : []).filter(person => person.alive !== false);
    return h('div', { class: 'bk-people-here', dataset: { bkWidget: 'people' } }, [
        sectionTitle('People here'),
        people.length
            ? h('ul', { class: 'bk-people-here-list' }, people.map(person => h('li', {}, [
                h('span', { text: person.name, 'data-i18n-ignore': 'true' }),
                h('span', { class: 'bk-quiet', text: dispositionLabel(person.disposition) }),
            ])))
            : h('p', { class: 'bk-quiet', text: 'No one else is here.' }),
    ]);
}

// The in-world clock: the day and the light. Drawn only once the story has
// said what time it is or a day has passed.
export function worldClock(view) {
    if (!trackerViews(view).clock) return null;
    const day = Math.max(1, Number(view?.state?.time?.day) || 1);
    const light = view?.state?.scene?.artCue?.timeOfDay;
    const time = TIME_LABELS[light] || '';
    if (!time && day <= 1) return null;
    return h('p', { class: 'bk-world-clock', dataset: { bkTime: light || 'unknown' } }, [
        icon(light === 'night' || light === 'dusk' ? 'fa-moon' : 'fa-clock'),
        h('span', { text: time ? `Day ${day} · ${time}` : `Day ${day}` }),
    ]);
}
