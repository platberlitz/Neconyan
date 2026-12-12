/**
 * Pure speaker and page-beat helpers shared by the Table, Battle, Re-read Log
 * and Chronicle book views. Dependency-free of DOM APIs so Node tests can check
 * every speaker role, portrait URL guard and fallback paragraph split directly.
 */

import { expressionFor, gmName, spriteFor, spriteUrl } from './gm-face.js';

const PORTRAIT_PATH = /^\/?api\/boxes-and-kitties\/campaigns\/[a-z2-7]{20}\/portrait(?:\?v=[a-z0-9._-]{1,64})?$/i;

function clean(text) {
    return String(text ?? '').trim();
}

function humanise(id) {
    return String(id ?? '')
        .replace(/[_-]+/g, ' ')
        .replace(/\b\w/g, ch => ch.toUpperCase())
        .trim() || 'Someone';
}

export function safePortraitUrl(url) {
    if (typeof url !== 'string' || !url.trim()) return '';
    const trimmed = url.trim();
    const sprite = spriteUrl(trimmed) || spriteUrl(trimmed.replace(/^\/+/, ''));
    if (sprite) return sprite;
    if (PORTRAIT_PATH.test(trimmed)) return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
    return '';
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
    return map;
}

function partyLookup(view) {
    const map = new Map();
    const raw = view?.state?.party;
    const members = Array.isArray(raw) ? raw : (raw?.members ?? {});
    if (Array.isArray(members)) {
        for (const member of members) {
            if (member?.id) map.set(member.id, member);
        }
    } else if (members && typeof members === 'object') {
        for (const [id, member] of Object.entries(members)) {
            if (member) map.set(member.id || id, { id, ...member });
        }
    }
    return map;
}

function assetPortraitFor(view, speakerId) {
    const assets = view?.assets;
    if (!assets || typeof assets !== 'object') return '';
    const direct = assets.portraits?.[speakerId] ?? assets.sprites?.[speakerId];
    if (typeof direct === 'string') return safePortraitUrl(direct);
    if (direct && typeof direct === 'object') {
        return safePortraitUrl(direct.url || direct.path || direct.neutral);
    }
    return '';
}

export function personaNameOf(view) {
    return clean(view?.persona?.name) || clean(view?.state?.sheet?.name) || clean(view?.state?.character?.name) || 'You';
}

export function personaPortraitOf(view) {
    return safePortraitUrl(view?.persona?.portraitUrl || view?.state?.persona?.portraitUrl);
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

    if (tag === 'player' || line?.speaker === 'pc') {
        return {
            role: 'player',
            id: 'pc',
            name: personaNameOf(view),
            roleLabel: 'Your character',
            expression: line?.expression || 'neutral',
            portraitUrl: personaPortraitOf(view),
            isCatArt: false,
        };
    }

    if (tag === 'narrate' || tag === 'aside' || tag === 'report') {
        const url = spriteFor(gm.sprites, gmExpr);
        return {
            role: 'gm',
            id: 'gm',
            name: gmName(gm),
            roleLabel: tag === 'aside' ? 'Game Master aside' : 'Game Master',
            expression: gmExpr,
            portraitUrl: url,
            isCatArt: isCatArtUrl(url),
        };
    }

    const speakerId = clean(line?.speaker);
    const expr = line?.expression || 'neutral';
    const avatar = view?.state?.avatar;
    if (avatar && ((avatar.id && speakerId === avatar.id) || speakerId === 'gm-avatar')) {
        const url = spriteFor(gm.sprites, expr) || assetPortraitFor(view, speakerId);
        return {
            role: 'party',
            id: speakerId,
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
        beats.push({
            kind: 'spoken',
            tag: 'player',
            role: 'player',
            speakerId: pc.id,
            speakerName: pc.name,
            roleLabel: pc.roleLabel,
            expression: 'neutral',
            portraitUrl: pc.portraitUrl,
            isCatArt: false,
            text: spokenText,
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
        beats.push({
            kind: 'line',
            tag,
            role: speaker.role,
            speakerId: speaker.id,
            speakerName: speaker.name,
            roleLabel: speaker.roleLabel,
            expression: speaker.expression,
            portraitUrl: speaker.portraitUrl,
            isCatArt: speaker.isCatArt,
            text,
            badge: tag === 'player' ? 'Written by the Game Master' : '',
            badgeTone: tag === 'player' ? 'gm-voice' : '',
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
    const pcUrl = personaPortraitOf(view);
    if (pcUrl) urls.add(pcUrl);
    for (const beat of beats ?? []) {
        if (beat?.portraitUrl) urls.add(beat.portraitUrl);
    }
    return [...urls];
}
