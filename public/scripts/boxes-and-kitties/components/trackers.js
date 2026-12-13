import { h, icon, sectionTitle } from '../ui.js';
import { setImageSource } from '../../loaded-images.js';
import { DISPOSITIONS, dispositionLabel, logPages, peopleHere, trackerViews, translate, worldClock } from './world-status.js';
export { DISPOSITIONS, dispositionLabel, logPages, peopleHere, trackerViews, worldClock };

const SVG = 'http://www.w3.org/2000/svg';
const KIND_RULES = [
    ['tavern', /\b(tavern|inn|pub|bar|alehouse|saloon|cantina|lounge|diner)\b/i],
    ['market', /\b(market|bazaar|shop|store|stall|square|plaza|arcade|exchange|emporium)\b/i],
    ['shrine', /\b(shrine|temple|chapel|church|cathedral|altar|sanctuary|abbey|crypt)\b/i],
    ['vault', /\b(vault|bank|treasury|safe|cellar|dungeon|prison|cell|bunker|tomb)\b/i],
    ['workshop', /\b(workshop|forge|smithy|foundry|lab|laboratory|garage|factory|mill|engine|dockyard)\b/i],
    ['study', /\b(study|library|archive|office|parlour|parlor|conservatory|observatory|gallery)\b/i],
    ['hall', /\b(hall|manor|palace|keep|castle|court|chamber|throne|estate|hotel|station|terminal)\b/i],
    ['garden', /\b(garden|orchard|greenhouse|courtyard|park|meadow|glade|grove)\b/i],
    ['forest', /\b(forest|wood|woods|thicket|jungle|wilds|copse|marsh|swamp|bog|fen)\b/i],
    ['river', /\b(river|brook|stream|bridge|canal|ford|creek|well|falls|waterfall)\b/i],
    ['coast', /\b(coast|dock|docks|harbour|harbor|pier|wharf|quay|port|bay|beach|shore|cove|island|isla|ship|deck)\b/i],
    ['mountain', /\b(mountain|peak|cliff|ridge|pass|crag|cave|cavern|mine|quarry|summit|overlook)\b/i],
    ['ruins', /\b(ruin|ruins|wreck|crater|ash|wastes|barren|abandoned|graveyard|cemetery)\b/i],
    ['camp', /\b(camp|encampment|outpost|post|watch|tent|bonfire|clearing|trailhead)\b/i],
    ['street', /\b(street|road|lane|alley|avenue|crossroads|gate|highway|track|line|carriage|train)\b/i],
];
const KIND_ICONS = {
    tavern: 'fa-fire', market: 'fa-scale-balanced', shrine: 'fa-star', vault: 'fa-lock',
    workshop: 'fa-wrench', study: 'fa-book', hall: 'fa-house', garden: 'fa-seedling',
    forest: 'fa-paw', river: 'fa-droplet', coast: 'fa-compass', mountain: 'fa-flag',
    ruins: 'fa-ghost', camp: 'fa-signs-post', street: 'fa-route', interior: 'fa-door-open',
};

export function inferPlaceKind(name) {
    const s = String(name || '');
    for (const [kind, re] of KIND_RULES) if (re.test(s)) return kind;
    return 'interior';
}

export function dispositionStep(word) {
    const index = DISPOSITIONS.indexOf(String(word || ''));
    return index === -1 ? 2 : index;
}

export function relationshipMeter(word) {
    const step = dispositionStep(word);
    const label = dispositionLabel(word);
    return h('div', { class: 'bk-bond bk-rel-meter', dataset: { bkDisposition: DISPOSITIONS[step] } }, [
        h('span', { class: 'bk-bond-steps', role: 'img', 'aria-label': `${label}, step ${step + 1} of 5` }, DISPOSITIONS.map((_, i) => h('span', { class: 'bk-bond-step', dataset: { bkOn: String(i <= step) } }))),
        h('span', { class: 'bk-bond-word', text: label }),
    ]);
}

function initialOf(name) {
    return String(name || '?').trim().replace(/^the\s+/i, '').charAt(0).toUpperCase() || '?';
}

function spriteUrlFor(person, view) {
    const id = person?.id;
    const raw = person?.portrait
        || person?.sprite
        || (id ? (view?.art?.actorSprites?.[`cast:${id}`] || view?.art?.actorSprites?.[id] || view?.art?.sprites?.[id]) : '');
    if (typeof raw !== 'string' || !raw.trim()) return '';
    const trimmed = raw.trim();
    if (/^(?:https?:\/\/|\/|data:image\/)/i.test(trimmed)) return trimmed;
    if (/^api\/boxes-and-kitties\/(?:art\/asset\/[a-z0-9-]{1,64}|campaigns\/[a-z2-7]{20}\/assets\/[a-z0-9._-]{1,80})/i.test(trimmed)) {
        return `/${trimmed}`;
    }
    return '';
}

function personMedallion(person, view, alive) {
    const url = spriteUrlFor(person, view);
    const disp = alive ? DISPOSITIONS[dispositionStep(person.disposition)] : 'fallen';
    if (url) {
        const img = h('img', { class: 'bk-npc-portrait', alt: '', decoding: 'async', draggable: 'false' });
        setImageSource(img, url);
        return h('span', { class: 'bk-person-mark bk-npc-medallion', 'aria-hidden': 'true', dataset: { bkDisposition: disp, bkHasPortrait: 'true' } }, [img]);
    }
    return h('span', { class: 'bk-person-mark bk-npc-medallion', 'aria-hidden': 'true', dataset: { bkDisposition: disp }, text: initialOf(person.name) });
}

function personDetails(person) {
    const notes = [person?.note, person?.stance, person?.trait].filter(x => typeof x === 'string' && x.trim()).map(x => x.trim());
    if (!notes.length) return null;
    return h('details', { class: 'bk-npc-details' }, [
        h('summary', { class: 'bk-npc-summary', text: 'Notes' }),
        h('div', { class: 'bk-npc-body', 'data-i18n-ignore': 'true' }, notes.map(line => h('p', { text: line }))),
    ]);
}

function personRow(person, view) {
    const alive = person.alive !== false;
    return h('li', { class: 'bk-person bk-npc-card', dataset: { bkAlive: String(alive), bkPresent: String(Boolean(person.present)), bkNpc: String(person.id || '') } }, [
        personMedallion(person, view, alive),
        h('div', { class: 'bk-person-text bk-npc-text' }, [
            h('div', { class: 'bk-npc-head' }, [
                h('strong', { class: 'bk-person-name', text: person.name, 'data-i18n-ignore': 'true' }),
                !alive ? h('span', { class: 'bk-badge bk-person-fallen', text: 'Fallen' }) : null,
                alive && person.present ? h('span', { class: 'bk-badge bk-person-here', text: 'Here now' }) : null,
            ].filter(Boolean)),
            person.role ? h('span', { class: 'bk-quiet bk-person-role', text: person.role, 'data-i18n-ignore': 'true' }) : null,
            alive ? relationshipMeter(person.disposition) : null,
            personDetails(person),
        ].filter(Boolean)),
    ]);
}

function castOrder(people) {
    const rank = p => (p.alive === false ? 2 : p.present ? 0 : 1);
    return [...people].sort((a, b) => rank(a) - rank(b));
}

let priorityCounter = 0;

function nextPriorityRequestId() {
    priorityCounter += 1;
    if (typeof globalThis.crypto?.randomUUID === 'function') {
        return `pri-${globalThis.crypto.randomUUID()}`;
    }
    return `pri-${Date.now().toString(36)}-${priorityCounter.toString(36)}`;
}

function invitedCastRow(member, { priorityId, canPrioritise, onTogglePriority }) {
    const isPriority = priorityId === member.id;
    const thumb = member.portraitUrl
        ? (() => {
            const img = h('img', { class: 'bk-invited-cast-avatar', alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' });
            setImageSource(img, member.portraitUrl);
            return img;
        })()
        : h('span', { class: 'bk-invited-cast-avatar bk-invited-cast-initials', 'aria-hidden': 'true', text: String(member.name || '?').slice(0, 2).toUpperCase() });
    const priorityBtn = (canPrioritise && member.role !== 'starter')
        ? h('button', {
            type: 'button',
            class: isPriority ? 'menu_button menu_button_primary bk-button bk-priority-btn' : 'menu_button bk-button bk-priority-btn',
            'aria-pressed': isPriority ? 'true' : 'false',
            dataset: { bkPriorityGuest: member.id },
            onclick: event => onTogglePriority(isPriority ? null : member.id, event.currentTarget),
        }, [
            icon(isPriority ? 'fa-star' : 'fa-wand-sparkles'),
            h('span', { text: isPriority ? 'Prioritised' : 'Prioritise next' }),
        ])
        : null;
    return h('li', {
        class: isPriority ? 'bk-person bk-invited-cast-row is-priority' : 'bk-person bk-invited-cast-row',
        dataset: { bkGuestId: member.id, bkCastRole: member.role || 'guest' },
    }, [
        h('div', { class: 'bk-invited-cast-head' }, [
            thumb,
            h('div', { class: 'bk-invited-cast-info' }, [
                h('strong', { class: 'bk-person-name', 'data-i18n-ignore': 'true', text: member.name || 'Character' }),
                h('span', { class: 'bk-quiet bk-invited-cast-role', text: member.role === 'starter' ? 'Starter' : 'Rotating guest' }),
            ]),
            priorityBtn,
        ].filter(Boolean)),
        member.description ? h('p', { class: 'bk-person-note', 'data-i18n-ignore': 'true', text: member.description.slice(0, 140) }) : null,
    ].filter(Boolean));
}

export function castPanel(view, { api = null, onPriorityChange = null } = {}) {
    const people = Array.isArray(view?.state?.cast) ? view.state.cast : [];
    const invited = view?.invitedCast && view.invitedCast.count > 0 ? view.invitedCast : null;
    const sections = [
        sectionTitle('People you have met'),
        people.length
            ? h('ul', { class: 'bk-people bk-npc-grid', 'aria-label': translate('Cast', 'scoped.cast.title') }, castOrder(people).map(p => personRow(p, view)))
            : h('p', { class: 'bk-quiet', text: 'No one met yet. People you meet join this list with how they feel about you.' }),
    ];

    if (invited) {
        const rawPriority = view?.state?.castPriority;
        let currentPriority = (typeof rawPriority === 'string' ? rawPriority : rawPriority?.guestId) || invited.priorityId || null;
        let members = Array.isArray(invited.members) ? [...invited.members] : [];
        let nextCursor = invited.next || null;
        let busy = false;
        const canPrioritise = Boolean(api && view?.id && view?.state?.status === 'active' && !view?.state?.parked);
        const listEl = h('ul', { class: 'bk-people bk-invited-cast-list', 'aria-label': 'Invited library cast' });
        const statusEl = h('p', { class: 'bk-quiet bk-invited-cast-note', text: 'Guests rotate in naturally. Prioritise one guest to bring them into an upcoming scene.' });
        const moreBtn = h('button', {
            type: 'button',
            class: 'menu_button bk-button bk-invited-cast-more',
            hidden: !nextCursor,
            text: 'Load more',
        });

        const renderInvited = () => {
            listEl.replaceChildren(...members.map(member => invitedCastRow(member, {
                priorityId: currentPriority,
                canPrioritise,
                onTogglePriority: async (guestId, btn) => {
                    if (busy || !api) return;
                    busy = true;
                    if (btn) btn.disabled = true;
                    try {
                        const result = await api.setCampaignCastPriority(view.id, {
                            seq: view.state.seq,
                            requestId: nextPriorityRequestId(),
                            guestId,
                        });
                        currentPriority = result?.priorityId ?? guestId;
                        renderInvited();
                        onPriorityChange?.(result);
                    } catch (err) {
                        statusEl.textContent = err?.message || 'Could not update guest priority.';
                    } finally {
                        busy = false;
                        if (btn) btn.disabled = false;
                    }
                },
            })));
            moreBtn.hidden = !nextCursor;
        };

        moreBtn.addEventListener('click', async () => {
            if (busy || !nextCursor || !api) return;
            busy = true;
            moreBtn.disabled = true;
            try {
                const page = await api.campaignCast(view.id, { cursor: nextCursor, limit: 48 });
                if (Array.isArray(page?.members)) {
                    const seen = new Set(members.map(m => m.id));
                    for (const item of page.members) {
                        if (!seen.has(item.id)) {
                            members.push(item);
                            seen.add(item.id);
                        }
                    }
                }
                nextCursor = page?.next || null;
                renderInvited();
            } catch (err) {
                statusEl.textContent = err?.message || 'Could not load more invited cast.';
            } finally {
                busy = false;
                moreBtn.disabled = false;
            }
        });

        renderInvited();
        sections.push(
            h('div', { class: 'bk-invited-cast-section', dataset: { bkInvitedCastCount: String(invited.count) } }, [
                sectionTitle(`Invited cast (${invited.count})`),
                statusEl,
                listEl,
                moreBtn,
            ]),
        );
    }

    return h('div', { class: 'bk-log-page bk-cast bk-npc-panel', dataset: { bkLogPage: 'cast' } }, sections);
}

export function layoutMap(map) {
    const nodes = Array.isArray(map?.nodes) ? map.nodes.filter(n => n && typeof n.key === 'string') : [];
    const keys = new Set(nodes.map(n => n.key));
    const links = (Array.isArray(map?.links) ? map.links : []).filter(l => Array.isArray(l) && keys.has(l[0]) && keys.has(l[1]) && l[0] !== l[1]);
    const near = new Map(nodes.map(n => [n.key, []]));
    for (const [a, b] of links) { near.get(a).push(b); near.get(b).push(a); }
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
    for (const n of nodes) (rows[depth.get(n.key)] ??= []).push(n);
    const width = 260;
    const rowHeight = 84;
    const placed = new Map();
    rows.forEach((items, i) => items.forEach((n, col) => placed.set(n.key, { ...n, x: Math.round(((col + 0.5) / items.length) * width), y: 24 + i * rowHeight, span: width / items.length })));
    return { width, height: Math.max(1, rows.length) * rowHeight, nodes: [...placed.values()], links: links.map(([a, b]) => [placed.get(a), placed.get(b)]) };
}

export function labelLines(name, span) {
    const max = Math.max(6, Math.floor((span - 8) / 6.6));
    const lines = [''];
    for (const word of String(name || '').split(/\s+/).filter(Boolean)) {
        const line = lines[lines.length - 1];
        if (!line) lines[lines.length - 1] = word;
        else if (`${line} ${word}`.length <= max) lines[lines.length - 1] = `${line} ${word}`;
        else lines.push(word);
    }
    const kept = lines.slice(0, 2).map(l => (l.length > max ? `${l.slice(0, max - 1)}…` : l));
    if (lines.length > 2 && kept[1] && !kept[1].endsWith('…')) kept[1] = `${kept[1].slice(0, Math.max(1, max - 1))}…`;
    return kept.filter(Boolean);
}

function svg(tag, attrs = {}, children = []) {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    for (const c of children) el.append(c);
    return el;
}

function terrainBackdropSvg() {
    return svg('svg', { class: 'bk-vm-backdrop', viewBox: '0 0 320 200', preserveAspectRatio: 'none', 'aria-hidden': 'true', focusable: 'false' }, [
        svg('path', { d: 'M-10 155 Q70 118 145 142 T330 128', class: 'bk-vm-contour' }),
        svg('path', { d: 'M-10 92 Q90 66 172 90 T330 74', class: 'bk-vm-contour' }),
        svg('path', { d: 'M-10 42 Q105 18 195 44 T330 30', class: 'bk-vm-contour' }),
        svg('path', { d: 'M30 190 Q110 140 165 100 T285 18', class: 'bk-vm-contour is-trail' }),
    ]);
}

function compassRoseSvg() {
    const rose = svg('svg', { class: 'bk-vm-compass', viewBox: '0 0 42 42', width: '42', height: '42', 'aria-hidden': 'true', focusable: 'false' }, [
        svg('circle', { cx: 21, cy: 21, r: 18, class: 'bk-vm-compass-ring' }),
        svg('polygon', { points: '21,5 24,18 21,21 18,18', class: 'bk-vm-compass-north' }),
        svg('polygon', { points: '21,37 24,24 21,21 18,24', class: 'bk-vm-compass-point' }),
        svg('polygon', { points: '37,21 24,24 21,21 24,18', class: 'bk-vm-compass-point' }),
        svg('polygon', { points: '5,21 18,24 21,21 18,18', class: 'bk-vm-compass-point' }),
        svg('circle', { cx: 21, cy: 21, r: 2.5, class: 'bk-vm-compass-hub' }),
    ]);
    const n = svg('text', { x: 21, y: 4.5, class: 'bk-vm-compass-n' });
    n.textContent = 'N';
    rose.append(n);
    return rose;
}

function mapDrawing(layout) {
    const drawing = svg('svg', { viewBox: `0 0 ${layout.width} ${layout.height}`, class: 'bk-map-drawing bk-vm-svg', 'aria-hidden': 'true', focusable: 'false' });
    for (const [a, b] of layout.links) {
        drawing.append(svg('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: a.visited && b.visited ? 'bk-map-road' : 'bk-map-road is-unknown' }));
    }
    for (const n of layout.nodes) {
        const place = n.visited ? (n.current ? 'current' : 'visited') : 'unknown';
        const g = svg('g', { class: 'bk-map-node bk-vm-node', 'data-bk-place': place, 'data-bk-kind': n.visited ? inferPlaceKind(n.name) : 'unknown' });
        if (n.current) {
            g.append(svg('circle', { cx: n.x, cy: n.y, r: 16, class: 'bk-map-ring bk-vm-ring' }));
            g.append(svg('path', { d: `M ${n.x} ${n.y - 17} C ${n.x - 6} ${n.y - 17}, ${n.x - 9} ${n.y - 10}, ${n.x} ${n.y - 2} C ${n.x + 9} ${n.y - 10}, ${n.x + 6} ${n.y - 17}, ${n.x} ${n.y - 17} Z`, class: 'bk-vm-pin' }));
        }
        g.append(svg('circle', { cx: n.x, cy: n.y, r: n.visited ? 10 : 9, class: 'bk-map-dot' }));
        if (!n.visited) {
            const mark = svg('text', { x: n.x, y: n.y + 4, class: 'bk-map-mark' });
            mark.textContent = '?';
            g.append(mark);
        } else {
            const label = svg('text', { x: n.x, y: n.y + 31, class: 'bk-map-label' });
            labelLines(n.name, n.span).forEach((line, i) => {
                const part = svg('tspan', { x: n.x, dy: i ? 14 : 0 });
                part.textContent = line;
                label.append(part);
            });
            g.append(label);
        }
        drawing.append(g);
    }
    return drawing;
}

export function mapPanel(view) {
    const layout = layoutMap(view?.state?.map || { nodes: [], links: [] });
    const places = layout.nodes.filter(n => n.visited);
    const doors = layout.nodes.length - places.length;
    const here = places.find(n => n.current);
    if (!places.length) {
        return h('div', { class: 'bk-log-page bk-map bk-vm', dataset: { bkLogPage: 'map' } }, [
            sectionTitle('Map'),
            h('p', { class: 'bk-quiet', text: 'The map fills in as you travel.' }),
        ]);
    }
    const doorsLine = doors === 1 ? '1 way not yet explored' : `${doors} ways not yet explored`;
    const summary = [here ? `You are at ${here.name}.` : '', places.length === 1 ? '1 place visited.' : `${places.length} places visited.`, doors ? `${doorsLine}.` : ''].filter(Boolean).join(' ');
    return h('div', { class: 'bk-log-page bk-map bk-vm', dataset: { bkLogPage: 'map' } }, [
        h('div', { class: 'bk-vm-header' }, [sectionTitle('Map'), here ? h('span', { class: 'bk-vm-sub', 'data-i18n-ignore': 'true', text: here.name }) : null].filter(Boolean)),
        h('div', { class: 'bk-vm-sheet' }, [
            terrainBackdropSvg(),
            compassRoseSvg(),
            h('figure', { class: 'bk-map-figure bk-vm-figure', role: 'img', 'aria-label': summary, 'data-i18n-ignore': 'true' }, [mapDrawing(layout)]),
            h('div', { class: 'bk-vm-legend', 'aria-hidden': 'true' }, [
                h('span', { class: 'bk-vm-key' }, [h('i', { class: 'bk-vm-swatch is-here' }), h('span', { text: 'Here' })]),
                h('span', { class: 'bk-vm-key' }, [h('i', { class: 'bk-vm-swatch is-seen' }), h('span', { text: 'Visited' })]),
                doors ? h('span', { class: 'bk-vm-key' }, [h('i', { class: 'bk-vm-swatch is-unseen' }), h('span', { text: 'Unexplored' })]) : null,
            ].filter(Boolean)),
        ]),
        h('ul', { class: 'bk-map-places bk-vm-grid', 'aria-label': 'Places visited' }, places.map((n) => {
            const kind = inferPlaceKind(n.name);
            return h('li', { class: 'bk-vm-card', dataset: { bkPlace: n.current ? 'current' : 'visited', bkKind: kind } }, [
                icon(n.current ? 'fa-location-dot' : (KIND_ICONS[kind] || 'fa-map')),
                h('span', { text: n.name, 'data-i18n-ignore': 'true' }),
                n.current ? h('span', { class: 'bk-badge bk-map-here', text: 'You are here' }) : null,
            ]);
        })),
        doors ? h('p', { class: 'bk-quiet bk-map-doors', text: doorsLine }) : null,
    ]);
}

function listOrEmpty(items, empty) {
    return items.length ? h('ul', { class: 'bk-journal-list', 'data-i18n-ignore': 'true' }, items.map(item => h('li', { text: String(item) }))) : h('p', { class: 'bk-quiet', text: empty });
}

const LORE_LABELS = { constant: 'Always on', keyword: 'Keyword', pathfinder: 'Pawthfinder', jev: 'Jev' };

export function collectLoreHits(state) {
    const byKey = new Map();
    const record = (hits, turn) => {
        if (!Array.isArray(hits)) return;
        for (const hit of hits) if (hit?.book && hit?.title) byKey.set(`${hit.book}:${hit.uid || hit.title}`, { ...hit, turn });
    };
    record(state?.opening?.loreHits, 0);
    for (const t of Array.isArray(state?.turns) ? state.turns : []) record(t?.loreHits, Number(t?.n) || 0);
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
                h('span', { class: 'bk-badge bk-lore-hit-source', text: LORE_LABELS[hit.source] || 'Keyword' }),
            ]),
            h('span', { class: 'bk-quiet bk-lore-hit-book', 'data-i18n-ignore': 'true', text: hit.book }),
            hit.snippet ? h('p', { class: 'bk-lore-hit-snippet', 'data-i18n-ignore': 'true', text: hit.snippet }) : null,
        ].filter(Boolean))))
        : h('p', { class: 'bk-quiet', text: 'Attached Lorebooks are ready. Matching entries appear here when triggered.' });
    return h('div', { class: 'bk-journal-lore bk-jr-card', dataset: { bkWidget: 'journal-lore' } }, [sectionTitle('Lore triggered'), body]);
}

export function collectWebSources(state) {
    const byUrl = new Map();
    const record = (sources, turn) => {
        if (!Array.isArray(sources)) return;
        for (const s of sources) {
            const url = String(s?.url || '').trim();
            const title = String(s?.title || '').trim();
            if (title && /^https?:\/\/\S+$/i.test(url) && !byUrl.has(url)) byUrl.set(url, { title, url, query: String(s?.query || '').trim(), turn });
        }
    };
    record(state?.opening?.webSources, 0);
    for (const t of Array.isArray(state?.turns) ? state.turns : []) record(t?.webSources, Number(t?.n) || 0);
    return [...byUrl.values()];
}

function webSection(view) {
    const sources = collectWebSources(view?.state);
    if (!sources.length) return null;
    return h('details', { class: 'bk-journal-web bk-jr-card', dataset: { bkWidget: 'journal-web' } }, [
        h('summary', { class: 'bk-web-citations-summary', text: sources.length === 1 ? 'Web sources (1)' : `Web sources (${sources.length})` }),
        h('ul', { class: 'bk-web-citations-list', 'data-i18n-ignore': 'true' }, sources.map(s => h('li', { class: 'bk-web-citation-item' }, [
            h('a', { class: 'bk-web-citation-link', href: s.url, target: '_blank', rel: 'noopener noreferrer', text: s.title }),
        ]))),
    ]);
}

export function notesPanel(view) {
    const views = trackerViews(view);
    const state = view?.state || {};
    const entries = Array.isArray(state.journal) ? state.journal : [];
    const facts = Array.isArray(state.revealedFacts) ? state.revealedFacts : [];
    const people = Array.isArray(state.cast) ? state.cast : [];
    const places = (Array.isArray(state.map?.nodes) ? state.map.nodes : []).filter(n => n?.visited && n.name);
    return h('div', { class: 'bk-log-page bk-notes bk-jr', dataset: { bkLogPage: 'notes' } }, [
        views.journal ? h('section', { class: 'bk-jr-card bk-jr-journal' }, [sectionTitle('Journal'), listOrEmpty(entries, 'Nothing written down yet.')]) : null,
        views.clues ? h('section', { class: 'bk-jr-card bk-jr-clues' }, [sectionTitle('Clues'), listOrEmpty(facts.map(f => f?.text).filter(Boolean), 'No clues found yet.')]) : null,
        loreSection(view),
        webSection(view),
        !views.cast && people.length ? h('section', { class: 'bk-jr-card' }, [sectionTitle('People met'), listOrEmpty(people.map(p => p.name), '')]) : null,
        !views.map && places.length ? h('section', { class: 'bk-jr-card' }, [sectionTitle('Places'), listOrEmpty(places.map(n => n.name), '')]) : null,
    ].filter(Boolean));
}
