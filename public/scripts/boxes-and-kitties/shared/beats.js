/* Speaker and page-beat helpers shared by Table, Battle, Re-read Log and Chronicle. */

import {
    expressionFor,
    gmName,
    hasPersonaSpriteArt,
    personaPortraitOf,
    personaSpriteArtOf,
    personaSpriteOf,
    safePortraitUrl,
    spriteFor,
} from './gm-face.js';
import { classifyBubbleToneDetail } from './bubble-tone.js';

export { hasPersonaSpriteArt, personaPortraitOf, personaSpriteArtOf, personaSpriteOf, safePortraitUrl };

function clean(text) {
    return String(text ?? '').trim();
}

function humanise(id) {
    return String(id ?? '')
        .replace(/[_-]+/g, ' ')
        .replace(/\b\w/g, ch => ch.toUpperCase())
        .trim() || 'Someone';
}

export function isCatArtUrl(url) {
    return typeof url === 'string' && /(?:^|\/)img\/boxes-and-kitties\/(?:core\/gm-|gms\/|gm-)/i.test(url);
}

function castLookup(view) {
    const map = new Map();
    const cast = view?.state?.cast ?? view?.world?.cast ?? [];
    if (Array.isArray(cast)) {
        for (const entry of cast) {
            if (entry?.id) map.set(entry.id, entry);
        }
    }
    const invited = view?.invitedCast?.members ?? view?.cast?.members ?? [];
    if (Array.isArray(invited)) {
        for (const entry of invited) {
            if (entry?.id && !map.has(entry.id)) {
                map.set(entry.id, {
                    id: entry.id,
                    name: entry.name,
                    role: entry.role === 'starter' ? 'Starter' : 'Guest',
                    portraitUrl: entry.portraitUrl || '',
                });
            }
        }
    }
    return map;
}

function partyLookup(view) {
    const map = new Map();
    const raw = view?.state?.party;
    if (Array.isArray(raw)) {
        for (const member of raw) {
            if (member?.id) map.set(member.id, member);
        }
        return map;
    }
    if (raw && typeof raw === 'object') {
        for (const bucket of [raw.active, raw.reserve, raw.fallen, raw.parted]) {
            if (!Array.isArray(bucket)) continue;
            for (const member of bucket) {
                if (member?.id) map.set(member.id, member);
            }
        }
        const members = raw.members;
        if (Array.isArray(members)) {
            for (const member of members) {
                if (member?.id && !map.has(member.id)) map.set(member.id, member);
            }
        } else if (members && typeof members === 'object') {
            for (const [id, member] of Object.entries(members)) {
                if (member && !map.has(member.id || id)) map.set(member.id || id, { id, ...member });
            }
        }
    }
    return map;
}

export function assetPortraitFor(view, speakerId, slotPrefix = '') {
    if (!speakerId) return '';
    const assets = view?.assets;
    if (assets && typeof assets === 'object') {
        const direct = assets.portraits?.[speakerId] ?? assets.sprites?.[speakerId];
        if (typeof direct === 'string') {
            const safe = safePortraitUrl(direct);
            if (safe) return safe;
        }
        if (direct && typeof direct === 'object') {
            const safe = safePortraitUrl(direct.url || direct.path || direct.neutral);
            if (safe) return safe;
        }
    }
    const actorSprites = view?.art?.actorSprites;
    if (actorSprites && typeof actorSprites === 'object') {
        const candidates = slotPrefix
            ? [actorSprites[`${slotPrefix}:${speakerId}`], actorSprites[speakerId]]
            : [actorSprites[`party:${speakerId}`], actorSprites[`cast:${speakerId}`], actorSprites[`enemy:${speakerId}`], actorSprites[speakerId]];
        for (const candidate of candidates) {
            const safe = safePortraitUrl(candidate);
            if (safe) return safe;
        }
    }
    return '';
}

export function personaNameOf(view) {
    return clean(view?.persona?.name) || clean(view?.state?.sheet?.name) || clean(view?.state?.character?.name) || 'You';
}

function gmPackKey(gm) {
    const id = clean(gm?.id || gm?.packId || gm?.slug).toLowerCase().replace(/[^a-z0-9_-]/g, '');
    return id ? `gm:${id}` : 'gm:house';
}

function cleanKeyPart(value, fallback) {
    return clean(value).toLowerCase().replace(/[^a-z0-9_-]/g, '') || fallback;
}

/**
 * Resolves a narration line into its speaker role, display nameplate,
 * expression and safe portrait URL.
 * @param {{tag?: string, speaker?: string, expression?: string, text?: string}} line
 * @param {object} view
 */
export function speakerOf(line, view) {
    const tag = line?.tag || 'narrate';
    const gm = view?.frozen?.gm || view?.gm || {};
    const gmExpr = line?.expression || expressionFor(view);
    const gmKey = gmPackKey(gm);

    const speakerId = clean(line?.speaker);
    const pcName = personaNameOf(view);
    const isPlayer = tag === 'player'
        || speakerId === 'pc'
        || speakerId === 'player'
        || line?.role === 'player'
        || ((tag === 'say' || tag === 'aside') && speakerId && pcName !== 'You' && speakerId.toLowerCase() === pcName.toLowerCase());
    if (isPlayer) {
        const expr = clean(line?.expression) || 'neutral';
        const sprite = personaSpriteArtOf(view, expr);
        return {
            role: 'player',
            id: 'pc',
            speakerKey: 'pc',
            name: pcName,
            roleLabel: 'Your character',
            expression: expr,
            portraitUrl: sprite || personaPortraitOf(view),
            isSpriteArt: Boolean(sprite),
            isCatArt: false,
        };
    }

    if (tag === 'narrate' || (tag === 'aside' && (!speakerId || speakerId === 'gm')) || tag === 'report') {
        const url = spriteFor(gm.sprites, gmExpr);
        return {
            role: 'gm',
            id: 'gm',
            speakerKey: gmKey,
            name: gmName(gm),
            roleLabel: tag === 'aside' ? 'Game Master aside' : 'Game Master',
            expression: gmExpr,
            portraitUrl: url,
            isCatArt: isCatArtUrl(url),
        };
    }

    const expr = line?.expression || 'neutral';
    const avatar = view?.state?.avatar;
    if (avatar && ((avatar.id && speakerId === avatar.id) || speakerId === 'gm-avatar' || speakerId === 'npc-gm-avatar')) {
        const url = spriteFor(gm.sprites, expr) || assetPortraitFor(view, speakerId);
        return {
            role: 'party',
            id: speakerId,
            speakerKey: gmKey,
            name: clean(avatar.name) || gmName(gm),
            roleLabel: 'Companion',
            expression: expr,
            portraitUrl: url,
            isCatArt: isCatArtUrl(url),
        };
    }

    const party = partyLookup(view);
    if (party.has(speakerId)) {
        const member = party.get(speakerId);
        const url = safePortraitUrl(member.portraitUrl || member.spriteUrl || member.portrait) || assetPortraitFor(view, speakerId);
        return {
            role: 'party',
            id: speakerId,
            speakerKey: `party:${cleanKeyPart(speakerId, 'ally')}`,
            name: clean(member.name) || humanise(speakerId),
            roleLabel: clean(member.role) || 'Party',
            expression: expr,
            portraitUrl: url,
            isCatArt: isCatArtUrl(url),
        };
    }

    const cast = castLookup(view);
    const castMember = cast.get(speakerId);
    const npcs = view?.state?.npcs;
    const npc = Array.isArray(npcs) ? npcs.find(entry => entry?.id === speakerId) : npcs?.[speakerId];
    const url = safePortraitUrl(castMember?.portraitUrl || castMember?.spriteUrl || castMember?.portrait || npc?.portraitUrl || npc?.portrait)
        || assetPortraitFor(view, speakerId);
    return {
        role: 'npc',
        id: speakerId || 'npc',
        speakerKey: `npc:${cleanKeyPart(speakerId, 'npc')}`,
        name: clean(castMember?.name) || clean(npc?.name) || humanise(speakerId),
        roleLabel: clean(castMember?.role) || clean(npc?.role) || 'Character',
        expression: expr,
        portraitUrl: url,
        isCatArt: isCatArtUrl(url),
    };
}

function splitFallbackParagraphs(text) {
    return String(text ?? '')
        .split(/\n\s*\n+/)
        .map(part => part.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .map(part => ({ tag: 'narrate', text: part }));
}

export function beatsForLines(lines, fallbackText, view, { spoken = '', source = '' } = {}) {
    const beats = [];
    const spokenText = clean(spoken);
    if (spokenText) {
        const pc = speakerOf({ tag: 'player' }, view);
        const spokenDetail = classifyBubbleToneDetail({ kind: 'spoken', tag: 'player', role: 'player', text: spokenText });
        beats.push({
            kind: 'spoken',
            tag: 'player',
            role: 'player',
            speakerId: pc.id,
            speakerKey: pc.speakerKey,
            speakerName: pc.name,
            roleLabel: pc.roleLabel,
            expression: 'neutral',
            portraitUrl: pc.portraitUrl,
            isSpriteArt: Boolean(pc.isSpriteArt),
            isCatArt: false,
            text: spokenText,
            tone: spokenDetail.tone,
            toneMixed: spokenDetail.mixed,
            badge: 'You said',
            badgeTone: 'player',
        });
    }

    const list = Array.isArray(lines) && lines.length ? lines : splitFallbackParagraphs(fallbackText);
    for (const entry of list) {
        const text = clean(entry?.text);
        if (!text) continue;
        const tag = entry.tag || 'narrate';
        const speaker = speakerOf(entry, view);
        const detail = classifyBubbleToneDetail({
            kind: entry.kind || 'line',
            tag,
            role: speaker.role,
            expression: speaker.expression,
            callout: entry.callout === true,
            text,
        });
        beats.push({
            kind: entry.kind || 'line',
            tag,
            role: speaker.role,
            speakerId: speaker.id,
            speakerKey: speaker.speakerKey,
            speakerName: speaker.name,
            roleLabel: speaker.roleLabel,
            expression: speaker.expression,
            portraitUrl: speaker.portraitUrl,
            isSpriteArt: Boolean(speaker.isSpriteArt),
            isCatArt: speaker.isCatArt,
            text,
            tone: detail.tone,
            toneMixed: detail.mixed,
            badge: tag === 'player'
                ? 'Written by the Game Master'
                : (tag === 'aside' && speaker.role !== 'gm' ? 'Aside' : ''),
            badgeTone: tag === 'player'
                ? 'gm-voice'
                : (tag === 'aside' && speaker.role !== 'gm' ? 'aside' : ''),
            source,
        });
    }
    return beats;
}

export function beatsForOpening(view) {
    const opening = view?.state?.opening;
    if (!opening) return [];
    return beatsForLines(opening.lines, opening.text, view, { source: opening.source || '' });
}

export function beatsForTurn(turn, view) {
    if (!turn) return [];
    return beatsForLines(turn.lines, turn.narration, view, {
        spoken: turn.spoken || '',
        source: turn.narrationSource || '',
    });
}

export function beatsForEpilogue(view) {
    const epilogue = view?.state?.epilogue;
    if (!epilogue) return [];
    return beatsForLines(epilogue.lines, epilogue.text, view, { source: epilogue.source || '' });
}

export function collectPortraitUrls(beats, view) {
    const urls = new Set();
    const pcSprite = personaSpriteOf(view);
    if (pcSprite) urls.add(pcSprite);
    const pcUrl = personaPortraitOf(view);
    if (pcUrl) urls.add(pcUrl);
    for (const beat of beats ?? []) {
        if (beat?.portraitUrl) urls.add(beat.portraitUrl);
    }
    return [...urls];
}

export const PHONE_CHAR_LIMITS = Object.freeze({
    'phantom-stage': 220, 'cinema-dock': 220, 'standing-stage': 220,
    'casebook-column': 0, 'pantheon-plaque': 240, 'classic-adv': 220,
    'nvl-overlay': 520, 'storybook-folio': 260, 'tactical-minimal': 260,
});

export function phoneCharLimitForPreset(layout) {
    return layout && Object.hasOwn(PHONE_CHAR_LIMITS, layout) ? PHONE_CHAR_LIMITS[layout] : 240;
}

function splitLongUnit(unit, limit) {
    const out = [];
    let cur = '';
    for (const w of unit.split(/\s+/).filter(Boolean)) {
        if (!cur) cur = w;
        else if (cur.length + 1 + w.length <= limit) cur += ` ${w}`;
        else { out.push(cur); cur = w; }
    }
    if (cur) out.push(cur);
    return out;
}

export function paginateBeatText(text, { maxChars = 220, maxLines = 4 } = {}) {
    const raw = clean(text);
    const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : 0;
    if (!raw) return [];
    if (!limit) return [raw];
    const paras = raw.split(/\n+/).map(p => p.trim()).filter(Boolean);
    if (paras.length <= 1 && raw.length <= limit) return [raw];
    const pages = [];
    let cur = '';
    let lines = 0;
    const flush = () => { if (cur) { pages.push(cur); cur = ''; lines = 0; } };
    for (const para of paras) {
        const parts = para.split(/(?<=[.!?…]['’”"]?)\s+/).map(s => s.trim()).filter(Boolean);
        const units = (parts.length ? parts : [para]).flatMap(s => (s.length <= limit ? [s] : splitLongUnit(s, limit)));
        for (let i = 0; i < units.length; i += 1) {
            const u = units[i];
            const sep = !cur ? '' : (i === 0 ? '\n' : ' ');
            const nl = lines + (i === 0 && cur ? 1 : 0);
            if (!cur) {
                cur = u; lines = 1;
            } else if (cur.length + sep.length + u.length <= limit && nl <= maxLines) {
                cur += sep + u; lines = nl;
            } else {
                flush(); cur = u; lines = 1;
            }
        }
    }
    flush();
    return pages.length ? pages : [raw];
}

export function paginateBeats(beats, { maxChars = 0, maxLines = 4 } = {}) {
    const list = Array.isArray(beats) ? beats : [];
    const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : 0;
    if (!limit) return list;
    const out = [];
    for (const beat of list) {
        if (!beat || beat.kind === 'report') { if (beat) out.push(beat); continue; }
        const chunks = paginateBeatText(beat.text, { maxChars: limit, maxLines });
        if (chunks.length <= 1) { out.push(beat); continue; }
        chunks.forEach((chunk, i) => out.push({ ...beat, text: chunk, pagePart: i + 1, pageTotal: chunks.length }));
    }
    return out;
}

const DOCK_LAYOUTS = new Set(['cinema-dock', 'casebook-column', 'tactical-minimal']);

export function stageActorsForBeat(beat, {
    gm = null, persona = null, previousOther = null, pageKind = 'beat',
    kittyless = false, personaMode = 'auto', pictureless = false, layout = '',
} = {}) {
    if (pictureless) return { primary: null, secondary: null, nextOther: null };
    const mode = personaMode === 'always' || personaMode === 'off' ? personaMode : 'auto';
    const gmUrl = safePortraitUrl(gm?.portraitUrl);
    const gmActor = gmUrl && !(kittyless && gm?.isCatArt !== false)
        ? { id: 'gm', name: clean(gm?.name) || 'Game Master', role: 'gm', portraitUrl: gmUrl, isCatArt: gm?.isCatArt !== false, isSpriteArt: false, expression: clean(gm?.expression) || 'neutral' }
        : null;
    const pcUrl = safePortraitUrl(persona?.portraitUrl);
    const pcActor = pcUrl && mode !== 'off'
        ? { id: 'pc', name: clean(persona?.name) || 'You', role: 'player', portraitUrl: pcUrl, isCatArt: false, isSpriteArt: Boolean(persona?.isSpriteArt), expression: clean(persona?.expression) || 'neutral' }
        : null;
    const otherUrl = safePortraitUrl(previousOther?.portraitUrl);
    const other = otherUrl && !(kittyless && previousOther?.isCatArt) && !(mode === 'off' && previousOther?.role === 'player')
        ? { ...previousOther, portraitUrl: otherUrl }
        : null;
    const keepPc = Boolean(pcActor && (mode === 'always' || (mode === 'auto' && (pcActor.isSpriteArt || DOCK_LAYOUTS.has(layout)))));
    const pcAsSecondary = () => (keepPc ? { ...pcActor, state: 'dimmed' } : null);
    const fallback = (gmState = 'dimmed') => {
        const primary = gmActor ? { ...gmActor, state: gmState } : (other ? { ...other, state: 'dimmed' } : (keepPc ? { ...pcActor, state: 'active' } : null));
        const secondary = primary?.role === 'player'
            ? (gmActor ? { ...gmActor, state: 'dimmed' } : null)
            : (pcAsSecondary() || (gmActor && other ? { ...other, state: 'dimmed' } : null));
        return { primary, secondary, nextOther: other };
    };
    if (!beat || pageKind === 'choices' || pageKind === 'empty') return fallback('dimmed');
    const role = beat.role || 'gm';
    const tag = beat.tag || 'narrate';
    const beatUrl = safePortraitUrl(beat.portraitUrl);
    if (role === 'player') {
        const partner = (other && other.role !== 'player') ? { ...other, state: 'dimmed' } : (gmActor ? { ...gmActor, state: 'dimmed' } : null);
        const keepOther = other && other.role !== 'player' ? other : null;
        const activeUrl = mode !== 'off' ? (beatUrl || pcActor?.portraitUrl || '') : '';
        if (!activeUrl) return { primary: null, secondary: partner, nextOther: keepOther };
        const active = {
            id: 'pc',
            name: clean(beat.speakerName) || pcActor?.name || 'You',
            role: 'player',
            portraitUrl: activeUrl,
            isCatArt: false,
            isSpriteArt: Boolean(beat.isSpriteArt || pcActor?.isSpriteArt),
            expression: clean(beat.expression) || 'neutral',
            state: 'active',
        };
        return { primary: active, secondary: partner, nextOther: keepOther || { ...active, state: 'dimmed' } };
    }
    if (role === 'npc' || role === 'party') {
        if (beatUrl && !(kittyless && beat.isCatArt)) {
            const active = {
                id: beat.speakerId || role,
                name: clean(beat.speakerName) || (role === 'party' ? 'Ally' : 'Cast'),
                role,
                portraitUrl: beatUrl,
                isCatArt: Boolean(beat.isCatArt),
                isSpriteArt: Boolean(beat.isSpriteArt),
                expression: clean(beat.expression) || 'neutral',
                state: 'active',
            };
            const secondary = pcAsSecondary() || (gmActor ? { ...gmActor, state: 'dimmed' } : null);
            return { primary: active, secondary, nextOther: { ...active, state: 'dimmed' } };
        }
        return fallback('dimmed');
    }
    return fallback(tag === 'say' || tag === 'aside' ? 'active' : 'dimmed');
}

