import { UI_DEVICE_STORAGE_KEY } from './shared/craft.js';
import { applyLook } from './look-css.js';
import * as schema from './shared/ui-schema.js';
import * as compiler from './shared/look-css.js';
import {
    contrastRatio,
    enforceContrast,
    isValidSpeakerKey,
    relativeLuminance,
    resolveSpeakerColours,
    rgbToHex,
    speakerKeyFor,
} from './shared/dialogue-colours.js';

const DEFAULT_HOUSE_SPEAKERS = Object.freeze([
    { key: 'pc', name: 'Player', role: 'player' },
    { key: 'gm:beau', name: 'Beau', role: 'gm' },
    { key: 'gm:bella', name: 'Bella', role: 'gm' },
    { key: 'gm:mecha-kris', name: 'Mecha-Kris', role: 'gm' },
]);

let surfaceProbe = null;

function resolveCssColourToHex(raw) {
    const direct = parseRgbCss(raw);
    if (direct) return direct;
    try {
        if (!surfaceProbe && document.body) {
            surfaceProbe = document.createElement('span');
            surfaceProbe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;pointer-events:none;visibility:hidden;';
            document.body.append(surfaceProbe);
        }
        if (!surfaceProbe) return null;
        surfaceProbe.style.color = '';
        surfaceProbe.style.color = raw;
        return parseRgbCss(getComputedStyle(surfaceProbe).color);
    } catch {
        return null;
    }
}

function readDeviceLook() {
    try {
        const stored = JSON.parse(localStorage.getItem(UI_DEVICE_STORAGE_KEY) || 'null');
        return stored && typeof stored === 'object' && stored.ui ? stored.ui : null;
    } catch {
        return null;
    }
}

function writeDeviceLook(ui) {
    try {
        if (ui) localStorage.setItem(UI_DEVICE_STORAGE_KEY, JSON.stringify({ ui }));
        else localStorage.removeItem(UI_DEVICE_STORAGE_KEY);
    } catch {
        /* Private windows can refuse storage. */
    }
}

function reducedMotion() {
    return document.body.classList.contains('reduced-motion') || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function parseRgbCss(raw) {
    const text = String(raw || '').trim();
    if (!text) return null;
    const hexMatch = /^#([0-9a-f]{6})$/i.exec(text);
    if (hexMatch) return `#${hexMatch[1].toLowerCase()}`;
    const rgbMatch = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(text);
    if (rgbMatch) return rgbToHex(Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3]));
    const srgbMatch = /^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/i.exec(text);
    if (srgbMatch) return rgbToHex(Number(srgbMatch[1]) * 255, Number(srgbMatch[2]) * 255, Number(srgbMatch[3]) * 255);
    return null;
}

function sampleSurfaceInfo(root) {
    const toneAttr = document.documentElement?.dataset?.sbSurfaceTone || '';
    const fallbackDark = toneAttr !== 'light';
    const fallbackHex = fallbackDark ? '#1e1c24' : '#f6efe4';
    try {
        const probe = root?.querySelector('.bk-bubble') || root?.querySelector('.bk-manuscript') || root || document.body;
        const style = probe ? window.getComputedStyle(probe) : null;
        const rawSurface = style?.getPropertyValue('--bk-surface')?.trim()
            || style?.getPropertyValue('--neco-surface')?.trim()
            || style?.backgroundColor;
        const hex = resolveCssColourToHex(rawSurface) || fallbackHex;
        const isDark = relativeLuminance(hex) < 0.35;
        return { surfaceHex: hex, isDarkSurface: isDark };
    } catch {
        return { surfaceHex: fallbackHex, isDarkSurface: fallbackDark };
    }
}

export function extractSpeakersFromView(view) {
    const byKey = new Map();
    const push = (key, name, role) => {
        if (!isValidSpeakerKey(key) || key === 'narrator') return;
        const cleanName = String(name || '').trim();
        if (!byKey.has(key)) byKey.set(key, { key, name: cleanName || key, role: role || 'npc' });
        else if (cleanName && byKey.get(key).name === key) byKey.get(key).name = cleanName;
    };
    const pcName = view?.persona?.name || view?.state?.sheet?.name || view?.character?.name || view?.frozen?.characterName || 'Player';
    push('pc', pcName, 'player');

    const gmId = view?.gm?.id || view?.frozen?.gmPackId || 'beau';
    const gmName = view?.gm?.name || view?.frozen?.gmName || 'GM';
    push(speakerKeyFor({ role: 'gm', id: gmId }, view), gmName, 'gm');

    for (const member of view?.party?.roster ?? view?.party?.members ?? []) {
        const key = speakerKeyFor({ role: 'party', id: member?.id, name: member?.name }, view);
        push(key, member?.name || member?.id, 'party');
    }
    for (const npc of view?.scene?.npcs ?? view?.npcs ?? view?.world?.npcs ?? []) {
        const key = speakerKeyFor({ role: 'npc', id: npc?.id, name: npc?.name }, view);
        push(key, npc?.name || npc?.id, 'npc');
    }
    const turns = Array.isArray(view?.turns) ? view.turns : [];
    const recent = view?.latestTurn ? [...turns, view.latestTurn] : turns;
    for (const turn of recent) {
        for (const line of turn?.lines ?? []) {
            const isPlayer = line?.tag === 'player' || line?.speaker === 'pc' || line?.speaker === 'player' || line?.role === 'player';
            const role = line?.role || (isPlayer ? 'player' : (line?.speaker === 'gm' || line?.tag === 'narrate' || (line?.tag === 'aside' && !line?.speaker) ? 'gm' : 'npc'));
            const id = isPlayer ? 'pc' : (line?.id || line?.speaker);
            const name = isPlayer ? pcName : (line?.name || line?.speaker);
            const key = speakerKeyFor({ role, id, name }, view);
            push(key, name, role);
        }
    }
    for (const def of DEFAULT_HOUSE_SPEAKERS) {
        if (!byKey.has(def.key)) byKey.set(def.key, { ...def });
    }
    return [...byKey.values()];
}

function writeLookCustomCss(state, ui) {
    const node = document.getElementById('bk-look-custom');
    const style = ui?.style;
    if (state.look.safeBypass) {
        if (node) node.textContent = '';
        state.look.customCssActive = false;
        state.root.dataset.bkCustomCss = 'bypassed';
        return;
    }
    if (!style?.enabled || !String(style.css || '').trim()) {
        if (node) node.textContent = '';
        state.look.customCssActive = false;
        state.root.dataset.bkCustomCss = 'off';
        return;
    }
    const compiled = compiler.compileLookCss(style.css);
    if (node) node.textContent = compiled.ok ? compiled.css : '';
    state.look.customCssActive = Boolean(compiled.ok && compiled.css);
    state.root.dataset.bkCustomCss = state.look.customCssActive ? 'active' : 'off';
}

let contrastRaf = 0;
let contrastObserver = null;
let contrastObservedRoot = null;
let colourCanvasCtx = null;

function parseCssColourToRgba(value) {
    const raw = String(value || '').trim();
    if (!raw || raw === 'transparent') return [0, 0, 0, 0];
    const m = raw.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/i);
    if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(m[4])))];
    // Rasterise modern CSS colour syntaxes (color(srgb ...), oklab, oklch, color-mix, hsl) via a cleared 1x1 canvas.
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    try {
        if (!colourCanvasCtx) {
            const canvas = document.createElement('canvas');
            canvas.width = 1;
            canvas.height = 1;
            colourCanvasCtx = canvas.getContext('2d', { willReadFrequently: true });
        }
        if (!colourCanvasCtx) return null;
        colourCanvasCtx.clearRect(0, 0, 1, 1);
        colourCanvasCtx.fillStyle = 'rgba(0, 0, 0, 0)';
        colourCanvasCtx.fillStyle = raw;
        colourCanvasCtx.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = colourCanvasCtx.getImageData(0, 0, 1, 1).data;
        return [r, g, b, a / 255];
    } catch {
        return null;
    }
}

function compositedBackgroundHex(node, fallbackDark = true) {
    const layers = [];
    let cur = node;
    while (cur && cur.nodeType === 1) {
        const bg = parseCssColourToRgba(getComputedStyle(cur).backgroundColor);
        if (bg && bg[3] > 0.004) {
            layers.push(bg);
            if (bg[3] >= 0.995) break;
        }
        cur = cur.parentElement;
    }
    let [r, g, b] = fallbackDark ? [24, 22, 29] : [255, 255, 255];
    for (let i = layers.length - 1; i >= 0; i -= 1) {
        const [lr, lg, lb, la] = layers[i];
        r = lr * la + r * (1 - la);
        g = lg * la + g * (1 - la);
        b = lb * la + b * (1 - la);
    }
    return rgbToHex(Math.round(r), Math.round(g), Math.round(b));
}

function fitNodeContrast(node, varName, fallbackDark) {
    node.style.removeProperty(varName);
    const fg = parseCssColourToRgba(getComputedStyle(node).color);
    if (!fg) return;
    const fgHex = rgbToHex(Math.round(fg[0]), Math.round(fg[1]), Math.round(fg[2]));
    const bgHex = compositedBackgroundHex(node, fallbackDark);
    if (contrastRatio(fgHex, bgHex) >= 4.5) return;
    const adjusted = enforceContrast(fgHex, bgHex, 4.5);
    const next = adjusted?.colour && adjusted.colour !== fgHex ? adjusted.colour : '';
    if (next) node.style.setProperty(varName, next);
}

/** Ensures colourised speaker names & speech text keep >= 4.5:1 against their actual composited background. */
export function syncRenderedSpeakerContrast(root) {
    if (!root || typeof getComputedStyle !== 'function') return;
    const mode = root.dataset?.bkDialogueMode || 'off';
    const names = root.querySelectorAll('.bk-bubble[data-bk-speaker-key] .bk-bubble-name');
    const texts = root.querySelectorAll('.bk-bubble[data-bk-speaker-key][data-bk-kind="speech"] .bk-bubble-text');
    if (mode === 'off') {
        for (const el of names) el.style.removeProperty('--bk-speaker-name-colour');
        for (const el of texts) el.style.removeProperty('--bk-speaker-text-colour');
        return;
    }
    const { isDarkSurface } = sampleSurfaceInfo(root);
    if (mode === 'names' || mode === 'both') {
        for (const el of names) fitNodeContrast(el, '--bk-speaker-name-colour', isDarkSurface);
    } else {
        for (const el of names) el.style.removeProperty('--bk-speaker-name-colour');
    }
    if (mode === 'speech' || mode === 'both') {
        for (const el of texts) fitNodeContrast(el, '--bk-speaker-text-colour', isDarkSurface);
    } else {
        for (const el of texts) el.style.removeProperty('--bk-speaker-text-colour');
    }
}

function scheduleSpeakerContrast(root) {
    if (!root) return;
    if (typeof MutationObserver === 'function' && contrastObservedRoot !== root) {
        contrastObserver?.disconnect();
        contrastObservedRoot = root;
        contrastObserver = new MutationObserver(records => {
            for (const rec of records) {
                if (rec.type === 'attributes') { scheduleSpeakerContrast(root); return; }
                for (const added of rec.addedNodes) {
                    if (added.nodeType === 1 && (added.matches?.('.bk-bubble') || added.querySelector?.('.bk-bubble'))) {
                        scheduleSpeakerContrast(root);
                        return;
                    }
                }
            }
        });
        contrastObserver.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-bk-layout', 'data-bk-dialogue-mode', 'data-bk-dialogue-highlight', 'data-bk-surface-tone'] });
        if (typeof document !== 'undefined' && document.documentElement) {
            contrastObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-sb-surface-tone', 'data-sb-text-tone', 'style'] });
        }
    }
    if (typeof requestAnimationFrame !== 'function') {
        syncRenderedSpeakerContrast(root);
        return;
    }
    if (contrastRaf) return;
    contrastRaf = requestAnimationFrame(() => {
        contrastRaf = 0;
        syncRenderedSpeakerContrast(root);
    });
}

function writeDialogueColoursCss(state, values, ui) {
    const node = document.getElementById('bk-dialogue-colours');
    const dialogue = values?.dialogue ?? {};
    const { surfaceHex, isDarkSurface } = sampleSurfaceInfo(state.root);
    const speakers = Array.isArray(state.look.speakers) && state.look.speakers.length
        ? state.look.speakers
        : [...DEFAULT_HOUSE_SPEAKERS];
    const storedEntries = state.look.campaignColours?.entries ?? {};
    const resolved = resolveSpeakerColours({
        speakers,
        storedEntries,
        dialogue,
        dialoguePalette: ui?.dialoguePalette ?? {},
        surfaceHex,
        isDarkSurface,
    });
    state.look.resolvedColours = resolved;
    if (!node) return;
    if (dialogue.mode === 'off') {
        node.textContent = '';
        scheduleSpeakerContrast(state.root);
        return;
    }
    const rules = [
        `#bk-root { --bk-narrator-colour: ${resolved.narrator.colour}; }`,
    ];
    for (const [key, item] of Object.entries(resolved.speakers)) {
        if (!isValidSpeakerKey(key)) continue;
        rules.push(
            `#bk-root .bk-bubble[data-bk-speaker-key="${key}"] { --bk-speaker-colour: ${item.colour}; --bk-speaker-bg: ${item.highlightBg}; }`,
        );
    }
    node.textContent = rules.join('\n');
    // Fit straight away: waiting a frame paints the new colour unfitted once.
    syncRenderedSpeakerContrast(state.root);
    scheduleSpeakerContrast(state.root);
}

export function drawLookRuntime(state, writeUiVars) {
    const activeCampaignUi = state.look.campaignId && state.look.campaignUi ? state.look.campaignUi : null;
    const effective = compiler.resolveEffectiveLook({
        campaignUi: activeCampaignUi,
        deviceUi: state.look.device,
        accountUi: state.look.ui,
        fallbackUi: schema.defaultUi(),
    });
    const ui = schema.safeUi(effective.ui);
    const device = state.root.dataset.bkDevice === 'phone' ? 'phone' : 'desktop';
    const activePreset = schema.presetForDevice(ui, device);
    const { values, capped } = schema.applyPerfCaps(schema.resolveUi(ui, { device }), {
        perf: state.root.dataset.bkPerf,
        reducedMotion: reducedMotion(),
        phone: device === 'phone',
    });
    state.look.drawn = { preset: activePreset, device, values, capped, source: effective.source, ui };
    applyLook(state.root, values, activePreset);
    state.root.dataset.bkSpriteSize = String(schema.spriteSize(values, activePreset));
    writeUiVars(state);
    writeLookCustomCss(state, ui);
    writeDialogueColoursCss(state, values, ui);
    state.table?.setFlow?.(values.type?.flow || 'pages');
    state.table?.setLayout?.({ preset: activePreset, device, flow: values.type?.flow || 'pages' });
}

export async function initLookRuntime(state, writeUiVars) {
    const settings = await state.api.settings().catch(() => null);
    state.look.schema = schema;
    state.look.compiler = compiler;
    state.look.revision = settings?.revision ?? 0;
    state.look.values = settings?.values ?? null;
    state.look.ui = schema.safeUi(settings?.ui);
    const device = readDeviceLook();
    state.look.device = device ? schema.safeUi(device) : null;
    drawLookRuntime(state, writeUiVars);
}

export function createLookControls(state, draw) {
    return {
        get: () => ({ ...state.look }),
        draw: ({ ui, device, campaignId, campaignUi, campaignColours, speakers, safeBypass } = {}) => {
            if (device !== undefined) state.look.device = device;
            if (ui !== undefined) state.look.ui = ui;
            if (campaignId !== undefined) state.look.campaignId = campaignId;
            if (campaignUi !== undefined) state.look.campaignUi = campaignUi;
            if (campaignColours !== undefined) state.look.campaignColours = campaignColours;
            if (speakers !== undefined) state.look.speakers = speakers;
            if (safeBypass !== undefined) state.look.safeBypass = Boolean(safeBypass);
            writeDeviceLook(state.look.device);
            draw();
            return state.look.drawn;
        },
        setCampaignLook: (campaignId, campaignUi) => {
            state.look.campaignId = campaignId || null;
            state.look.campaignUi = campaignUi ? schema.safeUi(campaignUi) : null;
            draw();
            return state.look.drawn;
        },
        setCampaignColours: (campaignId, data) => {
            state.look.campaignColours = data ? { campaignId, revision: data.revision ?? 0, entries: data.entries ?? {} } : null;
            draw();
            return state.look.resolvedColours;
        },
        setSpeakers: speakers => {
            state.look.speakers = Array.isArray(speakers) ? speakers : null;
            draw();
            return state.look.resolvedColours;
        },
        saveSpeakerColours: async (campaignId, payload) => {
            const targetId = campaignId || state.look.campaignId;
            if (!targetId) return null;
            const currentRev = state.look.campaignColours?.campaignId === targetId
                ? (state.look.campaignColours?.revision ?? 0)
                : 0;
            const saved = await state.api.putCampaignColours(targetId, {
                revision: payload?.revision ?? currentRev,
                changes: payload?.changes ?? [],
                resetAll: Boolean(payload?.resetAll),
                preserveLocked: payload?.preserveLocked !== false,
            });
            state.look.campaignColours = {
                campaignId: targetId,
                revision: saved.revision ?? currentRev + 1,
                entries: saved.entries ?? {},
            };
            draw();
            return saved;
        },
        getResolvedColours: () => state.look.resolvedColours ?? null,
        safeBypass: (bypass = true) => {
            state.look.safeBypass = Boolean(bypass);
            draw();
            return state.look.drawn;
        },
        resetCustomCss: async (campaignId = state.look.campaignId) => {
            state.look.safeBypass = true;
            draw();
            const strip = raw => (raw ? schema.stripLookStyle(raw) : raw);
            const failed = [];
            if (campaignId && state.look.campaignUi?.style) {
                const nextCampaign = strip(state.look.campaignUi);
                try {
                    await state.api.putCampaignLook(campaignId, nextCampaign);
                    state.look.campaignUi = nextCampaign;
                } catch {
                    failed.push('adventure look');
                }
            }
            if (state.look.device?.style) {
                state.look.device = strip(state.look.device);
                writeDeviceLook(state.look.device);
            }
            if (state.look.ui?.style) {
                const nextUi = strip(state.look.ui);
                try {
                    const saved = await state.api.putUi(state.look.revision, nextUi);
                    if (saved?.ui) {
                        state.look.revision = saved.revision;
                        state.look.ui = schema.safeUi(saved.ui);
                    } else {
                        state.look.ui = nextUi;
                    }
                } catch {
                    failed.push('account look');
                }
            }
            if (failed.length) {
                draw();
                throw new Error(`Could not clear custom CSS for: ${failed.join(', ')}. Safe look stays on until you retry.`);
            }
            state.look.safeBypass = false;
            draw();
        },
        adopt: settings => {
            state.look.revision = settings.revision;
            if (settings.values) state.look.values = settings.values;
            state.look.ui = schema.safeUi(settings.ui);
            draw();
        },
    };
}
