/* Single actor/speaker portrait resolver shared by battle, stage, party, trackers and beats. */

import { personaPortraitOf, personaSpriteArtOf, personaSpriteOf, safePortraitUrl, spriteFor } from './gm-face.js';

const CAT_ART_RE = /(?:^|\/)(?:gm-[a-z0-9-]+|ally-[a-z0-9-]+|enemy-[a-z0-9-]+|villain-[a-z0-9-]+|cast-[a-z0-9-]+|npcs?-[a-z0-9-]+|pc-[a-z0-9-]+|custom-[a-z0-9-]+)\.(?:png|webp|jpe?g)(?:$|[?#])/i;
const CORE_GM = Object.freeze({ beau: 'gm-beau', bella: 'gm-bella', 'mecha-kris': 'gm-mecha-kris' });
const F_STAND = Object.freeze({ x: 50, y: 20, framing: 'standing' });
const F_PORT = Object.freeze({ x: 50, y: 28, framing: 'portrait' });
const F_MONO = Object.freeze({ x: 50, y: 50, framing: 'monogram' });
const FRAMINGS = new Set(['standing', 'bust', 'portrait', 'custom', 'monogram']);

const clamp = (v, fb) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(100, Math.round(Number(v)))) : fb);
const mono = (monogram, source = 'monogram') => ({ url: '', focal: { ...F_MONO }, source, monogram, isCatArt: false });

export const isCatArtUrl = url => typeof url === 'string' && CAT_ART_RE.test(url);

export function monogramOf(name) {
    const w = String(name || '').trim().split(/\s+/).filter(Boolean);
    return !w.length ? '?' : w.length === 1 ? w[0].slice(0, 2).toUpperCase() : `${w[0][0] || ''}${w[1][0] || ''}`.toUpperCase();
}

export function partyLookup(view, id) {
    if (!id) return null;
    const raw = view?.state?.party;
    const m = Array.isArray(raw) ? raw : raw?.members;
    if (Array.isArray(m)) return m.find(e => e && (e.id === id || e.npcId === id)) || null;
    if (m && typeof m === 'object') return m[id] || Object.values(m).find(e => e && (e.id === id || e.npcId === id)) || null;
    return null;
}

export function castLookup(view, id) {
    if (!id) return null;
    const list = view?.cast?.members || view?.state?.cast || [];
    if (Array.isArray(list)) return list.find(e => e && (e.id === id || e.slug === id)) || null;
    return list && typeof list === 'object' ? (list[id] || null) : null;
}

const invitedLookup = (view, id) => (id && Array.isArray(view?.invitedCast?.members) ? (view.invitedCast.members.find(e => e?.id === id) || null) : null);

function focusFor(view, slot, fb = F_STAND) {
    const f = slot ? view?.art?.actorFocus?.[slot] : null;
    if (!f || typeof f !== 'object') return { ...fb };
    return { x: clamp(f.x ?? f.focalX, fb.x), y: clamp(f.y ?? f.focalY, fb.y), framing: FRAMINGS.has(f.framing) ? f.framing : fb.framing };
}

function pack(url, source, monogram, focal) {
    const clean = safePortraitUrl(url);
    if (!clean) return mono(monogram);
    const cat = isCatArtUrl(clean);
    const f = focal || (cat ? F_STAND : F_PORT);
    return { url: clean, focal: { x: f.x, y: f.y, framing: f.framing }, source, monogram, isCatArt: cat };
}

function slotArt(view, slot, monogram, source) {
    const url = safePortraitUrl(view?.art?.actorSprites?.[slot]);
    return url ? pack(url, source, monogram, focusFor(view, slot)) : null;
}

function assignedArt(view, slots, monogram) {
    const map = view?.art?.assignedSlots;
    if (!map || typeof map !== 'object') return null;
    for (const s of slots) {
        const entry = s ? map[s] : null;
        if (!entry) continue;
        const hit = slotArt(view, s, monogram, 'override');
        if (hit) return hit;
        if (typeof entry === 'object' && entry.url) {
            return pack(entry.url, 'override', monogram, focusFor(view, s, { x: clamp(entry.focalX, F_STAND.x), y: clamp(entry.focalY, F_STAND.y), framing: 'custom' }));
        }
    }
    return null;
}

function gmCombatArt(view, gmId, struck, expr, monogram) {
    const sprites = view?.art?.actorSprites || {};
    const a = struck ? 'combat-struck' : 'combat-ready';
    const b = struck ? 'combat-ready' : 'combat-struck';
    const key = gmId || view?.frozen?.gm?.id || '';
    const same = !gmId || gmId === view?.frozen?.gm?.id;
    const keys = key ? [`gm:${key}:${a}`, `gm:${key}:${b}`] : [];
    if (same) keys.push(`gm:${a}`, `gm:${b}`, 'gm:battle');
    for (const k of keys) if (safePortraitUrl(sprites[k])) return slotArt(view, k, monogram, 'gm-combat');
    if (same) {
        const d = spriteFor(view?.frozen?.gm?.sprites, expr || (struck ? 'wince' : 'grim'));
        if (safePortraitUrl(d)) return pack(d, 'gm-sprite', monogram, F_STAND);
    }
    return CORE_GM[key] ? pack(`img/boxes-and-kitties/core/${CORE_GM[key]}-neutral.webp`, 'gm-sprite', monogram, F_STAND) : null;
}

function inferKind(who, view) {
    const k = String(who?.kind || who?.role || '').toLowerCase();
    if (k === 'pc' || k === 'player') return 'pc';
    if (k === 'foe' || k === 'enemy' || who?.side === 'foe' || who?.side === 'enemy') return 'foe';
    if (k === 'gm' || k === 'avatar' || who?.id === 'gm') return 'gm';
    if (who?.gm) return 'house';
    if (who?.id) {
        const m = partyLookup(view, who.id);
        if (m?.gm) return 'house';
        if (m) return 'party';
    }
    return k === 'member' || k === 'party' || k === 'ally' ? 'party' : 'cast';
}

export function resolveActorArt(view, actor, opts = {}) {
    const who = actor && typeof actor === 'object' ? actor : {};
    const id = String(who.id || '').trim();
    const member = id ? partyLookup(view, id) : null;
    const castId = String(who.npcId || who.castId || member?.npcId || member?.castId || id).trim();
    const name = String(who.name || member?.name || castLookup(view, castId)?.name || invitedLookup(view, castId)?.name || id || '').trim();
    const monogram = monogramOf(name);
    const kind = inferKind(who, view);
    const expr = String(opts.expression || who.expression || '').trim();
    const hpNow = Number(who.health?.now);
    const hpMax = Number(who.health?.max);
    const struck = Boolean(opts.struck || who.alive === false || (Number.isFinite(hpNow) && Number.isFinite(hpMax) && hpMax > 0 && hpNow <= hpMax * 0.4));

    if (kind === 'pc') {
        if (opts.respectStagePersona && view?.stage?.persona === 'hide') return mono(monogram, 'hidden');
        const ov = assignedArt(view, [expr ? `pc:${expr}` : '', 'pc:neutral'], monogram);
        if (ov) return ov;
        const want = expr || (opts.battle ? 'grim' : 'neutral');
        const sp = personaSpriteArtOf(view, want) || personaSpriteOf(view, want);
        if (safePortraitUrl(sp)) return pack(sp, 'persona-sprite', monogram, focusFor(view, 'pc:neutral', F_STAND));
        const por = personaPortraitOf(view);
        return safePortraitUrl(por) ? pack(por, 'persona-portrait', monogram, F_PORT) : mono(monogram);
    }

    if (kind === 'gm' || kind === 'house') {
        const gmId = String(who.gm || member?.gm || view?.frozen?.gm?.id || '').trim();
        const same = !gmId || gmId === view?.frozen?.gm?.id;
        const ov = assignedArt(view, [id && id !== 'gm' ? `party:${id}` : '', ...(same ? [struck ? 'gm:combat-struck' : 'gm:combat-ready', 'gm:combat-ready', 'gm:battle'] : [])], monogram);
        if (ov) return ov;
        if (opts.battle || kind === 'house') {
            const c = gmCombatArt(view, gmId, struck, expr, monogram);
            if (c) return c;
        }
        if (same) {
            const d = spriteFor(view?.frozen?.gm?.sprites, expr || 'neutral');
            if (safePortraitUrl(d)) return pack(d, 'gm-sprite', monogram, F_STAND);
        }
        return CORE_GM[gmId] ? pack(`img/boxes-and-kitties/core/${CORE_GM[gmId]}-neutral.webp`, 'gm-sprite', monogram, F_STAND) : mono(monogram);
    }

    if (kind === 'foe') {
        const slot = id ? `enemy:${id}` : '';
        return assignedArt(view, [slot], monogram)
            || (safePortraitUrl(who.portraitUrl || who.spriteUrl || who.portrait) ? pack(who.portraitUrl || who.spriteUrl || who.portrait, 'foe-direct', monogram, focusFor(view, slot)) : null)
            || (slot ? slotArt(view, slot, monogram, 'foe-matched') : null)
            || mono(monogram);
    }

    const ov = assignedArt(view, [id ? `party:${id}` : '', id ? `cast:${id}` : '', castId && castId !== id ? `cast:${castId}` : ''], monogram);
    if (ov) return ov;

    const inv = invitedLookup(view, castId) || (id && id !== castId ? invitedLookup(view, id) : null);
    const cst = castLookup(view, castId) || (id && id !== castId ? castLookup(view, id) : null);
    const direct = safePortraitUrl(who.portraitUrl || who.spriteUrl || who.portrait || member?.portraitUrl || member?.spriteUrl || member?.portrait || inv?.portraitUrl || inv?.portrait || cst?.portraitUrl || cst?.spriteUrl || cst?.portrait);
    if (direct) return pack(direct, (inv?.portraitUrl === direct || who.portraitUrl === direct && who.npcId) ? 'invited-cast' : 'member-portrait', monogram, focusFor(view, id ? `party:${id}` : `cast:${castId}`, isCatArtUrl(direct) ? F_STAND : F_PORT));

    const assets = view?.assets;
    if (assets && typeof assets === 'object') {
        for (const aid of [id, castId]) {
            if (!aid) continue;
            for (const k of [`party:${aid}`, `cast:${aid}`, aid]) {
                const u = safePortraitUrl(assets[k]?.url || assets[k]);
                if (u) return pack(u, 'asset', monogram, focusFor(view, id ? `party:${id}` : `cast:${castId}`));
            }
        }
    }

    for (const s of [id ? `party:${id}` : '', id ? `cast:${id}` : '', castId && castId !== id ? `cast:${castId}` : '']) {
        const hit = s ? slotArt(view, s, monogram, 'matched') : null;
        if (hit) return hit;
    }
    return mono(monogram);
}
