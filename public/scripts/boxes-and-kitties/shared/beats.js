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
import { castLookup, isCatArtUrl, monogramOf, partyLookup, resolveActorArt } from './actor-art.js';
import { classifyBubbleToneDetail } from './bubble-tone.js';

export { hasPersonaSpriteArt, isCatArtUrl, personaPortraitOf, personaSpriteArtOf, personaSpriteOf, safePortraitUrl };

function clean(text) {
    return String(text ?? '').trim();
}

function humanise(id) {
    return String(id ?? '')
        .replace(/[_-]+/g, ' ')
        .replace(/\b\w/g, ch => ch.toUpperCase())
        .trim() || 'Someone';
}

export function personaNameOf(view) {
    return clean(view?.persona?.name) || clean(view?.state?.sheet?.name) || clean(view?.state?.character?.name) || 'You';
}

function gmPackKey(gm, view) {
    const id = clean(gm?.id || gm?.packId || gm?.slug).toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const rev = view?.art?.gmAppearance?.revision || '';
    return `${id ? `gm:${id}` : 'gm:house'}${rev ? `:${rev}` : ''}`;
}

function cleanKeyPart(value, fallback) {
    return clean(value).toLowerCase().replace(/[^a-z0-9_-]/g, '') || fallback;
}

export function speakerOf(line, view) {
    const tag = line?.tag || 'narrate';
    const gm = view?.frozen?.gm || view?.gm || {};
    const gmExpr = line?.expression || expressionFor(view);
    const gmKey = gmPackKey(gm, view);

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

    const avatar = view?.state?.avatar;
    const member = partyLookup(view, speakerId);
    const asGm = speakerId === 'gm-avatar' || speakerId === 'npc-gm-avatar' || Boolean(member?.gm) || Boolean(avatar?.id && speakerId === avatar.id);
    if (tag === 'narrate' || tag === 'report' || !speakerId || speakerId === 'gm' || asGm) {
        const url = spriteFor(gm.sprites, gmExpr);
        return {
            role: 'gm',
            id: 'gm',
            speakerKey: gmKey,
            name: (asGm && tag !== 'narrate' && clean(member?.name || avatar?.name)) || gmName(gm),
            roleLabel: tag === 'aside' ? 'Game Master aside' : (asGm ? 'Companion' : 'Game Master'),
            expression: gmExpr,
            portraitUrl: url,
            isCatArt: isCatArtUrl(url),
        };
    }

    const expr = line?.expression || 'neutral';
    if (member) {
        const art = resolveActorArt(view, { ...member, id: speakerId, kind: 'member', side: 'party' }, { expression: expr });
        return {
            role: 'party',
            id: speakerId,
            speakerKey: member.gm ? gmKey : `party:${cleanKeyPart(speakerId, 'ally')}`,
            name: clean(member.name) || humanise(speakerId),
            roleLabel: clean(member.role) || 'Party',
            expression: expr,
            portraitUrl: art.url,
            isCatArt: art.isCatArt,
        };
    }

    const battleActors = view?.state?.battle?.actors || view?.state?.battleClose?.actors;
    const foeActor = Array.isArray(battleActors) ? battleActors.find(a => a?.id === speakerId && a.side !== 'party') : null;
    if (foeActor) {
        const art = resolveActorArt(view, foeActor, { expression: expr, battle: true });
        return {
            role: 'npc',
            id: speakerId,
            speakerKey: `enemy:${cleanKeyPart(speakerId, 'foe')}`,
            name: clean(foeActor.name) || humanise(speakerId),
            roleLabel: clean(foeActor.role) || 'Opponent',
            expression: expr,
            portraitUrl: art.url,
            isCatArt: art.isCatArt,
        };
    }

    const castMember = castLookup(view, speakerId);
    const npcs = view?.state?.npcs;
    const npc = Array.isArray(npcs) ? npcs.find(entry => entry?.id === speakerId) : npcs?.[speakerId];
    const known = view?.state?.register?.people?.find?.(entry => entry?.id === speakerId);
    const named = clean(castMember?.name) || clean(npc?.name) || clean(known?.name) || clean(line?.speakerName);
    const art = resolveActorArt(view, {
        id: speakerId,
        name: named,
        portraitUrl: castMember?.portraitUrl || castMember?.spriteUrl || castMember?.portrait || npc?.portraitUrl || npc?.portrait,
    }, { expression: expr });
    return {
        role: 'npc',
        id: speakerId || 'npc',
        speakerKey: `npc:${cleanKeyPart(speakerId, 'npc')}`,
        name: named || humanise(speakerId),
        roleLabel: clean(castMember?.role) || clean(npc?.role) || clean(known?.role) || 'Character',
        expression: expr,
        portraitUrl: art.url,
        isCatArt: art.isCatArt,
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

const beatSpeakerId = beat => beat.speakerId || (beat.role === 'player' ? 'pc' : !beat.role || beat.role === 'gm' ? 'gm' : beat.role);

export function stageFocusFor(beat, pageKind, actors = []) {
    let speaker = -1;
    if (pageKind === 'choices') speaker = actors.findIndex(a => a?.role === 'player');
    else if (beat && pageKind !== 'empty') {
        const id = beatSpeakerId(beat);
        speaker = actors.findIndex(a => a && (a.actorId || a.id) === id);
    }
    return actors.map((a, i) => (!a || speaker < 0 ? 'rest' : i === speaker ? 'speaking' : 'listening'));
}

/** Pure: the speaker's own art or crest, plus one dimmed companion; never another actor's image. */
export function stageActorsForBeat(beat, {
    gm = null, persona = null, pageKind = 'beat',
    kittyless = false, personaMode = 'auto', pictureless = false,
} = {}) {
    const actor = (actorId, name, role, url, extra = {}) => ({
        actorId, id: actorId, name, role, portraitUrl: url || '', monogram: monogramOf(name), isCatArt: false, isSpriteArt: false, expression: 'neutral', state: 'dimmed', ...extra,
    });
    const speakerId = beat && pageKind !== 'choices' && pageKind !== 'empty'
        ? beatSpeakerId(beat)
        : null;
    if (pictureless) return { speakerId, actors: [], primary: null, secondary: null };
    const mode = personaMode === 'always' || personaMode === 'off' ? personaMode : 'auto';
    const gmUrl = safePortraitUrl(gm?.portraitUrl);
    const gmActor = gmUrl && !(kittyless && gm?.isCatArt !== false)
        ? actor('gm', clean(gm?.name) || 'Game Master', 'gm', gmUrl, { isCatArt: gm?.isCatArt !== false, expression: clean(gm?.expression) || 'neutral' })
        : null;
    const pcUrl = mode !== 'off' ? safePortraitUrl(persona?.portraitUrl) : '';
    const pcActor = pcUrl
        ? actor('pc', clean(persona?.name) || 'You', 'player', pcUrl, { isSpriteArt: Boolean(persona?.isSpriteArt), expression: clean(persona?.expression) || 'neutral' })
        : null;
    const done = (primary, secondary) => ({ speakerId, actors: [primary, secondary].filter(Boolean), primary: primary || null, secondary: secondary || null });
    if (!speakerId) return gmActor ? done(gmActor, pcActor) : done(pcActor && { ...pcActor, state: 'active' }, null);
    const role = beat.role || 'gm';
    const beatUrl = safePortraitUrl(beat.portraitUrl);
    if (role === 'player') {
        const url = mode !== 'off' ? (beatUrl || pcUrl) : '';
        const active = url
            ? actor('pc', clean(beat.speakerName) || pcActor?.name || 'You', 'player', url, { isSpriteArt: Boolean(beat.isSpriteArt || pcActor?.isSpriteArt), expression: clean(beat.expression) || 'neutral', state: 'active' })
            : null;
        return active && gmActor ? done(gmActor, active) : done(active, gmActor);
    }
    if (speakerId === 'gm' || role === 'gm') {
        const state = beat.tag === 'say' || beat.tag === 'aside' ? 'active' : 'dimmed';
        return gmActor ? done({ ...gmActor, state }, pcActor) : done(pcActor, null);
    }
    const own = beatUrl && !(kittyless && beat.isCatArt) ? beatUrl : '';
    const active = actor(speakerId, clean(beat.speakerName) || (role === 'party' ? 'Ally' : 'Stranger'), role, own, {
        isCatArt: Boolean(own && beat.isCatArt), isSpriteArt: Boolean(own && beat.isSpriteArt), expression: clean(beat.expression) || 'neutral', state: 'active',
    });
    return done(active, pcActor || gmActor);
}
