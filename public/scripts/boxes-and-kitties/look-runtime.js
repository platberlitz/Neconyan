import { UI_DEVICE_STORAGE_KEY } from './shared/craft.js';
import { applyLook } from './ui.js';
import * as schema from './shared/ui-schema.js';
import * as compiler from './shared/look-css.js';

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
        /* Private windows can refuse storage; the look still draws for this visit. */
    }
}

function reducedMotion() {
    return document.body.classList.contains('reduced-motion') || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function writeLookCustomCss(state, ui) {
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
    writeUiVars(state);
    writeLookCustomCss(state, ui);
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
        draw: ({ ui, device, campaignId, campaignUi, safeBypass } = {}) => {
            if (device !== undefined) state.look.device = device;
            if (ui !== undefined) state.look.ui = ui;
            if (campaignId !== undefined) state.look.campaignId = campaignId;
            if (campaignUi !== undefined) state.look.campaignUi = campaignUi;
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
        safeBypass: (bypass = true) => {
            state.look.safeBypass = Boolean(bypass);
            draw();
            return state.look.drawn;
        },
        resetCustomCss: async (campaignId = state.look.campaignId) => {
            state.look.safeBypass = true;
            draw();
            const strip = raw => (raw ? schema.stripLookStyle(raw) : raw);
            if (campaignId && state.look.campaignUi?.style) {
                state.look.campaignUi = strip(state.look.campaignUi);
                await state.api.putCampaignLook(campaignId, state.look.campaignUi).catch(() => null);
            }
            if (state.look.device?.style) {
                state.look.device = strip(state.look.device);
                writeDeviceLook(state.look.device);
            }
            if (state.look.ui?.style) {
                const nextUi = strip(state.look.ui);
                const saved = await state.api.putUi(state.look.revision, nextUi).catch(() => null);
                if (saved?.ui) {
                    state.look.revision = saved.revision;
                    state.look.ui = schema.safeUi(saved.ui);
                } else {
                    state.look.ui = nextUi;
                }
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
