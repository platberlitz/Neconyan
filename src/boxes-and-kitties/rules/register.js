import { ACT_HP_FACTOR, BATTLE_TIERS, ENEMY_TEMPLATES } from './tables/battle-v1.js';
import { generatedNpcName, stripNpcNamePrefix } from '../../../public/scripts/boxes-and-kitties/shared/display-names.js';

// The Campaign Register (plan 5.4): the live list of the people, places, foes,
// clocks, facts and things an own-world campaign has met. The model proposes
// entries in a short tail; code checks each one before it is kept, and every
// number (clock sizes, foe stats) comes from the rules tables, never the model.

export const REGISTER_EVENT_TYPES = Object.freeze([
    'npc.introduced',
    'npc.updated',
    'place.revealed',
    'scene.moved',
    'clock.started',
    'clock.ticked',
    'foe.statted',
    'fact.learned',
    'item.named',
]);

export const REGISTER_LIMITS = Object.freeze({
    name: 60,
    role: 60,
    look: 160,
    manner: 80,
    description: 200,
    fact: 240,
    people: 60,
    places: 40,
    openClocks: 4,
    facts: 80,
    items: 60,
    clockSizes: Object.freeze([4, 6, 8]),
    maxTick: 2,
});

const PLACE_KINDS = new Set(['indoors', 'outdoors']);
const CLOCK_DIRECTIONS = new Set(['up', 'down']);
const FOE_ROLES = new Set(Object.keys(ENEMY_TEMPLATES));
const RESERVED_IDS = new Set(['gm', 'pc', 'player', 'narrator', 'gm-avatar', 'npc-gm-avatar']);

export function emptyCampaignRegister() {
    return { people: {}, places: {}, clocks: {}, foes: {}, facts: [], items: {}, here: null };
}

function text(value, max) {
    const plain = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!plain) return '';
    return plain.length > max ? plain.slice(0, max).trim() : plain;
}

/** A stable id from a name: 'Lady Nahida' -> 'lady-nahida'. */
export function registerId(name) {
    return text(name, 120).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
}

function sameName(a, b) {
    return text(a, 120).normalize('NFC').toLowerCase() === text(b, 120).normalize('NFC').toLowerCase();
}

/** The old speech parser generated both this label and its ID from the tagged name. */
export function legacyImplicitName(person) {
    if (person?.implicit !== true || !person.id || RESERVED_IDS.has(person.id)) return '';
    const bare = stripNpcNamePrefix(person.name);
    return bare && !sameName(bare, person.name) && registerId(person.name) === person.id ? bare : '';
}

/** Foe numbers for a role, campaign tier and act, straight from the battle tables. */
export function foeStats(role, { tier = 'alley-cat', act = 1 } = {}) {
    const template = ENEMY_TEMPLATES[FOE_ROLES.has(role) ? role : 'skirmisher'];
    const tierRow = BATTLE_TIERS[tier] ?? BATTLE_TIERS['alley-cat'];
    const factor = ACT_HP_FACTOR[act] ?? ACT_HP_FACTOR[1];
    return {
        hp: Math.max(1, Math.round(template.hp * tierRow.enemyHp * factor)),
        guard: template.guard,
        accuracy: template.accuracy + tierRow.enemyAccuracy,
        speed: template.speed,
        defence: template.defence,
        morale: template.morale,
        threat: template.threat,
    };
}

const fail = (...errors) => ({ ok: false, data: null, errors });
const pass = data => ({ ok: true, data, errors: [] });

function personFields(data) {
    return {
        role: text(data.role, REGISTER_LIMITS.role),
        look: text(data.look, REGISTER_LIMITS.look),
        manner: text(data.manner, REGISTER_LIMITS.manner),
        where: text(data.where, REGISTER_LIMITS.name),
    };
}

const CHECKS = {
    'npc.introduced'(register, data, ctx) {
        const name = generatedNpcName(text(stripNpcNamePrefix(data.name), REGISTER_LIMITS.name));
        const id = registerId(data.id || name);
        if (!name || !id) return fail('no-name');
        if (RESERVED_IDS.has(id)) return fail('reserved-id');
        if (register.people[id]) return fail('duplicate-id');
        if (Object.values(register.people).some(person => sameName(stripNpcNamePrefix(person.name), name))) return fail('duplicate-name');
        if ((ctx.banned ?? []).some(word => sameName(word, name))) return fail('banned-name');
        if ((ctx.taken ?? []).some(word => sameName(word, name))) return fail('already-known');
        if (Object.keys(register.people).length >= REGISTER_LIMITS.people) return fail('too-many-people');
        const fields = personFields(data);
        return pass({ id, name, ...fields, ...(data.main ? { main: true } : {}), ...(data.implicit ? { implicit: true } : {}) });
    },
    'npc.updated'(register, data) {
        const id = String(data.id ?? '');
        if (!register.people[id]) return fail('unknown-person');
        const fields = Object.fromEntries(Object.entries(personFields(data)).filter(([, value]) => value));
        return Object.keys(fields).length ? pass({ id, ...fields }) : fail('nothing-changed');
    },
    'place.revealed'(register, data) {
        const name = text(data.name, REGISTER_LIMITS.name);
        const id = registerId(data.id || name);
        if (!name || !id) return fail('no-name');
        if (register.places[id] || Object.values(register.places).some(place => sameName(place.name, name))) return fail('duplicate-place');
        if (Object.keys(register.places).length >= REGISTER_LIMITS.places) return fail('too-many-places');
        const kind = String(data.kind ?? '').toLowerCase();
        return pass({
            id,
            name,
            description: text(data.description, REGISTER_LIMITS.description),
            ...(PLACE_KINDS.has(kind) ? { kind } : {}),
            mood: text(data.mood, REGISTER_LIMITS.manner),
        });
    },
    'scene.moved'(register, data) {
        const place = String(data.place ?? '');
        if (!register.places[place]) return fail('unknown-place');
        const people = [...new Set(Array.isArray(data.people) ? data.people : [])];
        if (people.some(id => !register.people[id])) return fail('unknown-person');
        return pass({ place, people });
    },
    'clock.started'(register, data) {
        const label = text(data.label, REGISTER_LIMITS.name);
        const id = registerId(data.id || label);
        if (!label || !id) return fail('no-label');
        if (register.clocks[id]) return fail('duplicate-clock');
        const open = Object.values(register.clocks).filter(clock => clock.filled < clock.size).length;
        if (open >= REGISTER_LIMITS.openClocks) return fail('too-many-clocks');
        const size = Number(data.size);
        if (!REGISTER_LIMITS.clockSizes.includes(size)) return fail('bad-size');
        const direction = CLOCK_DIRECTIONS.has(data.direction) ? data.direction : 'up';
        return pass({ id, label, size, direction });
    },
    'clock.ticked'(register, data, ctx) {
        const clock = register.clocks[String(data.id ?? '')];
        if (!clock) return fail('unknown-clock');
        if (clock.filled >= clock.size) return fail('clock-full');
        const amount = Number(data.amount ?? 1);
        if (!Number.isInteger(amount) || amount < 1 || amount > (ctx.maxTick ?? REGISTER_LIMITS.maxTick)) return fail('bad-amount');
        return pass({ id: clock.id, amount });
    },
    'foe.statted'(register, data, ctx) {
        const name = text(data.name, REGISTER_LIMITS.name);
        const id = registerId(data.id || name);
        if (!name || !id) return fail('no-name');
        if (register.foes[id]) return fail('duplicate-foe');
        const role = FOE_ROLES.has(data.role) ? data.role : 'skirmisher';
        return pass({ id, name, look: text(data.look, REGISTER_LIMITS.look), role, stats: foeStats(role, ctx) });
    },
    'fact.learned'(register, data) {
        const fact = text(data.text, REGISTER_LIMITS.fact);
        if (!fact) return fail('no-text');
        if (register.facts.some(entry => sameName(entry.text, fact))) return fail('duplicate-fact');
        if (register.facts.length >= REGISTER_LIMITS.facts) return fail('too-many-facts');
        return pass({ text: fact, source: text(data.source, REGISTER_LIMITS.name) || 'story' });
    },
    'item.named'(register, data) {
        const name = text(data.name, REGISTER_LIMITS.name);
        const id = registerId(data.id || name);
        if (!name || !id) return fail('no-name');
        if (register.items[id]) return fail('duplicate-item');
        if (Object.keys(register.items).length >= REGISTER_LIMITS.items) return fail('too-many-items');
        return pass({ id, name, kind: text(data.kind, REGISTER_LIMITS.role) });
    },
};

/** Checks one proposed entry against the Register as it stands. */
export function checkRegisterEvent(register, type, data, ctx = {}) {
    const check = CHECKS[type];
    if (!check) return fail('unknown-type');
    return check(register ?? emptyCampaignRegister(), data && typeof data === 'object' ? data : {}, ctx);
}

/** Applies a checked entry in place. The reducer is the only caller with logged data. */
export function applyRegisterEvent(register, type, data) {
    switch (type) {
        case 'npc.introduced':
            register.people[data.id] = { ...data };
            break;
        case 'npc.updated': {
            const person = register.people[data.id];
            if (person) Object.assign(person, data);
            break;
        }
        case 'place.revealed':
            register.places[data.id] = { ...data };
            break;
        case 'scene.moved':
            register.here = { place: data.place, people: [...data.people] };
            break;
        case 'clock.started':
            register.clocks[data.id] = { ...data, filled: 0 };
            break;
        case 'clock.ticked': {
            const clock = register.clocks[data.id];
            if (clock) clock.filled = Math.min(clock.size, clock.filled + data.amount);
            break;
        }
        case 'foe.statted':
            register.foes[data.id] = { ...data, stats: { ...data.stats } };
            break;
        case 'fact.learned':
            register.facts.push({ ...data });
            break;
        case 'item.named':
            register.items[data.id] = { ...data };
            break;
    }
    return register;
}

// Tail keys the scene reader may add after its scene lines.
const TAIL_KEYS = {
    newperson: 'npc.introduced',
    person: 'npc.updated',
    newplace: 'place.revealed',
    movedto: 'scene.moved',
    newclock: 'clock.started',
    tick: 'clock.ticked',
    foe: 'foe.statted',
    fact: 'fact.learned',
    item: 'item.named',
};

export const REGISTER_TAIL_LINES = Object.freeze([
    'newPerson: Name | role in a few words | one-line look | manner (someone named for the first time)',
    'person: Name | what changed about them',
    'newPlace: Name | one-line description | indoors or outdoors | mood',
    'movedTo: Place name | names of the people there, comma separated',
    'newClock: Label | 4, 6 or 8 | up or down (a countdown the story just started)',
    'tick: Clock label | 1 or 2',
    'foe: Name | one-line look | minion, skirmisher, caster, brute, elite or boss',
    'fact: one thing the hero learned',
    'item: Name | what kind of thing it is',
]);

const TAIL_LINE = /^[\s>*_`-]*([A-Za-z][A-Za-z ]{1,14}?)\s*[:=]\s*(.+)$/;

function byName(table, name) {
    const id = registerId(name);
    if (table[id]) return id;
    return Object.values(table).find(entry => sameName(entry.name ?? entry.label, name))?.id ?? id;
}

function personByName(table, name) {
    const id = registerId(name);
    if (Object.hasOwn(table, id)) return id;
    const exact = Object.values(table).filter(person => sameName(person.name, name));
    if (exact.length) return exact.length === 1 ? exact[0].id : '';
    const stripped = stripNpcNamePrefix(name);
    const repaired = Object.values(table).filter(person => sameName(stripNpcNamePrefix(person.name), stripped));
    if (repaired.length) return repaired.length === 1 ? repaired[0].id : '';
    return registerId(stripped);
}

/** Reads Register tail lines into proposed entries; the caller checks each one. */
export function parseRegisterLines(source, register = emptyCampaignRegister()) {
    const out = [];
    for (const line of String(source ?? '').split(/\r?\n/)) {
        const match = line.match(TAIL_LINE);
        if (!match) continue;
        const type = TAIL_KEYS[match[1].replace(/\s+/g, '').toLowerCase()];
        if (!type) continue;
        const parts = match[2].split('|').map(part => part.trim());
        switch (type) {
            case 'npc.introduced':
                out.push({ type, data: { name: generatedNpcName(parts[0]), role: parts[1], look: parts[2], manner: parts[3] } });
                break;
            case 'npc.updated':
                out.push({ type, data: { id: personByName(register.people, parts[0]), manner: parts[1] } });
                break;
            case 'place.revealed':
                out.push({ type, data: { name: parts[0], description: parts[1], kind: (parts[2] ?? '').toLowerCase(), mood: parts[3] } });
                break;
            case 'scene.moved':
                out.push({ type, data: { place: byName(register.places, parts[0]), people: (parts[1] ?? '').split(',').map(name => name.trim()).filter(Boolean).map(name => personByName(register.people, name)) } });
                break;
            case 'clock.started':
                out.push({ type, data: { label: parts[0], size: Number(parts[1]), direction: (parts[2] ?? '').toLowerCase() } });
                break;
            case 'clock.ticked':
                out.push({ type, data: { id: byName(register.clocks, parts[0]), amount: Number(parts[1] ?? 1) } });
                break;
            case 'foe.statted':
                out.push({ type, data: { name: parts[0], look: parts[1], role: (parts[2] ?? '').toLowerCase() } });
                break;
            case 'fact.learned':
                out.push({ type, data: { text: match[2].trim() } });
                break;
            case 'item.named':
                out.push({ type, data: { name: parts[0], kind: parts[1] } });
                break;
        }
    }
    return out;
}

/** Someone who speaks but is not in the Register yet is introduced by the name they spoke under. */
export function implicitIntroductions(lines, register, known = {}) {
    const out = [];
    const seen = new Set();
    for (const line of lines ?? []) {
        if (line?.tag !== 'say' && line?.tag !== 'aside') continue;
        const id = String(line.speaker ?? '');
        if (!id || RESERVED_IDS.has(id) || Object.hasOwn(known, id) || register?.people?.[id] || seen.has(id)) continue;
        const name = generatedNpcName(text(stripNpcNamePrefix(line.speakerName), REGISTER_LIMITS.name));
        if (!name) continue;
        seen.add(id);
        out.push({ type: 'npc.introduced', data: { id, name, implicit: true } });
    }
    return out;
}

/** Checks proposed entries in order against a working copy, keeping only the ones that pass. */
export function checkedRegisterEvents(register, proposals, ctx = {}) {
    const working = structuredClone(register ?? emptyCampaignRegister());
    const kept = [];
    const dropped = [];
    for (const proposal of proposals ?? []) {
        const verdict = checkRegisterEvent(working, proposal?.type, proposal?.data, ctx);
        if (!verdict.ok) {
            dropped.push({ type: proposal?.type, errors: verdict.errors });
            continue;
        }
        applyRegisterEvent(working, proposal.type, verdict.data);
        kept.push({ type: proposal.type, data: verdict.data });
    }
    return { events: kept, dropped, register: working };
}
