import { setImageSource } from '../../loaded-images.js';
import { personaPortraitOf, personaSpriteArtOf, safePortraitUrl, spriteFor } from './gm-face.js';

const CAT_RE = /(?:^|\/)(?:gm|ally|enemy|villain|cast|npcs?|pc|custom)-[a-z0-9-]+\.(?:png|webp|jpe?g)(?:$|[?#])/i;
const F_STAND = { x: 50, y: 20, framing: 'standing' };
const F_PORT = { x: 50, y: 25, framing: 'portrait' };
const F_MONO = { x: 50, y: 50, framing: 'monogram' };
const FRAMINGS = new Set(['standing', 'bust', 'creature', 'portrait', 'custom', 'monogram']);
const clamp = (v, fb) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(100, Math.round(Number(v)))) : fb);
const mono = (monogram, source = 'monogram') => ({ url: '', focal: { ...F_MONO }, source, monogram, isCatArt: false });

export const isCatArtUrl = u => typeof u === 'string' && CAT_RE.test(u);

export function monogramOf(name) {
    const w = String(name || '').trim().split(/\s+(?:['"‘“]\S+\s+)?/).filter(Boolean);
    return !w.length ? '?' : w.length === 1 ? w[0].slice(0, 2).toUpperCase() : `${w[0][0] || ''}${w[1][0] || ''}`.toUpperCase();
}

export function partyLookup(view, id) {
    if (!id) return null;
    const p = view?.state?.party, m = Array.isArray(p) ? p : p?.members || [...(p?.active || []), ...(p?.reserve || [])];
    if (Array.isArray(m)) return m.find(e => e && (e.id === id || e.npcId === id || e.castId === id)) || null;
    return m && typeof m === 'object' ? (m[id] || Object.values(m).find(e => e && (e.id === id || e.npcId === id || e.castId === id)) || null) : null;
}

export function castLookup(view, id) {
    if (!id) return null;
    const list = view?.cast?.members || view?.state?.cast || [];
    const hit = Array.isArray(list) ? (list.find(e => e && (e.id === id || e.slug === id)) || null) : (list && typeof list === 'object' ? (list[id] || null) : null);
    return hit || invitedOf(view, id);
}

const invitedOf = (v, id) => (id && Array.isArray(v?.invitedCast?.members) ? (v.invitedCast.members.find(e => e?.id === id) || null) : null);

function focusFor(v, s, fb = F_STAND) {
    const f = s ? v?.art?.actorFocus?.[s] : null;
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

const slotArt = (v, s, m, src) => {
    const u = safePortraitUrl(v?.art?.actorSprites?.[s]);
    return u ? pack(u, src, m, focusFor(v, s)) : null;
};

function assigned(v, slots, m) {
    const map = v?.art?.assignedSlots;
    if (!map || typeof map !== 'object') return null;
    for (const allowAuto of [false, true]) {
        for (const s of slots) {
            const e = s ? map[s] : null;
            if (!e) continue;
            const isAuto = Boolean(typeof e === 'object' && e.auto);
            if (!allowAuto && isAuto) continue;
            const hit = slotArt(v, s, m, 'override');
            if (hit) return hit;
            if (typeof e === 'object' && e.url) return pack(e.url, 'override', m, focusFor(v, s, { x: clamp(e.focalX, 50), y: clamp(e.focalY, 20), framing: 'custom' }));
        }
    }
    return null;
}

const isOutfitSrc = s => s === 'pack-genre' || s === 'saved';
const coreArt = (id, m) => pack(id === 'beau' || id === 'bella' ? `img/boxes-and-kitties/core/gm-${id}-neutral.webp` : id === 'mecha-kris' ? 'api/boxes-and-kitties/art/asset/gm-mecha-kris-neutral' : '', 'gm-sprite', m, F_STAND);

function gmCombat(v, gmId, struck, expr, m) {
    const sp = v?.art?.actorSprites || {};
    const gmObj = v?.frozen?.gm || v?.gm;
    const a = struck ? 'combat-struck' : 'combat-ready';
    const b = struck ? 'combat-ready' : 'combat-struck';
    const key = gmId || gmObj?.id || '';
    const same = !gmId || gmId === gmObj?.id;
    const keys = key ? [`gm:${key}:${a}`, `gm:${key}:${b}`] : [];
    if (same) keys.push(`gm:${a}`, `gm:${b}`, 'gm:battle');
    for (const k of keys) if (safePortraitUrl(sp[k])) return slotArt(v, k, m, 'gm-combat');
    const bc = same ? v?.art?.battleSprites?.gmCombat : null;
    const bUrl = safePortraitUrl(struck ? (bc?.struck || bc?.ready) : (bc?.ready || bc?.struck));
    if (bUrl) return pack(bUrl, 'gm-combat', m, focusFor(v, `gm:${a}`, F_STAND));
    if (same) {
        const d = spriteFor(gmObj?.sprites, expr || (struck ? 'wince' : 'grim'));
        if (safePortraitUrl(d)) return pack(d, 'gm-sprite', m, F_STAND);
        if (isOutfitSrc(v?.art?.gmAppearance?.source)) return null;
    }
    return coreArt(key, m);
}

function inferKind(w, v) {
    const k = String(w?.kind || w?.role || '').toLowerCase();
    if (k === 'pc' || k === 'player') return 'pc';
    if (k === 'foe' || k === 'enemy' || w?.side === 'foe' || w?.side === 'enemy') return 'foe';
    if (k === 'gm' || k === 'avatar' || w?.id === 'gm' || w?.id === 'gm:table') return 'gm';
    if (w?.gm) return 'house';
    const m = w?.id ? partyLookup(v, w.id) : null;
    return m?.gm ? 'house' : m ? 'party' : (k === 'member' || k === 'party' || k === 'ally' ? 'party' : 'cast');
}

export function resolveActorArt(view, actor, opts = {}) {
    const w = actor && typeof actor === 'object' ? actor : {};
    const id = String(w.id || '').trim();
    const mem = id ? partyLookup(view, id) : null;
    const declaredCast = String(w.castId || mem?.castId || '').trim();
    const declaredNpc = String(w.npcId || mem?.npcId || '').trim();
    const hasExplicitLink = Boolean(declaredCast || declaredNpc);
    const cid = String(declaredCast || declaredNpc || id).trim();
    const m = monogramOf(w.name || mem?.name || castLookup(view, cid)?.name || invitedOf(view, cid)?.name || id);
    const kind = inferKind(w, view);
    const expr = String(opts.expression || w.expression || '').trim();
    const hpNow = Number(w.health?.now ?? w.hp);
    const hpMax = Number(w.health?.max ?? w.hpMax);
    const ex = b => (expr && b ? `${b}:${expr}` : '');
    const struck = Boolean(opts.struck || w.alive === false || w.downed || (Number.isFinite(hpNow) && Number.isFinite(hpMax) && hpMax > 0 && hpNow <= hpMax * 0.4));

    if (kind === 'pc') {
        if (opts.respectStagePersona && view?.stage?.persona === 'hide') return mono(m, 'hidden');
        const ov = assigned(view, [expr ? `pc:${expr}` : '', 'pc:neutral'], m);
        if (ov) return ov;
        const want = expr || (opts.battle ? 'grim' : 'neutral');
        const sp = personaSpriteArtOf(view, want);
        if (safePortraitUrl(sp)) return pack(sp, 'persona-sprite', m, focusFor(view, 'pc:neutral', F_STAND));
        const por = personaPortraitOf(view);
        return safePortraitUrl(por) ? pack(por, 'persona-portrait', m, focusFor(view, 'pc:neutral', F_PORT)) : mono(m);
    }

    if (kind === 'gm' || kind === 'house') {
        const gmObj = view?.frozen?.gm || view?.gm;
        const gmId = String(w.gm || mem?.gm || gmObj?.id || '').trim();
        const same = !gmId || gmId === gmObj?.id;
        const ov = assigned(view, [id && id !== 'gm' ? `party:${id}` : '', ...(same && opts.battle ? [struck ? 'gm:combat-struck' : 'gm:combat-ready', 'gm:combat-ready', 'gm:battle'] : [])], m);
        if (ov) return ov;
        if (opts.battle) {
            const c = gmCombat(view, gmId, struck, expr, m);
            if (c) return c;
        }
        if (same) {
            const d = spriteFor(gmObj?.sprites, expr || 'neutral');
            if (safePortraitUrl(d)) return pack(d, 'gm-sprite', m, F_STAND);
            if (isOutfitSrc(view?.art?.gmAppearance?.source)) return mono(m);
        }
        return coreArt(gmId, m);
    }

    if (kind === 'foe') {
        const s = id ? `enemy:${id}` : '';
        const es = ex(s);
        const dir = w.portraitUrl || w.spriteUrl || w.portrait;
        const foeExpr = es ? slotArt(view, es, m, 'foe-matched') : null;
        const foeHit = foeExpr ? { ...foeExpr, focal: focusFor(view, s, foeExpr.focal) } : (s ? slotArt(view, s, m, 'foe-matched') : null);
        return assigned(view, [es, s], m) || (safePortraitUrl(dir) ? pack(dir, 'foe-direct', m, focusFor(view, s)) : null) || foeHit || mono(m);
    }

    // Never fall back to cast:<party id> when the actor explicitly declares a different castId/npcId.
    const slots = [
        id ? `party:${id}` : '',
        hasExplicitLink ? (cid ? `cast:${cid}` : '') : (id ? `cast:${id}` : ''),
    ].filter(Boolean);
    const exprSlots = expr ? slots.map(ex) : [];
    const baseSlots = [...slots.map(s => `${s}:neutral`), ...slots];
    const ov = (exprSlots.length ? assigned(view, exprSlots, m) : null) || assigned(view, baseSlots, m);
    if (ov) return ov;

    const inv = invitedOf(view, cid) || (!hasExplicitLink && id && id !== cid ? invitedOf(view, id) : null);
    const cst = castLookup(view, cid) || (!hasExplicitLink && id && id !== cid ? castLookup(view, id) : null);
    const dir = safePortraitUrl(w.portraitUrl || w.spriteUrl || w.portrait || mem?.portraitUrl || mem?.spriteUrl || mem?.portrait || inv?.portraitUrl || inv?.portrait || cst?.portraitUrl || cst?.spriteUrl || cst?.portrait);
    const fSlot = id ? `party:${id}` : `cast:${cid}`;
    if (dir) return pack(dir, (inv?.portraitUrl === dir || (w.portraitUrl === dir && w.npcId)) ? 'invited-cast' : 'member-portrait', m, focusFor(view, fSlot, isCatArtUrl(dir) ? F_STAND : F_PORT));

    const assets = view?.assets;
    if (assets && typeof assets === 'object') {
        const assetKeys = [
            ...(id ? [`party:${id}`] : []),
            ...(cid ? [`cast:${cid}`] : []),
            ...(!hasExplicitLink && id && id !== cid ? [`cast:${id}`] : []),
        ];
        for (const k of assetKeys) {
            const u = safePortraitUrl(assets[k]?.url || assets[k]);
            if (u) return pack(u, 'asset', m, focusFor(view, fSlot));
        }
    }

    for (const s of slots) {
        if (!s) continue;
        const es = ex(s);
        const exprHit = es ? slotArt(view, es, m, 'matched') : null;
        if (exprHit) return { ...exprHit, focal: focusFor(view, s, exprHit.focal) };
        const hit = slotArt(view, s, m, 'matched');
        if (hit) return hit;
    }
    return mono(m);
}

/** An actor's picture, else another of their own when it did not load. `broken` maps an address to when it may be tried again. */
export function pictureOf(actor, view, broken) {
    const works = url => url && !(broken.get(url) > Date.now());
    if (!actor?.portraitUrl || works(actor.portraitUrl)) return actor?.portraitUrl;
    const { actorId: id, role } = actor;
    return [resolveActorArt(view, { id, kind: role }).url, role === 'player' ? personaPortraitOf(view) : partyLookup(view, id)?.portraitUrl].find(works);
}

export function paintActor(slot, img, actor, focus = 'rest', { view, broken, sprites, load, failed }) {
    const d = slot.dataset, url = pictureOf(actor, view, broken);
    d.bkFocus = url ? focus : 'rest';
    d.bkDimmed = String(actor?.state === 'dimmed');
    delete d.bkPersonaActor;
    delete img.dataset.bkWantUrl;
    const initials = !url && actor?.showInitials;
    if (initials) d.bkInitials = actor.monogram;
    else delete d.bkInitials;
    slot.hidden = !url && !initials;
    if (slot.hidden) {
        img.removeAttribute('src');
        d.bkActorState = 'empty';
        for (const key of ['bkRole', 'bkKind', 'bkSpeaker', 'bkActorId', 'bkSpeaking']) delete d[key];
        return;
    }
    const id = actor.actorId, now = d.bkActorId === id && img.complete && img.naturalWidth > 0 ? img.getAttribute('src') : '';
    // Another speaker waits in their own plain picture, never in the former speaker's.
    const plain = now || url?.replace(/-\w+$/, '');
    if (d.bkActorId !== id) img.removeAttribute('src');
    if (initials) img.removeAttribute('src');
    else if (now !== url && !sprites?.ready(url) && (now || sprites?.ready(plain)) && typeof Image === 'function') {
        setImageSource(img, plain);
        img.dataset.bkWantUrl = url;
        load(url).then((ok) => {
            if (img.dataset.bkWantUrl !== url) return;
            delete img.dataset.bkWantUrl;
            if (ok !== false) setImageSource(img, url);
            else failed(url);
        });
    } else {
        setImageSource(img, url);
    }
    Object.assign(d, {
        bkActorState: actor.state || 'active',
        bkRole: actor.role || 'gm',
        bkKind: actor.isCatArt || actor.isSpriteArt ? 'sprite' : 'portrait',
        bkSpeaker: id,
        bkActorId: id,
        bkSpeaking: String(focus === 'speaking'),
    });
    if (actor.role === 'player') d.bkPersonaActor = 'true';
}
