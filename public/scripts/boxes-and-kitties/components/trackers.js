import { h, icon, sectionTitle } from '../ui.js';

let liveTranslate = null;
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    import('../../i18n.js').then((mod) => {
        if (typeof mod?.translate === 'function') liveTranslate = mod.translate;
    }).catch(() => {});
}
function translate(text, key) {
    return liveTranslate ? liveTranslate(text, key) : text;
}

// Tracker views (plan 5.2 and 8.2): the Cast with its relationships, the Map,
// the Journal and the in-world clock. Each is drawn from the public campaign
// view alone, so nothing here can show what the server keeps sealed.

export const DISPOSITIONS = Object.freeze(['hostile', 'wary', 'neutral', 'friendly', 'devoted']);
const DISPOSITION_LABELS = Object.freeze({ hostile: 'Hostile', wary: 'Wary', neutral: 'Neutral', friendly: 'Friendly', devoted: 'Devoted' });
const TIME_LABELS = Object.freeze({ dawn: 'Dawn', day: 'Daytime', dusk: 'Dusk', night: 'Night' });
const SVG = 'http://www.w3.org/2000/svg';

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

// The pages of the Journal tab, in order. A page whose views are all off is left out.
export function logPages(view) {
    const views = trackerViews(view);
    return [
        views.journal || views.clues ? { id: 'notes', label: views.journal ? 'Journal' : 'Clues', icon: 'fa-feather' } : null,
        views.cast ? { id: 'cast', label: translate('Cast', 'scoped.cast.title'), icon: 'fa-users' } : null,
        views.map ? { id: 'map', label: 'Map', icon: 'fa-map' } : null,
    ].filter(Boolean);
}

export function dispositionStep(word) {
    const index = DISPOSITIONS.indexOf(String(word || ''));
    return index === -1 ? 2 : index;
}

export function dispositionLabel(word) {
    return DISPOSITION_LABELS[DISPOSITIONS[dispositionStep(word)]];
}

// Five steps from Hostile to Devoted. The word is always written beside the
// steps, so the meter is never the only signal.
export function relationshipMeter(word) {
    const step = dispositionStep(word);
    const label = dispositionLabel(word);
    return h('div', { class: 'bk-bond', dataset: { bkDisposition: DISPOSITIONS[step] } }, [
        h('span', { class: 'bk-bond-steps', role: 'img', 'aria-label': `${label}, step ${step + 1} of 5` }, DISPOSITIONS.map((_, index) => h('span', {
            class: 'bk-bond-step',
            dataset: { bkOn: String(index <= step) },
        }))),
        h('span', { class: 'bk-bond-word', text: label }),
    ]);
}

function initialOf(name) {
    return String(name || '?').trim().replace(/^the\s+/i, '').charAt(0).toUpperCase() || '?';
}

function personRow(person) {
    const alive = person.alive !== false;
    return h('li', { class: 'bk-person', dataset: { bkAlive: String(alive), bkPresent: String(Boolean(person.present)), bkNpc: String(person.id || '') } }, [
        h('span', { class: 'bk-person-mark', 'aria-hidden': 'true', text: initialOf(person.name) }),
        h('div', { class: 'bk-person-text' }, [
            h('strong', { class: 'bk-person-name', text: person.name, 'data-i18n-ignore': 'true' }),
            person.role ? h('span', { class: 'bk-quiet bk-person-role', text: person.role, 'data-i18n-ignore': 'true' }) : null,
            !alive ? h('span', { class: 'bk-badge bk-person-fallen', text: 'Fallen' }) : null,
            alive && person.present ? h('span', { class: 'bk-badge bk-person-here', text: 'Here now' }) : null,
            alive ? relationshipMeter(person.disposition) : null,
        ]),
    ]);
}

function castOrder(people) {
    const rank = person => (person.alive === false ? 2 : person.present ? 0 : 1);
    return [...people].sort((a, b) => rank(a) - rank(b));
}

export function castPanel(view) {
    const people = Array.isArray(view?.state?.cast) ? view.state.cast : [];
    return h('div', { class: 'bk-log-page bk-cast', dataset: { bkLogPage: 'cast' } }, [
        sectionTitle('People you have met'),
        people.length
            ? h('ul', { class: 'bk-people', 'aria-label': translate('Cast', 'scoped.cast.title') }, castOrder(people).map(personRow))
            : h('p', { class: 'bk-quiet', text: 'No one met yet. People you meet join this list with how they feel about you.' }),
    ]);
}

// People in the scene right now, for the sheet's 'People here' widget.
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

// Breadth-first rows from the first place visited, so the map reads top to bottom
// like the road travelled. Places the links do not reach start rows of their own.
export function layoutMap(map) {
    const nodes = Array.isArray(map?.nodes) ? map.nodes.filter(node => node && typeof node.key === 'string') : [];
    const keys = new Set(nodes.map(node => node.key));
    const links = (Array.isArray(map?.links) ? map.links : []).filter(link => Array.isArray(link) && keys.has(link[0]) && keys.has(link[1]) && link[0] !== link[1]);
    const near = new Map(nodes.map(node => [node.key, []]));
    for (const [a, b] of links) {
        near.get(a).push(b);
        near.get(b).push(a);
    }
    const depth = new Map();
    let row = 0;
    for (const start of nodes) {
        if (depth.has(start.key)) continue;
        const queue = [start.key];
        depth.set(start.key, row);
        let deepest = row;
        while (queue.length) {
            const key = queue.shift();
            for (const next of near.get(key)) {
                if (depth.has(next)) continue;
                depth.set(next, depth.get(key) + 1);
                deepest = Math.max(deepest, depth.get(next));
                queue.push(next);
            }
        }
        row = deepest + 1;
    }
    const rows = [];
    for (const node of nodes) (rows[depth.get(node.key)] ??= []).push(node);
    const width = 260;
    const rowHeight = 84;
    const placed = new Map();
    rows.forEach((items, index) => {
        items.forEach((node, column) => {
            placed.set(node.key, { ...node, x: Math.round(((column + 0.5) / items.length) * width), y: 24 + index * rowHeight, span: width / items.length });
        });
    });
    return { width, height: Math.max(1, rows.length) * rowHeight, nodes: [...placed.values()], links: links.map(([a, b]) => [placed.get(a), placed.get(b)]) };
}

// At most two short lines under a node, cut with an ellipsis.
export function labelLines(name, span) {
    const max = Math.max(6, Math.floor((span - 8) / 6.6));
    const words = String(name || '').split(/\s+/).filter(Boolean);
    const lines = [''];
    for (const word of words) {
        const line = lines[lines.length - 1];
        if (!line) lines[lines.length - 1] = word;
        else if (`${line} ${word}`.length <= max) lines[lines.length - 1] = `${line} ${word}`;
        else lines.push(word);
    }
    const kept = lines.slice(0, 2).map(line => (line.length > max ? `${line.slice(0, max - 1)}…` : line));
    if (lines.length > 2 && kept[1] && !kept[1].endsWith('…')) kept[1] = `${kept[1].slice(0, Math.max(1, max - 1))}…`;
    return kept.filter(Boolean);
}

function svg(tag, attributes = {}, children = []) {
    const element = document.createElementNS(SVG, tag);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
    for (const child of children) element.append(child);
    return element;
}

function mapDrawing(layout) {
    const drawing = svg('svg', { viewBox: `0 0 ${layout.width} ${layout.height}`, class: 'bk-map-drawing', 'aria-hidden': 'true', focusable: 'false' });
    for (const [a, b] of layout.links) {
        drawing.append(svg('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: a.visited && b.visited ? 'bk-map-road' : 'bk-map-road is-unknown' }));
    }
    for (const node of layout.nodes) {
        const group = svg('g', { class: 'bk-map-node', 'data-bk-place': node.visited ? (node.current ? 'current' : 'visited') : 'unknown' });
        if (node.current) group.append(svg('circle', { cx: node.x, cy: node.y, r: 16, class: 'bk-map-ring' }));
        group.append(svg('circle', { cx: node.x, cy: node.y, r: node.visited ? 10 : 9, class: 'bk-map-dot' }));
        if (!node.visited) {
            const mark = svg('text', { x: node.x, y: node.y + 4, class: 'bk-map-mark' });
            mark.textContent = '?';
            group.append(mark);
        } else {
            const label = svg('text', { x: node.x, y: node.y + 31, class: 'bk-map-label' });
            labelLines(node.name, node.span).forEach((line, index) => {
                const part = svg('tspan', { x: node.x, dy: index ? 14 : 0 });
                part.textContent = line;
                label.append(part);
            });
            group.append(label);
        }
        drawing.append(group);
    }
    return drawing;
}

export function mapPanel(view) {
    const map = view?.state?.map || { nodes: [], links: [] };
    const layout = layoutMap(map);
    const places = layout.nodes.filter(node => node.visited);
    const doors = layout.nodes.length - places.length;
    const here = places.find(node => node.current);
    if (!places.length) {
        return h('div', { class: 'bk-log-page bk-map', dataset: { bkLogPage: 'map' } }, [
            sectionTitle('Map'),
            h('p', { class: 'bk-quiet', text: 'The map fills in as you travel.' }),
        ]);
    }
    const doorsLine = doors === 1 ? '1 way not yet explored' : `${doors} ways not yet explored`;
    const summary = [
        here ? `You are at ${here.name}.` : '',
        places.length === 1 ? '1 place visited.' : `${places.length} places visited.`,
        doors ? `${doorsLine}.` : '',
    ].filter(Boolean).join(' ');
    return h('div', { class: 'bk-log-page bk-map', dataset: { bkLogPage: 'map' } }, [
        sectionTitle('Map'),
        h('figure', { class: 'bk-map-figure', role: 'img', 'aria-label': summary, 'data-i18n-ignore': 'true' }, [mapDrawing(layout)]),
        h('ul', { class: 'bk-map-places', 'aria-label': 'Places visited' }, places.map(node => h('li', { dataset: { bkPlace: node.current ? 'current' : 'visited' } }, [
            icon(node.current ? 'fa-location-dot' : 'fa-map'),
            h('span', { text: node.name, 'data-i18n-ignore': 'true' }),
            node.current ? h('span', { class: 'bk-badge bk-map-here', text: 'You are here' }) : null,
        ]))),
        doors ? h('p', { class: 'bk-quiet bk-map-doors', text: doorsLine }) : null,
    ]);
}

function listOrEmpty(items, empty) {
    return items.length
        ? h('ul', { class: 'bk-journal-list', 'data-i18n-ignore': 'true' }, items.map(item => h('li', { text: String(item) })))
        : h('p', { class: 'bk-quiet', text: empty });
}

const LORE_SOURCE_LABELS = Object.freeze({
    constant: 'Always on',
    keyword: 'Keyword',
    pathfinder: 'Pawthfinder',
    jev: 'Jev',
});

export function collectLoreHits(state) {
    const byKey = new Map();
    const record = (hits, turnNumber) => {
        if (!Array.isArray(hits)) return;
        for (const hit of hits) {
            if (!hit || !hit.book || !hit.title) continue;
            const key = `${hit.book}:${hit.uid || hit.title}`;
            byKey.set(key, { ...hit, turn: turnNumber });
        }
    };
    record(state?.opening?.loreHits, 0);
    for (const turn of Array.isArray(state?.turns) ? state.turns : []) {
        record(turn?.loreHits, Number(turn?.n) || 0);
    }
    return [...byKey.values()];
}

function loreSection(view) {
    const books = Array.isArray(view?.frozen?.lore?.books) ? view.frozen.lore.books.filter(Boolean) : [];
    const hits = collectLoreHits(view?.state);
    if (!books.length && !hits.length) return null;
    const body = hits.length
        ? h('ul', { class: 'bk-lore-hits', dataset: { bkLoreHits: 'true' } }, hits.map(hit => h('li', { class: 'bk-lore-hit' }, [
            h('div', { class: 'bk-lore-hit-head' }, [
                h('strong', { class: 'bk-lore-hit-title', 'data-i18n-ignore': 'true', text: hit.title }),
                h('span', { class: 'bk-badge bk-lore-hit-source', text: LORE_SOURCE_LABELS[hit.source] || 'Keyword' }),
            ]),
            h('span', { class: 'bk-quiet bk-lore-hit-book', 'data-i18n-ignore': 'true', text: hit.book }),
            hit.snippet ? h('p', { class: 'bk-lore-hit-snippet', 'data-i18n-ignore': 'true', text: hit.snippet }) : null,
        ].filter(Boolean))))
        : h('p', { class: 'bk-quiet', text: 'Attached Lorebooks are ready. Matching entries appear here when triggered.' });
    return h('div', { class: 'bk-journal-lore', dataset: { bkWidget: 'journal-lore' } }, [
        sectionTitle('Lore triggered'),
        body,
    ]);
}

export function collectWebSources(state) {
    const byUrl = new Map();
    const record = (sources, turnNumber) => {
        if (!Array.isArray(sources)) return;
        for (const source of sources) {
            const url = String(source?.url || '').trim();
            const title = String(source?.title || '').trim();
            if (!title || !/^https?:\/\/\S+$/i.test(url)) continue;
            if (!byUrl.has(url)) {
                byUrl.set(url, { title, url, query: String(source?.query || '').trim(), turn: turnNumber });
            }
        }
    };
    record(state?.opening?.webSources, 0);
    for (const turn of Array.isArray(state?.turns) ? state.turns : []) {
        record(turn?.webSources, Number(turn?.n) || 0);
    }
    return [...byUrl.values()];
}

function webSection(view) {
    const sources = collectWebSources(view?.state);
    if (!sources.length) return null;
    return h('details', { class: 'bk-journal-web', dataset: { bkWidget: 'journal-web' } }, [
        h('summary', { class: 'bk-web-citations-summary', text: sources.length === 1 ? 'Web sources (1)' : `Web sources (${sources.length})` }),
        h('ul', { class: 'bk-web-citations-list', 'data-i18n-ignore': 'true' }, sources.map(source => h('li', { class: 'bk-web-citation-item' }, [
            h('a', {
                class: 'bk-web-citation-link',
                href: source.url,
                target: '_blank',
                rel: 'noopener noreferrer',
                text: source.title,
            }),
        ]))),
    ]);
}

// Journal lines and clues, plus the people met and places seen when their own views are off.
export function notesPanel(view) {
    const views = trackerViews(view);
    const state = view?.state || {};
    const entries = Array.isArray(state.journal) ? state.journal : [];
    const facts = Array.isArray(state.revealedFacts) ? state.revealedFacts : [];
    const people = Array.isArray(state.cast) ? state.cast : [];
    const places = (Array.isArray(state.map?.nodes) ? state.map.nodes : []).filter(node => node?.visited && node.name);
    return h('div', { class: 'bk-log-page bk-notes', dataset: { bkLogPage: 'notes' } }, [
        views.journal ? sectionTitle('Journal') : null,
        views.journal ? listOrEmpty(entries, 'Nothing written down yet.') : null,
        views.clues ? sectionTitle('Clues') : null,
        views.clues ? listOrEmpty(facts.map(fact => fact?.text).filter(Boolean), 'No clues found yet.') : null,
        loreSection(view),
        webSection(view),
        !views.cast && people.length ? sectionTitle('People met') : null,
        !views.cast && people.length ? listOrEmpty(people.map(person => person.name), '') : null,
        !views.map && places.length ? sectionTitle('Places') : null,
        !views.map && places.length ? listOrEmpty(places.map(node => node.name), '') : null,
    ].filter(Boolean));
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
