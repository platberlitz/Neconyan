import { publicKamigeEffects } from '../rules/kamige.js';
import { publicDecisionWords, publicKamige } from './public-kamige.js';
import { RECENT_TURNS_KEPT, TRACKER_VIEWS } from '../rules/constants.js';
import { clone } from '../rules/canonical.js';
import { canonicalNpcName, stripNpcNamePrefix } from '../../../public/scripts/boxes-and-kitties/shared/display-names.js';
import { normaliseProseSettings } from '../prompts/banned-names.js';
import { cloneStorySettings } from '../prompts/story-controls.js';
import { normaliseTropeGuardSettings } from '../prompts/trope-guard.js';
import { normaliseAutoArtSettings } from '../art/qig.js';
import { isArtPlaceholder } from '../art/match.js';
import { personaModeOf } from '../narrative-policy.js';
import { SKILLS, STATUSES, TIERS, LENGTHS } from '../rules/tables/v1.js';
import { publicSheetEntries } from '../rules/persona-sheet-view.js';
import { canChangeCampaignLength, chapterOffers, chapterRecovery, effectiveLengthId, effectiveLimits, isPastTurnCap } from '../rules/arc.js';
import { dispositionWord } from './state.js';
import { publicBattle, publicBattleSummary, publicCard, publicParty, publicPowers } from './public-battle.js';
import { publicStageProp } from '../stage-prop-html.js';
import { isCustomWorld, knownGenre, styleFor } from '../genres.js';
import { signatureFor } from '../rules/signature.js';
import { publicCheck } from '../rules/check-record.js';
import { offeredTalks } from '../rules/dialogue.js';
import { publicAdventure, publicItemActs, publicTurnTalk } from './public-adventure.js';
import { publicTrade } from './public-trade.js';
import { actBreakLevel, publicLevels } from './public-levels.js';
import { optInView } from '../rules/opt-ins.js';

/**
 * The browser-facing view of a campaign. Every field is copied by name from an
 * allow-list, so sealed tables, the seed, NPC secrets and prompt caches never
 * leave the server even when new fields are added to state or world.
 */

function text(value, fallback = '') {
    return typeof value === 'string' ? value : fallback;
}

function publicItem(item) {
    return {
        key: text(item?.key),
        name: text(item?.name),
        tags: Array.isArray(item?.tags) ? item.tags.map(String) : [],
        bonus: item?.bonus ? { skill: text(item.bonus.skill), value: Number(item.bonus.value) || 0 } : null,
        uses: Number.isInteger(item?.uses) ? item.uses : null,
        consumable: typeof item?.consumable === 'string' ? item.consumable : null,
        damaged: !!item?.damaged,
    };
}

function publicSheet(sheet) {
    if (!sheet) {
        return null;
    }
    return {
        name: text(sheet.name),
        look: text(sheet.look),
        archetype: sheet.archetype ?? null,
        attributes: { ...sheet.attributes },
        skills: Object.fromEntries(Object.keys(SKILLS).map(id => [id, Number(sheet.skills?.[id]) || 0])),
        health: { now: sheet.health?.now ?? 0, max: sheet.health?.max ?? 0 },
        resolve: { now: sheet.resolve?.now ?? 0, max: sheet.resolve?.max ?? 0 },
        supplies: sheet.supplies ?? 0,
        statuses: (sheet.statuses ?? []).map(status => ({
            id: status.id,
            label: STATUSES[status.id]?.label ?? status.id,
            since: status.since ?? null,
        })),
        scars: (sheet.scars ?? []).map(scar => ({ group: scar.group, source: scar.source ?? null, turn: scar.turn ?? null })),
        inventory: (sheet.inventory ?? []).map(publicItem),
        secondWinds: sheet.secondWinds ?? 0,
        // A persona sheet's words and ratings (plan 8.7); absent for campaigns without one.
        ...publicSheetEntries(sheet),
    };
}

function publicChoice(choice) {
    const view = {
        id: choice.id,
        text: text(choice.text),
        skill: choice.skill,
        band: choice.band,
        risk: choice.risk,
        kind: choice.kind ?? 'act',
        stakes: [...(choice.stakes ?? [])],
        reward: [...(choice.reward ?? [])],
        target: choice.target,
        chance: choice.chance,
        modifiers: (choice.modifiers ?? []).map(modifier => ({
            source: String(modifier.source),
            value: Number(modifier.value) || 0,
            ...(typeof modifier.label === 'string' && /^(speciality|perk|weakness|trait):/.test(String(modifier.source)) ? { label: modifier.label.slice(0, 40) } : {}),
        })),
        npc: choice.npc ?? null,
        item: choice.item ?? null,
        source: choice.source ?? null,
    };
    if (choice.card) {
        view.card = publicCard(choice.card);
    }
    if (choice.encounterId) {
        view.encounterId = choice.encounterId;
        view.frame = choice.frame ?? null;
    }
    if (choice.press) view.press = text(choice.press);
    if (choice.hearing) view.hearing = { route: choice.hearing.route ?? null, ...(choice.hearing.price ? { price: choice.hearing.price } : {}) };
    if (choice.lead) {
        // Which lead and which way past its lock; never what the lock needs.
        view.lead = {
            id: text(choice.lead.id),
            route: choice.lead.route === 'costly' ? 'costly' : 'skill',
            ...(Array.isArray(choice.lead.costs) ? { costs: choice.lead.costs.map(cost => ({ type: text(cost.type), value: Number(cost.value) || 0 })) } : {}),
        };
    }
    if (choice.line && typeof choice.line === 'object') {
        // A conversation line: which line it is and whether it is newly offered; never what it leads to.
        view.line = { topic: text(choice.line.topic), new: choice.line.new === true };
    }
    if (choice.kind === 'talk') view.talk = { new: choice.talk?.new === true, ...(choice.talk?.role ? { role: choice.talk.role } : {}) };
    return view;
}

function publicTurnSet(set) {
    return {
        set: set.set,
        source: set.source ?? null,
        burned: !!set.burned,
        choices: (set.choices ?? []).map(choice => ({
            id: choice.id,
            text: text(choice.text),
            skill: choice.skill,
            band: choice.band,
            risk: choice.risk,
            kind: choice.kind ?? 'act',
            target: choice.target,
        })),
    };
}

const LINE_TAGS = new Set(['narrate', 'say', 'aside', 'player']);

/** Typed narration lines for the browser; null when the entry has none. */
export function publicLines(lines) {
    if (!Array.isArray(lines)) return null;
    return lines.filter(line => LINE_TAGS.has(line?.tag)).map(line => {
        const out = { tag: line.tag };
        if (line.tag === 'say' || line.tag === 'player') {
            out.speaker = text(line.speaker) || (line.tag === 'player' ? 'pc' : '');
            if (text(line.speakerName)) out.speakerName = text(line.speakerName);
            out.expression = text(line.expression) || 'neutral';
        } else if (line.tag === 'aside') {
            if (text(line.speaker)) {
                out.speaker = text(line.speaker);
                if (text(line.speakerName)) out.speakerName = text(line.speakerName);
                out.expression = text(line.expression) || 'neutral';
            } else if (text(line.expression)) {
                out.expression = text(line.expression);
            }
        } else if (line.tag === 'narrate' && text(line.expression)) {
            out.expression = text(line.expression);
        }
        out.text = text(line.text);
        return out;
    });
}

const LORE_SOURCES = new Set(['constant', 'keyword', 'pathfinder', 'jev']);

function publicLoreHits(hits) {
    if (!Array.isArray(hits) || !hits.length) return [];
    return hits.slice(0, 12).map(hit => ({
        book: text(hit?.book).slice(0, 120),
        uid: hit?.uid ?? null,
        title: text(hit?.title).slice(0, 120),
        source: LORE_SOURCES.has(hit?.source) ? hit.source : 'keyword',
        snippet: text(hit?.snippet).slice(0, 180),
    })).filter(hit => hit.book || hit.title);
}

function publicWebSources(sources) {
    if (!Array.isArray(sources) || !sources.length) return [];
    return sources.slice(0, 8).map(source => ({
        title: text(source?.title).slice(0, 140),
        url: typeof source?.url === 'string' && /^https?:\/\//i.test(source.url) ? source.url.slice(0, 300) : '',
        query: text(source?.query).slice(0, 140),
    })).filter(source => source.url);
}

function publicTropeGuard(report) {
    if (!report || typeof report !== 'object') return null;
    const verdict = ['slipped', 'close', 'clear'].includes(report.verdict) ? report.verdict : '';
    if (!verdict) return null;
    const clean = (arr, limit) => (Array.isArray(arr) ? arr : [])
        .map(item => text(item).trim().slice(0, 240))
        .filter(Boolean)
        .slice(0, limit);
    return {
        verdict,
        caught: clean(report.caught, 8),
        atRisk: clean(report.atRisk, 6),
        pivots: clean(report.pivots, 4),
        rewritten: report.rewritten === true,
        rewriteFailed: report.rewriteFailed === true,
    };
}

function publicFreeAction(freeAction) {
    if (!freeAction || typeof freeAction !== 'object') return null;
    return {
        id: text(freeAction.id),
        text: text(freeAction.text),
        rawText: text(freeAction.rawText || freeAction.text),
        skill: freeAction.skill ?? null,
        band: freeAction.band ?? null,
        risk: freeAction.risk ?? null,
        kind: freeAction.kind ?? 'act',
        origin: 'free-action',
        target: Number.isFinite(freeAction.target) ? freeAction.target : null,
        chance: Number.isFinite(freeAction.chance) ? freeAction.chance : null,
        ...(freeAction.card ? { card: publicCard(freeAction.card) } : {}),
    };
}

function publicCallout(callout) {
    if (!callout || typeof callout !== 'object') return null;
    return {
        category: text(callout.category),
        severity: text(callout.severity),
        level: Number.isInteger(callout.level) ? callout.level : 1,
        heat: Number.isInteger(callout.heat) ? callout.heat : 1,
        reason: text(callout.reason).slice(0, 240),
        ...(typeof callout.inCharacterHook === 'string' && callout.inCharacterHook ? { inCharacterHook: callout.inCharacterHook.slice(0, 240) } : {}),
        ...(callout.lethalAllowed === true ? { lethalAllowed: true } : {}),
    };
}

/** One turn as the browser may see it; `state` says whether it is a kamige, whose hidden figures stay hidden. */
function publicTurn(turn, state) {
    const view = {
        n: turn.n,
        act: turn.act,
        sceneTitle: text(turn.sceneTitle),
        location: text(turn.location),
        choiceSets: (turn.choiceSets ?? []).map(publicTurnSet),
        chosen: turn.chosen ?? null,
        spoken: turn.spoken ?? null,
        roll: turn.roll ?? null,
        target: turn.target ?? null,
        outcome: turn.outcome ?? null,
        effects: state?.kamige ? publicKamigeEffects(turn.effects) : clone(turn.effects ?? []),
        narration: text(turn.narration),
        narrationSource: turn.narrationSource ?? null,
        writeForPlayer: turn.writeForPlayer === true,
        personaMode: personaModeOf(turn),
        lines: publicLines(turn.lines),
    };
    if (turn.shortfall && typeof turn.shortfall === 'object') view.shortfall = clone(turn.shortfall);
    const freeAction = publicFreeAction(turn.freeAction);
    if (freeAction) view.freeAction = freeAction;
    const callout = publicCallout(turn.callout);
    if (callout) view.callout = callout;
    const loreHits = publicLoreHits(turn.loreHits);
    if (loreHits.length) view.loreHits = loreHits;
    const webSources = publicWebSources(turn.webSources);
    if (webSources.length) view.webSources = webSources;
    const tropeGuard = publicTropeGuard(turn.tropeGuard);
    if (tropeGuard) view.tropeGuard = tropeGuard;
    const prop = publicStageProp(turn.prop);
    if (prop) view.prop = prop;
    if (turn.battle) {
        view.battle = publicBattleSummary(turn.battle);
    }
    const check = publicCheck(turn.check);
    if (check) view.check = check;
    if (Array.isArray(turn.itemActs) && turn.itemActs.length) view.itemActs = publicItemActs(turn.itemActs);
    const talk = publicTurnTalk(turn.talk);
    if (talk) view.talk = talk;
    return view;
}

/** The roll of the turn the GM is still writing, so a reload can show it as a still card. */
function publicPendingCheck(state) {
    const current = state?.current;
    if (state?.phase !== 'narrating' || !current?.outcome || !Number.isInteger(current.roll)) return null;
    const check = publicCheck(current.check);
    if (!check) return null;
    return {
        turn: Number.isInteger(current.turn) ? current.turn : null,
        choiceId: text(current.choiceId),
        skill: text(current.skill),
        roll: current.roll,
        outcome: text(current.outcome),
        ...check,
    };
}

function castById(world) {
    const map = new Map();
    for (const member of world?.sealed?.cast ?? []) {
        map.set(member.id, member);
    }
    return map;
}

function locationName(world, id) {
    const location = (world?.sealed?.locations ?? []).find(entry => entry.id === id);
    return location ? text(location.name, id) : id;
}

function publicNpcs(state, world, art = null) {
    const cast = castById(world);
    const assigned = state.assets && typeof state.assets === 'object' ? state.assets : {};
    const resolvedSprites = art?.actorSprites && typeof art.actorSprites === 'object' ? art.actorSprites : {};
    const people = state.register?.people ?? {};
    return (state.scene?.npcsPresent ?? []).map(id => {
        const member = cast.get(id) ?? {};
        const person = people[id] ?? {};
        const npc = state.npcs?.[id] ?? {};
        const override = assigned[`cast:${id}`];
        const expression = state.scene?.npcExpressions?.[id] ?? null;
        const resolvedSprite = (member.houseFace ? resolvedSprites[`cast:${id}:${expression}`] : null) ?? resolvedSprites[`cast:${id}`];
        const memberSprite = isArtPlaceholder(member.sprite) ? null : (member.sprite || null);
        const entry = {
            id,
            name: text(canonicalNpcName(stripNpcNamePrefix(person.name), member.name, id), id),
            role: text(person.role || member.role),
            sprite: (resolvedSprite && SPRITE_PATH.test(resolvedSprite) ? resolvedSprite : null)
                ?? (override?.url && SPRITE_PATH.test(override.url) ? override.url : null)
                ?? memberSprite,
            expression,
            disposition: dispositionWord(npc.disposition ?? 0),
            alive: npc.alive !== false,
        };
        if (override?.focal) entry.focal = clone(override.focal);
        return entry;
    });
}

function invitedCastPortraitMap(campaignId, cast) {
    const map = new Map();
    if (!campaignId || !Array.isArray(cast?.members)) return map;
    for (const member of cast.members) {
        if (!member?.id || !member.portraitFile) continue;
        const url = `/api/boxes-and-kitties/campaigns/${encodeURIComponent(campaignId)}/cast/${encodeURIComponent(member.id)}/portrait`;
        map.set(member.id, url);
        if (member.npcId && !map.has(member.npcId)) map.set(member.npcId, url);
    }
    return map;
}

/**
 * The people the hero has met: name, role, whether they live, whether they
 * are here now and how they feel. Never a secret, a health number or anyone
 * the hero has not met.
 */
function publicCast(state, world, invitedCastPortraits = null) {
    const cast = castById(world);
    const people = state.register?.people ?? {};
    const assigned = state.assets && typeof state.assets === 'object' ? state.assets : {};
    const present = new Set(state.scene?.npcsPresent ?? []);
    const known = new Set([...(state.met ?? []), ...present]);
    return [...known].filter(id => (cast.has(id) || people[id]) && id !== state.avatar?.id).map(id => {
        const member = cast.get(id) ?? {};
        const person = people[id] ?? {};
        const npc = state.npcs?.[id] ?? {};
        const override = assigned[`cast:${id}`];
        const linkedPortrait = invitedCastPortraits?.get(id) ?? null;
        const entry = {
            id,
            name: text(canonicalNpcName(stripNpcNamePrefix(person.name), member.name, id), id),
            role: text(person.role || member.role),
            alive: npc.alive !== false,
            present: present.has(id),
            disposition: dispositionWord(npc.disposition ?? 0),
        };
        if (linkedPortrait) entry.portraitUrl = linkedPortrait;
        if (override?.url && SPRITE_PATH.test(override.url)) {
            entry.sprite = override.url;
            if (override.focal) entry.focal = clone(override.focal);
        }
        return entry;
    });
}

/**
 * The Campaign Register of a custom world: the people, places, clocks, foes,
 * facts and items the story has entered so far. Foe numbers stay sealed.
 */
function publicRegister(register, world = null) {
    const pick = (map, fields) => Object.values(map ?? {}).map(entry => Object.fromEntries(fields.map(key => [key, entry?.[key] ?? null])));
    const cast = castById(world);
    return {
        people: pick(register.people, ['id', 'name', 'role', 'look', 'manner', 'where', 'main'])
            .map(person => ({ ...person, name: person.name || cast.get(person.id)?.name ? canonicalNpcName(stripNpcNamePrefix(person.name), cast.get(person.id)?.name, person.id) : person.name })),
        places: pick(register.places, ['id', 'name', 'description', 'kind', 'mood']),
        clocks: pick(register.clocks, ['id', 'label', 'size', 'filled', 'direction']),
        foes: pick(register.foes, ['id', 'name', 'look', 'role']),
        facts: (register.facts ?? []).map(fact => ({ text: text(fact?.text), source: fact?.source ?? null })),
        items: pick(register.items, ['id', 'name', 'kind']),
        here: register.here ? clone(register.here) : null,
    };
}

/**
 * The map as far as the hero knows it: visited places by name, and each of
 * their exits to somewhere unvisited as its own unnamed door. An unvisited
 * place gets a made-up key, never its id, name, tags, people or affordances
 * (an id can name what waits there), and two doors into the same unvisited
 * place stay two doors, so the map never gives away how the world joins up.
 */
function publicMap(state, world) {
    const places = new Map((world?.sealed?.locations ?? []).map(entry => [entry.id, entry]));
    const visited = [...new Set(state.visited ?? [])].filter(id => places.has(id));
    const seen = new Set(visited);
    const nodes = visited.map(id => ({ key: id, name: text(places.get(id).name, id), visited: true, current: id === state.scene?.location }));
    const links = [];
    const linked = new Set();
    let doors = 0;
    for (const id of visited) {
        const place = places.get(id);
        for (const exit of [...(place.links ?? []), ...(place.exits ?? [])]) {
            const to = typeof exit === 'string' ? exit : exit?.id;
            if (!to || to === id || !places.has(to)) continue;
            const pair = [id, to].sort().join('\u0000');
            if (linked.has(pair)) continue;
            linked.add(pair);
            if (seen.has(to)) {
                links.push([id, to]);
                continue;
            }
            doors += 1;
            const key = `unknown-${doors}`;
            nodes.push({ key, name: null, visited: false, current: false });
            links.push([id, key]);
        }
    }
    return { nodes, links };
}

function publicFacts(state, world) {
    const facts = new Map((world?.sealed?.facts ?? []).map(fact => [fact.id, fact]));
    return (state.revealedFacts ?? []).map(id => ({ id, text: text(facts.get(id)?.text) }));
}

const SPRITE_PATH = /^img\/boxes-and-kitties\/[\w./-]{1,160}\.webp$|^api\/boxes-and-kitties\/gms\/[\w-]{1,64}\/[\w.-]{1,80}$|^api\/boxes-and-kitties\/art\/asset\/[a-z0-9-]{1,64}$|^\/?api\/boxes-and-kitties\/campaigns\/[a-z2-7]{20}\/assets\/[a-z0-9-]{1,40}$/;

function publicSprites(sprites) {
    if (!sprites || typeof sprites !== 'object') return {};
    return Object.fromEntries(Object.entries(sprites)
        .filter(([key, value]) => /^[a-z][a-z-]{0,23}$/.test(key) && typeof value === 'string' && SPRITE_PATH.test(value)));
}

// The GM the campaign froze at Begin: name and faces only. The Voice Sheet,
// pack hash and any source card details stay on the server.
function publicGm(gm) {
    return {
        id: gm.id ?? null,
        kind: gm.kind ?? null,
        companion: gm.companion ?? null,
        displayName: typeof gm.displayName === 'string' ? gm.displayName : null,
        pronouns: typeof gm.pronouns === 'string' ? gm.pronouns : null,
        tagline: typeof gm.tagline === 'string' ? gm.tagline : null,
        sprites: publicSprites(gm.sprites),
        frame: gm.frame === 'portrait' ? 'portrait' : 'sprite',
    };
}

function publicFrozen(frozen = {}) {
    const continuedFromSave = frozen.origin?.continuedFromSave === true;
    const tierDisplayLabel = frozen.tier === 'ironcat' && continuedFromSave ? 'Ironcat · Continued from save' : null;
    return {
        rulesVersion: frozen.rulesVersion ?? null,
        rulesPromptVersion: frozen.rulesPromptVersion ?? null,
        tier: frozen.tier ?? null,
        tierLabel: TIERS[frozen.tier]?.label ?? null,
        ...(tierDisplayLabel ? { tierDisplayLabel } : {}),
        ...(frozen.origin ? {
            origin: {
                familyId: frozen.origin.familyId ?? null,
                sourceId: frozen.origin.sourceId ?? null,
                savedTurn: Number.isInteger(frozen.origin.savedTurn) ? frozen.origin.savedTurn : null,
                savedAct: Number.isInteger(frozen.origin.savedAct) ? frozen.origin.savedAct : null,
                loadCount: Number.isInteger(frozen.origin.loadCount) ? frozen.origin.loadCount : 0,
                loadedAt: frozen.origin.loadedAt ?? null,
                continuedFromSave,
            },
        } : {}),
        ...(frozen.restartedFrom ? {
            restartedFrom: {
                campaignId: frozen.restartedFrom.campaignId ?? null,
                title: frozen.restartedFrom.title ?? null,
                point: frozen.restartedFrom.point === 'save' ? 'save' : 'beginning',
                savedTurn: Number.isInteger(frozen.restartedFrom.savedTurn) ? frozen.restartedFrom.savedTurn : null,
                restartedAt: frozen.restartedFrom.restartedAt ?? null,
            },
        } : {}),
        length: frozen.length ?? null,
        lengthLabel: LENGTHS[frozen.length]?.label ?? null,
        genre: frozen.genre ?? null,
        secondaryGenre: frozen.secondaryGenre ?? null,
        wardrobeGenre: frozen.wardrobeGenre ?? null,
        worldMode: isCustomWorld(frozen) ? 'custom' : 'pack',
        stylePack: styleFor(frozen)?.id ?? null,
        scenario: frozen.scenario ? { id: frozen.scenario.id ?? null, source: frozen.scenario.source ?? null } : null,
        gm: frozen.gm ? publicGm(frozen.gm) : null,
        limits: frozen.limits ? clone(frozen.limits) : null,
        lore: frozen.lore?.books?.length
            ? { books: frozen.lore.books.map(String), pathfinder: Boolean(frozen.lore.pathfinder) }
            : null,
        webSearch: frozen.webSearch === 'auto' || frozen.webSearch === 'always'
            ? frozen.webSearch
            : (frozen.webSearch === true ? 'auto' : 'off'),
        views: publicViews(frozen.views),
        seedCommit: frozen.seedCommit ?? null,
    };
}

// Which tracker views the player kept at setup (plan 5.8). A campaign begun
// before the choice existed shows them all.
function publicViews(views) {
    return Object.fromEntries(TRACKER_VIEWS.map(id => [id, views?.[id] !== false]));
}

function publicWorld(world) {
    const view = world?.public ?? {};
    return {
        title: text(view.title),
        pitch: text(view.pitch),
        setting: text(view.setting),
        playerRole: text(view.playerRole),
        objective: text(view.objective),
        cover: view.cover ?? null,
        genreLabel: text(view.genreLabel),
    };
}

function rerollsLeft(state, campaign) {
    const limit = effectiveLimits(state, campaign).rerollsPerCampaign;
    if (limit === null || limit === undefined) {
        return null;
    }
    return Math.max(0, limit - (state.choices?.campaignRerollsUsed ?? 0));
}

/**
 * The player's persona as the table shows it: a name, a title and the frozen portrait.
 * The portrait is served by this campaign's own route, so the browser never builds a host thumbnail URL.
 */
function publicPersona(campaignId, persona) {
    return {
        name: text(persona.name),
        title: text(persona.title ?? ''),
        notes: Array.isArray(persona.notes) ? persona.notes.map(note => text(note.name)) : [],
        portraitFrom: persona.portraitFrom?.kind === 'note' ? 'note' : 'persona',
        portraitUrl: persona.portrait
            ? `/api/boxes-and-kitties/campaigns/${encodeURIComponent(campaignId)}/portrait?v=${encodeURIComponent(String(persona.sourceHashes?.avatar ?? '').slice(0, 12))}`
            : null,
    };
}

/**
 * Builds the projection sent to the browser.
 */
export function publicCampaign(campaign, world, state, persona = null, assets = null, cast = null, { partyWriting } = {}) {
    const choosing = state.phase === 'awaiting-choice';
    const currentPlace = locationName(world, state.scene?.location);
    const decisionWords = choosing ? publicDecisionWords(state, world, id => locationName(world, id)) : null;
    const offered = choosing ? (state.choices?.offered ?? []).map(choice => {
        const view = publicChoice(choice);
        if (!state.choices?.live) {
            view.text = decisionWords?.labels?.get(choice.decision?.option) ?? view.text;
        }
        return view;
    }) : [];
    const encounter = choosing && state.choices?.encounter ? publicChoice(state.choices.encounter) : null;
    const leads = choosing ? (state.choices?.leads ?? []).map(publicChoice) : [];
    const people = { cast, gm: campaign.frozen?.gm };
    const talks = choosing ? offeredTalks(state, { world, ...people }).map(publicChoice) : [];
    const invitedCastPortraits = invitedCastPortraitMap(campaign?.id, cast);
    const battleContext = { partyMembers: state.party?.members ?? {}, invitedCastPortraits };
    const pendingCheck = publicPendingCheck(state);
    const adventure = publicAdventure(state, world, people);
    const trade = publicTrade(state, world);
    const kamige = publicKamige(state, world, {
        exact: state.table?.exactMeters === true, tierId: campaign.frozen?.tier, cast, telling: campaign.id, writing: partyWriting, decisionWords,
    });
    const lengthId = effectiveLengthId(state, campaign);
    const limits = effectiveLimits(state, campaign);
    const lengthOverridden = Boolean(campaign?.frozen?.length && lengthId !== campaign.frozen.length);
    const pastTurnCap = isPastTurnCap(state, campaign);
    const canEditLength = canChangeCampaignLength(state).ok;
    const recovery = chapterRecovery(state);
    return {
        id: campaign.id,
        title: text(campaign.title),
        createdAt: campaign.createdAt ?? null,
        frozen: publicFrozen(campaign.frozen),
        voice: campaign.voice ?? null,
        art: campaign.art ?? null,
        world: publicWorld(world),
        persona: persona ? publicPersona(campaign.id, persona) : null,
        assets: assets ? clone(assets.public ?? {}) : null,
        state: {
            seq: state.seq,
            status: state.status,
            parked: state.parked === true,
            parkedAt: state.parkedAt ?? null,
            closure: state.closure ?? null,
            turn: state.turn,
            act: state.act,
            phase: state.phase,
            length: lengthId,
            lengthLabel: LENGTHS[lengthId]?.label ?? null,
            lengthOverridden,
            limits,
            pastTurnCap,
            canEditLength,
            castPriority: state.castPriority ? clone(state.castPriority) : null,
            sheet: publicSheet(state.sheet),
            // Levelling (plan 9.6); absent for campaigns without it.
            ...(state.levels ? { levels: publicLevels(state, world) } : {}),
            // An older campaign's upgrades still open to it, each with its refusal or null (plan 8.9, 9.9).
            optIns: optInView(state, { tierId: campaign.frozen?.tier }),
            clocks: {
                doom: { now: state.clocks?.doom?.now ?? 0, max: state.clocks?.doom?.max ?? 0 },
                objective: { now: state.clocks?.objective?.now ?? 0, max: state.clocks?.objective?.max ?? 0 },
            },
            scene: {
                title: text(state.scene?.title),
                location: state.scene?.location ?? null,
                locationName: currentPlace,
                artCue: state.scene?.artCue ?? null,
            },
            npcs: publicNpcs(state, world, campaign.art),
            cast: publicCast(state, world, invitedCastPortraits),
            map: publicMap(state, world),
            time: { day: Number.isInteger(state.day) && state.day > 0 ? state.day : 1 },
            choices: {
                set: state.choices?.set ?? 0,
                source: state.choices?.source ?? null,
                ...(state.choices?.live ? { live: { source: state.choices.live.source } } : {}),
                finale: !!state.choices?.finale,
                offered,
                encounter,
                ...(leads.length ? { leads } : {}),
                ...(talks.length ? { talks } : {}),
                turnRerollsUsed: state.choices?.turnRerollsUsed ?? 0,
                campaignRerollsUsed: state.choices?.campaignRerollsUsed ?? 0,
                rerollsLeft: rerollsLeft(state, campaign),
            },
            advance: state.advance ? {
                act: state.advance.act,
                offers: clone(chapterOffers(state)),
                ...(recovery ? { chapterRecovery: recovery } : {}),
                restExtraSupplies: signatureFor(campaign.frozen?.signature ?? world?.sealed?.signatureId ?? knownGenre(campaign.frozen?.genre)?.mechanics?.signatureRule ?? 'none').restExtraSupplies,
                ...(actBreakLevel(state, world) ? { level: actBreakLevel(state, world) } : {}),
            } : null,
            journal: (state.journal ?? []).map(String),
            revealedFacts: publicFacts(state, world),
            ...(state.register ? { register: publicRegister(state.register, world) } : {}),
            opening: state.opening ? {
                text: text(state.opening.text),
                source: state.opening.source ?? null,
                lines: publicLines(state.opening.lines),
                ...(publicStageProp(state.opening.prop) ? { prop: publicStageProp(state.opening.prop) } : {}),
                ...(publicLoreHits(state.opening.loreHits).length ? { loreHits: publicLoreHits(state.opening.loreHits) } : {}),
                ...(publicWebSources(state.opening.webSources).length ? { webSources: publicWebSources(state.opening.webSources) } : {}),
                ...(publicTropeGuard(state.opening.tropeGuard) ? { tropeGuard: publicTropeGuard(state.opening.tropeGuard) } : {}),
                ...(state.opening.shortfall && typeof state.opening.shortfall === 'object' ? { shortfall: clone(state.opening.shortfall) } : {}),
            } : null,
            turns: (state.turns ?? []).slice(-RECENT_TURNS_KEPT).map(turn => publicTurn(turn, state)),
            pending: state.pending ? { jobId: state.pending.jobId ?? null, kind: state.pending.kind ?? null } : null,
            ending: state.ending ? {
                class: state.ending.class,
                id: state.ending.id ?? null,
                title: text(state.ending.title),
                cause: text(state.ending.cause),
                turn: state.ending.turn ?? null,
                ...(campaign.frozen?.storyGenders ? { quiet: true } : {}),
            } : null,
            epilogue: state.epilogue ? { text: text(state.epilogue.text), source: state.epilogue.source ?? null, epitaph: text(state.epilogue.epitaph), lines: publicLines(state.epilogue.lines) } : null,
            counters: { ...(state.counters ?? {}) },
            calloutHeat: Number.isInteger(state.clocks?.extra?.calloutHeat) ? state.clocks.extra.calloutHeat : 0,
            calloutPenalty: Number.isInteger(state.clocks?.extra?.calloutPenalty) ? state.clocks.extra.calloutPenalty : 0,
            table: {
                voice: state.table?.voice ?? null,
                art: state.table?.art ?? null,
                useArtPacks: state.table?.useArtPacks !== false,
                matchGmOutfitToGenre: state.table?.matchGmOutfitToGenre !== false,
                ownLook: state.table?.ownLook === true,
                gmOutfitChoice: state.table?.gmOutfitChoice && typeof state.table.gmOutfitChoice === 'object'
                    ? clone(state.table.gmOutfitChoice)
                    : null,
                autoArt: normaliseAutoArtSettings(state.table?.autoArt),
                moments: state.table?.moments === true,
                ...(state.kamige ? { exactMeters: state.table?.exactMeters === true } : {}),
                customPrompt: typeof state.table?.customPrompt === 'string' ? state.table.customPrompt : '',
                writeForPlayer: state.table?.writeForPlayer === true,
                personaMode: personaModeOf(state.table),
                prose: normaliseProseSettings(state.table?.prose),
                tropeGuard: normaliseTropeGuardSettings(state.table?.tropeGuard),
                story: cloneStorySettings(state.table?.story),
            },
            mode: state.mode ?? 'exploration',
            battle: state.mode === 'battle' && state.battle ? {
                ...publicBattle(state.battle, battleContext),
                narrationSource: state.battle.lastNarrationSource ?? 'template',
                lines: publicLines(state.battle.lastLines),
                ...(publicTropeGuard(state.battle.tropeGuard) ? { tropeGuard: publicTropeGuard(state.battle.tropeGuard) } : {}),
            } : null,
            battleClose: state.phase === 'narrating' && state.current?.battleClose?.snapshot
                ? {
                    ...publicBattle(state.current.battleClose.snapshot, battleContext),
                    ...(Array.isArray(state.current.battleClose.snapshot.lastLines)
                        ? { lines: publicLines(state.current.battleClose.snapshot.lastLines) }
                        : {}),
                }
                : null,
            ...(pendingCheck ? { pendingCheck } : {}),
            ...(adventure ? { adventure } : {}),
            ...(trade ? { trade } : {}),
            ...(kamige ? { kamige } : {}),
            battles: (state.battles ?? []).map(publicBattleSummary),
            party: publicParty(state.party, { act: state.act, avatar: state.avatar, invitedCastPortraits, traits: Boolean(state.sheetPack) }),
            powers: publicPowers(state.powers),
            avatar: publicAvatar(state.avatar),
        },
    };
}

// The GM's character as the player sees it: never its skills or what it knows.
function publicAvatar(avatar) {
    if (!avatar?.id) return null;
    return {
        id: avatar.id,
        name: text(avatar.name),
        role: avatar.role ?? 'companion',
        health: { now: avatar.health?.now ?? 0, max: avatar.health?.max ?? 0 },
        alive: avatar.alive !== false,
        assist: { left: avatar.assist?.left ?? 0, max: avatar.assist?.max ?? 0 },
    };
}

export { publicChoice, publicFreeAction, publicSheet, publicTurn };
