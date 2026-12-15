import { setImageSource } from '../../loaded-images.js';
import { getExtensionCapability } from '../../neconyan-conversation/extension-capabilities.js';
import { button, clear, h, heading, icon, sectionTitle } from '../ui.js';
import { createWorkingCard } from '../components/working.js';

const MAX_UPLOAD_BYTES = 6 * 1024 * 1024;
const ALLOWED_UPLOAD_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

const SOURCE_LABELS = Object.freeze({
    pack: 'Pack Art',
    qig: 'Quick Image Gen',
    upload: 'Custom Upload',
});

function clampPercent(value, fallback = 50) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(100, Math.round(n)));
}

function packUrlForSlot(packDefaults, slot) {
    if (!packDefaults) return '';
    if (slot === 'scene' || slot.startsWith('location:')) {
        return packDefaults.sceneBg || '';
    }
    if (slot.startsWith('gm:')) {
        const expr = slot.slice(3);
        const sprites = packDefaults.gmSprites || {};
        const direct = sprites[expr] || packDefaults.actorSprites?.[slot] || sprites.neutral || '';
        return direct.startsWith('api/') ? `/${direct}` : direct;
    }
    const actorUrl = packDefaults.actorSprites?.[slot] || '';
    return actorUrl.startsWith('api/') ? `/${actorUrl}` : actorUrl;
}

function sourceBadgeLabel(source) {
    if (source === 'qig') return 'Quick Image Gen';
    if (source === 'upload') return 'Custom Upload';
    return 'Pack default';
}

function readBrowserQigState() {
    try {
        const cap = getExtensionCapability('quick-image-gen');
        if (!cap) return { available: false, snapshot: null };
        const snapshot = typeof cap.getSettingsSnapshot === 'function' ? cap.getSettingsSnapshot() : null;
        return { available: true, snapshot };
    } catch {
        return { available: false, snapshot: null };
    }
}

function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read that image file.'));
        reader.readAsDataURL(file);
    });
}

function defaultSlotsList(data) {
    const raw = data?.availableSlots;
    if (Array.isArray(raw) && raw.length) {
        return raw;
    }
    if (raw && typeof raw === 'object' && (Array.isArray(raw.backgrounds) || Array.isArray(raw.sprites))) {
        const list = [
            ...(Array.isArray(raw.backgrounds) ? raw.backgrounds : []),
            ...(Array.isArray(raw.sprites) ? raw.sprites : []),
        ];
        if (list.length) return list;
    }
    return [
        { slot: 'scene', kind: 'background', label: 'Current scene background' },
        { slot: 'gm:neutral', kind: 'sprite', label: 'Game Master: Neutral' },
        { slot: 'gm:pleased', kind: 'sprite', label: 'Game Master: Pleased' },
        { slot: 'gm:dramatic', kind: 'sprite', label: 'Game Master: Dramatic' },
        { slot: 'gm:worried', kind: 'sprite', label: 'Game Master: Worried' },
        { slot: 'gm:mischievous', kind: 'sprite', label: 'Game Master: Mischievous' },
        { slot: 'gm:battle', kind: 'sprite', label: 'Game Master: Battle' },
    ];
}

const PERSONA_EXPRESSIONS = Object.freeze([
    'neutral', 'pleased', 'worried', 'grim',
    'smug', 'flustered', 'shocked', 'wince',
    'laughing', 'thinking', 'proud', 'mourning',
]);
const DEFAULT_PACK_EXPRESSIONS = Object.freeze(['pleased', 'worried', 'shocked', 'smug']);

function isPersonaSlot(slot) {
    return typeof slot === 'string' && slot.startsWith('pc:');
}

function isGmSlot(slot) {
    return typeof slot === 'string' && slot.startsWith('gm:');
}

function expressionTitle(expr) {
    const clean = String(expr || 'neutral').trim();
    return clean ? `${clean.slice(0, 1).toUpperCase()}${clean.slice(1)}` : 'Neutral';
}

export function renderAssetStudio({ campaignId = '', initial = null, qigStatus = null, initialSlot = '', api, actions = {} }) {
    let data = initial || {
        campaignId: campaignId || null,
        archived: false,
        readOnly: !campaignId,
        assets: [],
        slots: {},
        availableSlots: defaultSlotsList(null),
        packDefaults: null,
        persona: null,
        qig: qigStatus || null,
    };
    const requestedSlot = String(initialSlot || '').trim();
    let category = requestedSlot && requestedSlot !== 'scene' && !requestedSlot.startsWith('location:') ? 'sprite' : 'background';
    let sourceTab = isPersonaSlot(requestedSlot) ? 'qig' : 'pack';
    let viewTab = 'make';
    let selectedSlot = requestedSlot || 'scene';
    let busy = false;
    let pendingDataUrl = '';
    let pendingFileName = '';
    let uploadCutout = true;
    let qigCutout = true;
    let qigKeyColour = 'magenta';
    let qigUseEdit = false;
    let qigRefSource = 'none';
    let qigDetails = '';
    let globalArtInstructions = '';
    let settingsRev = 0;
    let packExpressions = [...DEFAULT_PACK_EXPRESSIONS];
    let focalX = 50;
    let focalY = 50;
    let assetVersion = 0;

    const browserQig = readBrowserQigState();
    const status = h('p', { class: 'bk-announce', role: 'status', 'aria-live': 'polite' });
    const workingCard = createWorkingCard({ label: 'Working on artwork...', compact: true });
    workingCard.setActive(false);
    const viewTabs = h('div', { class: 'bk-as-tabs bk-as-mode-tabs', role: 'tablist', 'aria-label': 'Studio section' });
    const catTabs = h('div', { class: 'bk-as-tabs', role: 'tablist', 'aria-label': 'Artwork type' });
    const slotList = h('div', { class: 'bk-as-slots', role: 'group', 'aria-label': 'Artwork slots' });
    const personaExprBar = h('div', { class: 'bk-as-persona-exprs', role: 'group', 'aria-label': 'My Persona expressions', hidden: true });
    const previewHost = h('div', { class: 'bk-as-previews' });
    const sourceTabs = h('div', { class: 'bk-as-tabs bk-as-source-tabs', role: 'tablist', 'aria-label': 'Artwork source' });
    const sourceBody = h('div', { class: 'bk-as-panel', role: 'tabpanel', 'aria-label': 'Artwork source options' });
    const libraryHost = h('div', { class: 'bk-as-library' });
    const makePanel = h('div', { class: 'bk-as-section', role: 'tabpanel', dataset: { bkAsSection: 'make' } }, [
        slotList,
        personaExprBar,
        previewHost,
        sourceTabs,
        sourceBody,
    ]);
    const savedPanel = h('div', { class: 'bk-as-section', role: 'tabpanel', dataset: { bkAsSection: 'saved' }, hidden: true }, [
        libraryHost,
    ]);

    // Stable preview image nodes so setImageSource swaps without blinking.
    const phoneBgImg = h('img', { class: 'bk-as-frame-bg', alt: '', decoding: 'async', draggable: 'false', hidden: true });
    const phoneSpriteImg = h('img', { class: 'bk-as-frame-sprite', alt: '', decoding: 'async', draggable: 'false', hidden: true });
    const desktopBgImg = h('img', { class: 'bk-as-frame-bg', alt: '', decoding: 'async', draggable: 'false', hidden: true });
    const desktopSpriteImg = h('img', { class: 'bk-as-frame-sprite', alt: '', decoding: 'async', draggable: 'false', hidden: true });
    const previewMeta = h('div', { class: 'bk-as-preview-meta' });

    function activeQig() {
        return data.qig || qigStatus || { available: false, configured: false, supportsEdit: false, reason: 'Quick Image Gen status could not be checked.' };
    }

    function canMutate() {
        return Boolean(campaignId) && !data.readOnly && !data.archived;
    }

    function slotsForCategory(cat) {
        return defaultSlotsList(data).filter(entry => entry.kind === cat);
    }

    function ensureSelectedSlot() {
        const list = slotsForCategory(category);
        if (!list.some(entry => entry.slot === selectedSlot)) {
            selectedSlot = list[0]?.slot || (category === 'background' ? 'scene' : 'gm:neutral');
        }
        const assigned = data.slots?.[selectedSlot] || null;
        focalX = clampPercent(assigned?.focalX ?? assigned?.focal?.x, 50);
        focalY = clampPercent(assigned?.focalY ?? assigned?.focal?.y, category === 'background' ? 50 : 35);
    }

    function withVersion(url) {
        if (!url) return '';
        if (url.startsWith('data:')) return url;
        const sep = url.includes('?') ? '&' : '?';
        return assetVersion ? `${url}${sep}v=${assetVersion}` : url;
    }

    function currentSlotDisplay() {
        const assigned = data.slots?.[selectedSlot] || null;
        const packUrl = packUrlForSlot(data.packDefaults, selectedSlot);
        const bgAssigned = data.slots?.scene || null;
        const sceneBgUrl = bgAssigned?.url || packUrlForSlot(data.packDefaults, 'scene');

        if (category === 'background') {
            const activeUrl = pendingDataUrl && sourceTab === 'upload'
                ? pendingDataUrl
                : (assigned?.url ? withVersion(assigned.url) : packUrl);
            const activeSource = pendingDataUrl && sourceTab === 'upload'
                ? 'Unsaved preview'
                : (assigned?.url ? sourceBadgeLabel(assigned.source) : 'Pack default');
            return {
                bgUrl: activeUrl,
                spriteUrl: '',
                activeSource,
                hasOverride: Boolean(assigned?.url),
                assigned,
                packUrl,
            };
        }

        const gmApp = isGmSlot(selectedSlot) ? (data.packDefaults?.gmAppearance || null) : null;
        const gmManaged = Boolean(gmApp?.overrideManualGm);
        const personaFallbackUrl = isPersonaSlot(selectedSlot)
            ? (data.slots?.['pc:neutral']?.url ? withVersion(data.slots['pc:neutral'].url) : (data.persona?.portraitUrl || ''))
            : '';
        const spriteUrl = pendingDataUrl && sourceTab === 'upload'
            ? pendingDataUrl
            : (!gmManaged && assigned?.url ? withVersion(assigned.url) : (personaFallbackUrl || packUrl));
        const gmSourceLabel = gmApp?.source === 'pack-genre'
            ? 'Genre outfit'
            : (gmApp?.source === 'saved' ? 'Saved genre outfit' : 'Pack default');
        const activeSource = pendingDataUrl && sourceTab === 'upload'
            ? 'Unsaved preview'
            : (!gmManaged && assigned?.url
                ? sourceBadgeLabel(assigned.source)
                : (isPersonaSlot(selectedSlot)
                    ? (data.slots?.['pc:neutral']?.url ? 'Neutral fallback' : (data.persona?.portraitUrl ? 'Persona portrait' : 'No sprite yet'))
                    : gmSourceLabel));
        return {
            bgUrl: sceneBgUrl ? withVersion(sceneBgUrl) : '',
            spriteUrl,
            activeSource,
            hasOverride: Boolean(assigned?.url),
            assigned,
            packUrl,
        };
    }

    function syncPreviewImages() {
        const info = currentSlotDisplay();
        const bgFocal = category === 'background'
            ? `${focalX}% ${focalY}%`
            : `${clampPercent(data.slots?.scene?.focal?.x, 50)}% ${clampPercent(data.slots?.scene?.focal?.y, 50)}%`;
        const spriteFocal = `${focalX}% ${focalY}%`;

        for (const img of [phoneBgImg, desktopBgImg]) {
            if (info.bgUrl) {
                setImageSource(img, info.bgUrl);
                img.style.objectPosition = bgFocal;
                img.hidden = false;
            } else {
                img.hidden = true;
            }
        }
        for (const img of [phoneSpriteImg, desktopSpriteImg]) {
            if (info.spriteUrl) {
                setImageSource(img, info.spriteUrl);
                img.style.objectPosition = spriteFocal;
                img.hidden = false;
            } else {
                img.hidden = true;
            }
        }

        const slotMeta = slotsForCategory(category).find(item => item.slot === selectedSlot);
        clear(previewMeta);
        previewMeta.append(
            h('div', { class: 'bk-as-meta-copy' }, [
                h('strong', { text: slotMeta?.label || selectedSlot }),
                h('span', { class: 'bk-badge', text: info.activeSource }),
            ]),
        );
        if (canMutate() && info.hasOverride) {
            previewMeta.append(h('div', { class: 'bk-as-meta-actions' }, [
                button('Save framing', {
                    iconName: 'fa-check',
                    className: 'bk-as-save-focal',
                    disabled: busy,
                    onclick: () => void handleAssignSlot(info.assigned.assetId),
                }),
                button(isPersonaSlot(selectedSlot) ? 'Clear custom sprite' : 'Revert to pack default', {
                    iconName: 'fa-rotate-left',
                    className: 'bk-as-revert',
                    disabled: busy,
                    onclick: () => void handleAssignSlot(null),
                }),
            ]));
        }
    }

    function buildPreviewFrames() {
        clear(previewHost);
        const phoneFrame = h('figure', { class: 'bk-as-figure bk-as-figure-phone' }, [
            h('div', { class: 'bk-as-frame bk-as-frame-phone', dataset: { bkKind: category } }, [
                phoneBgImg,
                phoneSpriteImg,
                h('span', { class: 'bk-as-frame-scrim', 'aria-hidden': 'true' }),
            ]),
            h('figcaption', { class: 'bk-quiet', text: 'Phone stage preview (393 x 236)' }),
        ]);
        const desktopFrame = h('figure', { class: 'bk-as-figure bk-as-figure-desktop' }, [
            h('div', { class: 'bk-as-frame bk-as-frame-desktop', dataset: { bkKind: category } }, [
                desktopBgImg,
                desktopSpriteImg,
                h('span', { class: 'bk-as-frame-scrim', 'aria-hidden': 'true' }),
            ]),
            h('figcaption', { class: 'bk-quiet', text: 'Desktop stage preview (916 x 388)' }),
        ]);
        previewHost.append(previewMeta, h('div', { class: 'bk-as-frame-grid' }, [phoneFrame, desktopFrame]));
        syncPreviewImages();
    }

    function focalControls() {
        const xVal = h('span', { class: 'bk-quiet bk-as-val', text: `${focalX}%` });
        const yVal = h('span', { class: 'bk-quiet bk-as-val', text: `${focalY}%` });
        const xInput = h('input', {
            type: 'range',
            min: '0',
            max: '100',
            step: '1',
            value: String(focalX),
            class: 'bk-as-range bk-as-focal-x',
            disabled: !canMutate() || busy,
            'aria-label': 'Horizontal framing percentage',
            oninput: event => {
                focalX = clampPercent(event.target.value, 50);
                xVal.textContent = `${focalX}%`;
                syncPreviewImages();
            },
        });
        const yInput = h('input', {
            type: 'range',
            min: '0',
            max: '100',
            step: '1',
            value: String(focalY),
            class: 'bk-as-range bk-as-focal-y',
            disabled: !canMutate() || busy,
            'aria-label': 'Vertical framing percentage',
            oninput: event => {
                focalY = clampPercent(event.target.value, 50);
                yVal.textContent = `${focalY}%`;
                syncPreviewImages();
            },
        });
        return h('div', { class: 'bk-as-focal-grid' }, [
            h('label', { class: 'bk-as-field' }, [
                h('span', { class: 'bk-as-field-head' }, [h('span', { text: 'Horizontal framing' }), xVal]),
                xInput,
            ]),
            h('label', { class: 'bk-as-field' }, [
                h('span', { class: 'bk-as-field-head' }, [h('span', { text: 'Vertical framing' }), yVal]),
                yInput,
            ]),
        ]);
    }

    async function refreshAssets() {
        if (!campaignId) return;
        data = await api.campaignAssets(campaignId);
        assetVersion += 1;
        ensureSelectedSlot();
        renderAll();
    }

    async function runAction(label, task) {
        if (busy) return;
        busy = true;
        status.textContent = '';
        workingCard.setActive(true);
        workingCard.setLabel(label);
        renderAll();
        try {
            await task();
        } catch (error) {
            status.textContent = error?.message || 'That artwork action did not finish. Try again.';
        } finally {
            busy = false;
            workingCard.setActive(false);
            renderAll();
        }
    }

    async function handleAssignSlot(assetId) {
        if (!canMutate()) return;
        await runAction(assetId ? 'Updating artwork slot...' : 'Reverting to pack default...', async () => {
            await api.assignCampaignAsset(campaignId, {
                slot: selectedSlot,
                assetId: assetId || null,
                focal: { x: focalX, y: focalY },
            });
            pendingDataUrl = '';
            pendingFileName = '';
            await refreshAssets();
            status.textContent = assetId
                ? 'Assigned artwork and framing to this slot.'
                : 'Reverted this slot to the pack default.';
        });
    }

    let jobPollTimer = 0;

    function stopJobPoll() {
        if (jobPollTimer) {
            clearTimeout(jobPollTimer);
            jobPollTimer = 0;
        }
    }

    function activeArtJobs() {
        const list = Array.isArray(data.artJobs?.jobs) ? data.artJobs.jobs : [];
        return list.filter(item => item.status === 'queued' || item.status === 'running');
    }

    function scheduleJobPoll() {
        stopJobPoll();
        if (!campaignId || !activeArtJobs().length) return;
        jobPollTimer = setTimeout(async () => {
            jobPollTimer = 0;
            if (!campaignId) return;
            try {
                const prevPending = activeArtJobs().length;
                const nextJobs = await api.campaignArtJobs(campaignId);
                data = { ...data, artJobs: nextJobs };
                const nowPending = activeArtJobs().length;
                if (nowPending < prevPending) {
                    await refreshAssets();
                    status.textContent = nowPending > 0
                        ? `Finished artwork (${nowPending} remaining in queue).`
                        : 'Artwork generation finished.';
                } else {
                    renderSourceBody();
                }
                if (nowPending > 0) scheduleJobPoll();
            } catch { /* retry next action */ }
        }, 1400);
    }

    function resolvePersonaReference(targetSlot) {
        const qig = activeQig();
        if (!qig.supportsEdit || !isPersonaSlot(targetSlot)) return null;
        if (qigRefSource === 'persona' && data.persona?.hasPortrait) {
            return { useReference: true, referenceSource: 'persona' };
        }
        const neutralAssetId = data.slots?.['pc:neutral']?.assetId || data.slots?.[targetSlot]?.assetId || '';
        if (qigRefSource === 'asset' && neutralAssetId) {
            return { useReference: true, referenceSource: 'asset', referenceAssetId: neutralAssetId };
        }
        return null;
    }

    async function handleGenerateQig({ slotOverride = null, quick = false } = {}) {
        if (!canMutate()) return;
        const targetSlot = slotOverride || selectedSlot;
        const slotInfo = defaultSlotsList(data).find(entry => entry.slot === targetSlot);
        const targetKind = slotInfo?.kind || category;
        const qig = activeQig();
        const assigned = data.slots?.[targetSlot] || null;
        const personaTarget = isPersonaSlot(targetSlot);
        const useEdit = Boolean(!quick && !personaTarget && qigUseEdit && qig.supportsEdit && assigned?.assetId);
        await runAction('Queueing artwork with Quick Image Gen...', async () => {
            const payload = {
                kind: targetKind,
                slot: targetSlot,
                focal: { x: focalX, y: focalY },
                backgroundJob: true,
            };
            const subject = quick ? '' : qigDetails.trim();
            if (subject) payload.subject = subject;
            if (targetKind === 'sprite') {
                payload.cutout = qigCutout;
                payload.chromaKey = qigKeyColour;
                if (personaTarget) {
                    const ref = quick ? null : resolvePersonaReference(targetSlot);
                    if (ref) {
                        Object.assign(payload, ref);
                    } else {
                        payload.useReference = false;
                    }
                } else if (useEdit && assigned?.assetId) {
                    payload.useReference = true;
                    payload.referenceSource = 'asset';
                    payload.referenceAssetId = assigned.assetId;
                }
            }
            const res = await api.generateCampaignAsset(campaignId, payload);
            await refreshAssets();
            if (res?.jobId) {
                scheduleJobPoll();
                status.textContent = targetKind === 'background'
                    ? 'Queued scene background in the background. You can keep playing while it draws.'
                    : (personaTarget
                        ? 'Queued Persona sprite in the background. You can keep playing while it draws.'
                        : 'Queued character sprite in the background. You can keep playing while it draws.');
            } else {
                status.textContent = targetKind === 'background'
                    ? 'Generated a new scene background and assigned it to this slot.'
                    : 'Generated a new sprite and assigned it to this slot.';
            }
        });
    }

    async function handleGeneratePersonaPack() {
        if (!canMutate()) return;
        const chosen = packExpressions.filter(expr => PERSONA_EXPRESSIONS.includes(expr)).slice(0, 4);
        if (!chosen.length) {
            status.textContent = 'Select 1 to 4 Persona expressions first.';
            return;
        }
        await runAction(`Queueing ${chosen.length} Persona expression${chosen.length === 1 ? '' : 's'}...`, async () => {
            const payload = {
                kind: 'sprite',
                slot: 'pc:neutral',
                expressions: chosen,
                cutout: qigCutout,
                chromaKey: qigKeyColour,
                focal: { x: focalX, y: focalY },
                backgroundJob: true,
            };
            const subject = qigDetails.trim();
            if (subject) payload.subject = subject;
            const ref = resolvePersonaReference('pc:neutral');
            if (ref) {
                Object.assign(payload, ref);
            } else {
                payload.useReference = false;
            }
            await api.generateCampaignAsset(campaignId, payload);
            await refreshAssets();
            scheduleJobPoll();
            status.textContent = `Queued ${chosen.length} Persona expression ${chosen.length === 1 ? 'request' : 'requests'} in the background. Completed faces stay saved if you cancel the rest.`;
        });
    }

    async function handleCancelArtJob(jobId) {
        if (!canMutate() || !jobId) return;
        try {
            await api.cancelCampaignArtJob(campaignId, jobId);
            await refreshAssets();
            status.textContent = 'Cancelled artwork job.';
        } catch (error) {
            status.textContent = error?.message || 'Could not cancel that artwork job.';
        }
    }

    async function putTablePatch(patch, okText, errText) {
        if (!canMutate() || typeof api.putTable !== 'function') return false;
        const save = seq => api.putTable(campaignId, { seq, ...patch });
        const readSeq = async () => { const v = await api.campaign?.(campaignId); return v?.state?.seq ?? v?.seq; };
        try {
            let res;
            try {
                res = await save(Number.isInteger(data.seq) ? data.seq : await readSeq());
            } catch (err) {
                if ((err?.status !== 409 && err?.code !== 'stale_seq') || !api.campaign) throw err;
                res = await save(await readSeq());
            }
            const nextSeq = res?.state?.seq ?? res?.seq;
            data = { ...data, ...(patch.autoArt ? { autoArt: patch.autoArt } : {}), seq: Number.isInteger(nextSeq) ? nextSeq : data.seq };
            await refreshAssets();
            status.textContent = okText;
            return true;
        } catch (error) {
            status.textContent = error?.message || errText;
            return false;
        }
    }

    async function handleAutoArtToggle(patch) {
        const next = { ...(data.autoArt || { backgrounds: false, sprites: false }), ...patch, limit: 4 };
        const ok = (next.backgrounds || next.sprites)
            ? 'Automatic Quick Image Gen updated (fills missing art only, capped at 4 per campaign).'
            : 'Automatic Quick Image Gen turned off for this campaign.';
        if (await putTablePatch({ autoArt: next }, ok, 'Could not update automatic art settings.')) scheduleJobPoll();
    }

    async function handleGenerateGmOutfit() {
        const qig = activeQig();
        if (!canMutate() || !qig.available) return;
        const pd = data.packDefaults || {};
        await runAction('Generating genre outfit with Quick Image Gen...', async () => {
            const res = await api.generateCampaignAsset(campaignId, {
                purpose: 'gm-outfit',
                slot: 'gm:neutral',
                expression: 'neutral',
                genre: pd.wardrobeGenre || undefined,
                referenceSource: qig.supportsEdit ? 'gm' : null,
                details: qigDetails.trim() || undefined,
                cutout: qigCutout,
                autoAssign: false,
                applyOutfit: true,
                focalX,
                focalY,
                provider: qig.provider || undefined,
                model: qig.model || undefined,
                endpoint: qig.endpoint || undefined,
            });
            await refreshAssets();
            if (res?.job) scheduleJobPoll();
            status.textContent = res?.job
                ? 'Queued genre outfit generation in the background.'
                : 'Generated and applied the genre outfit.';
        });
    }

    function renderGmOutfitPanel() {
        const pd = data.packDefaults || {};
        const app = isGmSlot(selectedSlot) ? pd.gmAppearance : null;
        if (!app) return null;
        const qig = activeQig();
        const saved = Array.isArray(pd.savedGmOutfits) ? pd.savedGmOutfits : [];
        const matchOn = pd.matchGmOutfitToGenre !== false;
        const expr = selectedSlot.slice(3);
        const sub = app.substitutions?.[expr];
        const labels = { 'pack-genre': 'Downloaded genre outfit', saved: 'Saved genre outfit', manual: 'Manual GM art' };
        const noteText = app.needsChapterDownload
            ? 'Classic outfit shown until this genre art pack is downloaded.'
            : (sub ? `Using ${expressionTitle(sub).toLowerCase()} from this outfit for ${expressionTitle(expr).toLowerCase()}.` : '');
        const canPack = app.source === 'pack-genre' || (!app.needsChapterDownload && app.gmIdentity !== 'custom');
        const setChoice = (patch, msg) => void putTablePatch(patch, msg, 'Could not update GM outfit setting.');
        return h('div', { class: 'bk-as-gm-outfit', dataset: { bkOutfitSource: app.source } }, [
            h('div', { class: 'bk-as-status-head' }, [
                h('strong', { text: 'GM genre outfit' }),
                h('span', { class: 'bk-badge', text: labels[app.source] || 'Classic outfit' }),
            ]),
            canMutate() ? h('label', { class: 'bk-as-check' }, [
                h('input', {
                    id: 'bk-as-match-gm-outfit',
                    type: 'checkbox',
                    checked: matchOn,
                    disabled: busy,
                    onchange: e => setChoice({ matchGmOutfitToGenre: Boolean(e.target.checked) }, e.target.checked ? 'GM outfit matching turned on.' : 'GM outfit matching turned off.'),
                }),
                h('span', { text: 'Match GM outfit to genre' }),
            ]) : null,
            noteText ? h('p', { class: 'bk-quiet', text: noteText }) : null,
            h('div', { class: 'bk-as-actions' }, [
                canMutate() ? button('Generate genre outfit', {
                    variant: 'primary',
                    iconName: 'fa-wand-magic-sparkles',
                    className: 'bk-as-gm-outfit-gen',
                    disabled: !qig.available || busy,
                    onclick: () => void handleGenerateGmOutfit(),
                }) : null,
                app.needsChapterDownload && actions.artPacks ? button('Download genre pack', {
                    iconName: 'fa-images',
                    onclick: () => actions.artPacks(app.chapter || pd.sceneBgChapter || ''),
                }) : null,
                canMutate() && canPack && app.source !== 'pack-genre' && matchOn ? button('Use downloaded outfit', {
                    disabled: busy,
                    onclick: () => setChoice({ gmOutfitChoice: { source: 'pack' }, matchGmOutfitToGenre: true }, 'Switched to the downloaded genre outfit.'),
                }) : null,
                canMutate() && saved.length > 0 && app.source !== 'saved' ? button('Use saved outfit', {
                    disabled: busy,
                    onclick: () => setChoice({ gmOutfitChoice: { source: 'saved', groupId: saved[0].groupId }, matchGmOutfitToGenre: true }, 'Switched to the saved genre outfit.'),
                }) : null,
                canMutate() && app.hasManualGm && app.overrideManualGm ? button('Restore my GM art', {
                    disabled: busy,
                    onclick: () => setChoice({ gmOutfitChoice: { source: 'manual' } }, 'Restored your manual GM artwork.'),
                }) : null,
            ]),
        ]);
    }

    async function handleUploadFile() {
        if (!canMutate()) return;
        if (!pendingDataUrl) {
            status.textContent = 'Choose a PNG, JPEG or WebP picture first.';
            return;
        }
        await runAction('Uploading and preparing picture...', async () => {
            await api.uploadCampaignAsset(campaignId, {
                data: pendingDataUrl,
                kind: category,
                slot: selectedSlot,
                cutout: category === 'sprite' ? uploadCutout : false,
                focal: { x: focalX, y: focalY },
                label: pendingFileName || (category === 'background' ? 'Custom background' : 'Custom sprite'),
            });
            pendingDataUrl = '';
            pendingFileName = '';
            await refreshAssets();
            status.textContent = 'Uploaded your picture and assigned it to this slot.';
        });
    }

    async function handleCutoutAsset(assetId) {
        if (!canMutate()) return;
        await runAction('Cleaning sprite background...', async () => {
            await api.cutoutCampaignAsset(campaignId, assetId);
            await refreshAssets();
            status.textContent = 'Cut out the flat background on that sprite.';
        });
    }

    async function handleDeleteAsset(assetId) {
        if (!canMutate()) return;
        await runAction('Removing custom artwork...', async () => {
            await api.deleteCampaignAsset(campaignId, assetId);
            await refreshAssets();
            status.textContent = 'Removed that picture from this campaign.';
        });
    }

    function renderCategoryTabs() {
        const keepFocus = document.activeElement instanceof Node && catTabs.contains(document.activeElement);
        clear(catTabs);
        const tabs = [
            { id: 'background', label: 'Backgrounds', iconName: 'fa-panorama' },
            { id: 'sprite', label: 'Sprites', iconName: 'fa-user-astronaut' },
        ];
        catTabs.append(...tabs.map(tab => h('button', {
            type: 'button',
            role: 'tab',
            class: 'bk-as-tab',
            'aria-selected': String(category === tab.id),
            dataset: { bkActive: String(category === tab.id), bkTab: tab.id },
            onclick: () => {
                if (category === tab.id) return;
                category = tab.id;
                pendingDataUrl = '';
                pendingFileName = '';
                ensureSelectedSlot();
                renderAll();
            },
        }, [icon(tab.iconName), h('span', { text: tab.label })])));
        if (keepFocus) catTabs.querySelector(`[data-bk-tab="${category}"]`)?.focus({ preventScroll: true });
    }

    function renderSlotButtons() {
        clear(slotList);
        clear(personaExprBar);
        const slots = slotsForCategory(category);
        const personaSlots = slots.filter(entry => isPersonaSlot(entry.slot));
        const otherSlots = slots.filter(entry => !isPersonaSlot(entry.slot));
        const personaSelected = category === 'sprite' && isPersonaSlot(selectedSlot);

        if (category === 'sprite' && personaSlots.length) {
            const savedFaces = personaSlots.filter(entry => Boolean(data.slots?.[entry.slot]?.url)).length;
            const personaBtn = h('button', {
                type: 'button',
                class: 'bk-chip bk-as-slot bk-as-persona-entry',
                'aria-pressed': String(personaSelected),
                dataset: { bkActive: String(personaSelected), bkSlot: 'pc:neutral', bkGroup: 'pc' },
                onclick: () => {
                    if (!isPersonaSlot(selectedSlot)) selectedSlot = 'pc:neutral';
                    pendingDataUrl = '';
                    pendingFileName = '';
                    ensureSelectedSlot();
                    renderAll();
                },
            }, [
                icon('fa-user'),
                h('span', { text: 'My Persona' }),
                savedFaces ? h('span', { class: 'bk-badge', text: savedFaces === 1 ? '1 face' : `${savedFaces} faces` }) : null,
            ]);
            slotList.append(personaBtn);
        }

        slotList.append(...otherSlots.map(entry => {
            const assigned = data.slots?.[entry.slot] || null;
            const active = entry.slot === selectedSlot;
            return h('button', {
                type: 'button',
                class: 'bk-chip bk-as-slot',
                'aria-pressed': String(active),
                dataset: { bkActive: String(active), bkSlot: entry.slot },
                onclick: () => {
                    selectedSlot = entry.slot;
                    pendingDataUrl = '';
                    pendingFileName = '';
                    ensureSelectedSlot();
                    renderAll();
                },
            }, [
                h('span', { text: entry.label }),
                assigned?.url ? h('span', { class: 'bk-badge', text: assigned.source === 'qig' ? 'QIG' : 'Custom' }) : null,
            ]);
        }));

        personaExprBar.hidden = !personaSelected;
        if (personaSelected) {
            personaExprBar.append(
                h('span', { class: 'bk-quiet bk-as-persona-expr-label', text: 'Persona expression:' }),
                ...personaSlots.map(entry => {
                    const expr = entry.slot.slice(3);
                    const assigned = data.slots?.[entry.slot] || null;
                    const active = entry.slot === selectedSlot;
                    return h('button', {
                        type: 'button',
                        class: 'bk-chip bk-as-slot bk-as-expr-chip',
                        'aria-pressed': String(active),
                        dataset: { bkActive: String(active), bkSlot: entry.slot },
                        onclick: () => {
                            selectedSlot = entry.slot;
                            pendingDataUrl = '';
                            pendingFileName = '';
                            ensureSelectedSlot();
                            renderAll();
                        },
                    }, [
                        h('span', { text: expressionTitle(expr) }),
                        assigned?.url ? h('span', { class: 'bk-badge', text: assigned.source === 'qig' ? 'QIG' : 'Custom' }) : null,
                    ]);
                }),
            );
        }
    }

    function renderSourceTabs() {
        const keepFocus = document.activeElement instanceof Node && sourceTabs.contains(document.activeElement);
        clear(sourceTabs);
        const items = [
            { id: 'pack', label: SOURCE_LABELS.pack, iconName: 'fa-images' },
            { id: 'qig', label: SOURCE_LABELS.qig, iconName: 'fa-wand-magic-sparkles' },
            { id: 'upload', label: SOURCE_LABELS.upload, iconName: 'fa-upload' },
        ];
        sourceTabs.append(...items.map(tab => h('button', {
            type: 'button',
            role: 'tab',
            class: 'bk-as-tab',
            'aria-selected': String(sourceTab === tab.id),
            dataset: { bkActive: String(sourceTab === tab.id), bkSource: tab.id },
            onclick: () => {
                sourceTab = tab.id;
                renderSourceTabs();
                renderSourceBody();
                syncPreviewImages();
            },
        }, [icon(tab.iconName), h('span', { text: tab.label })])));
        if (keepFocus) sourceTabs.querySelector(`[data-bk-source="${sourceTab}"]`)?.focus({ preventScroll: true });
    }

    function renderPackTab() {
        const packUrl = packUrlForSlot(data.packDefaults, selectedSlot);
        const assigned = data.slots?.[selectedSlot] || null;
        const personaTarget = isPersonaSlot(selectedSlot);
        return h('div', { class: 'bk-as-source-body', dataset: { bkSourcePanel: 'pack' } }, [
            renderGmOutfitPanel(),
            h('p', {
                class: 'bk-quiet',
                text: personaTarget
                    ? 'Persona sprites are created with Quick Image Gen or Custom Upload. Without a custom sprite, your campaign Persona portrait stays visible untouched.'
                    : (packUrl
                        ? 'Installed Art Packs supply matching backgrounds and portraits for this genre.'
                        : 'No Art Pack picture is installed for this slot yet. You can download a pack or use Quick Image Gen or Custom Upload.'),
            }),
            h('div', { class: 'bk-as-actions', dataset: canMutate() && assigned?.url && actions.artPacks ? { bkPair: 'true' } : undefined }, [
                canMutate() && assigned?.url ? button(personaTarget ? 'Clear custom sprite' : 'Use pack default', {
                    variant: 'primary',
                    iconName: 'fa-rotate-left',
                    className: 'bk-as-primary',
                    disabled: busy,
                    onclick: () => void handleAssignSlot(null),
                }) : null,
                !personaTarget && actions.artPacks ? button('Manage Art Packs', {
                    iconName: 'fa-images',
                    dataset: { bkPeer: 'true' },
                    onclick: () => actions.artPacks(data.packDefaults?.sceneBgChapter || ''),
                }) : null,
            ]),
        ]);
    }

    function renderQigTab() {
        const qig = activeQig();
        const ready = Boolean(qig.available);
        const assigned = data.slots?.[selectedSlot] || null;
        const personaTarget = isPersonaSlot(selectedSlot);
        const pcNeutralAssigned = data.slots?.['pc:neutral'] || null;
        const canEditRef = Boolean(ready && qig.supportsEdit && !personaTarget && assigned?.assetId);
        const canUsePersonaRef = Boolean(ready && qig.supportsEdit && personaTarget && data.persona?.hasPortrait);
        const canUseNeutralRef = Boolean(ready && qig.supportsEdit && personaTarget && (pcNeutralAssigned?.assetId || assigned?.assetId));
        if (qigRefSource === 'persona' && !canUsePersonaRef) qigRefSource = 'none';
        if (qigRefSource === 'asset' && !canUseNeutralRef) qigRefSource = 'none';

        const target = [qig.provider || 'configured provider', qig.model ? `(${qig.model})` : ''].filter(Boolean).join(' ');
        const summary = ready
            ? `Ready with ${target}.`
            : (qig.reason || 'Quick Image Gen is not configured yet. Configure an image provider in Extensions -> Quick Image Gen to generate artwork here.');

        const capabilityHint = !browserQig.available && !ready
            ? 'Quick Image Gen is currently unavailable in this browser session.'
            : '';

        const personaRefCard = personaTarget ? h('div', { class: 'bk-as-persona-ref' }, [
            data.persona?.hasPortrait && data.persona?.portraitUrl ? (() => {
                const refImg = h('img', {
                    class: 'bk-as-persona-ref-img',
                    alt: `${data.persona.name || 'My Persona'} reference portrait`,
                    decoding: 'async',
                    draggable: 'false',
                });
                setImageSource(refImg, data.persona.portraitUrl);
                return refImg;
            })() : null,
            h('div', { class: 'bk-as-persona-ref-copy' }, [
                h('strong', { text: data.persona?.name ? `My Persona: ${data.persona.name}` : 'My Persona' }),
                h('p', {
                    class: 'bk-quiet',
                    text: data.persona?.hasPortrait
                        ? 'Your original Persona portrait stays untouched. Portraits are only sent to your image provider when you opt in below.'
                        : 'Sprites are generated from your Persona sheet and optional visual details below.',
                }),
            ]),
        ]) : null;

        const detailsInput = h('textarea', {
            class: 'bk-as-textarea',
            rows: '2',
            maxlength: '400',
            placeholder: category === 'background'
                ? 'Optional scene cues, such as rain-slick cobblestones under lantern light...'
                : (personaTarget
                    ? 'Optional visual details for your Persona, such as coat colour or hairstyle...'
                    : 'Optional appearance cues, such as a weathered cloak or brass goggles...'),
            disabled: !canMutate() || !ready || busy,
            oninput: event => {
                qigDetails = event.target.value;
            },
        });
        detailsInput.value = qigDetails;

        const personaRefSelect = personaTarget && ready && qig.supportsEdit && (canUsePersonaRef || canUseNeutralRef)
            ? h('label', { class: 'bk-as-select-row' }, [
                h('span', { text: 'Image reference (opt-in)' }),
                h('select', {
                    class: 'bk-as-select bk-as-persona-ref-select',
                    disabled: !canMutate() || !ready || busy,
                    onchange: event => {
                        const val = event.target.value;
                        qigRefSource = (val === 'persona' || val === 'asset') ? val : 'none';
                        renderSourceBody();
                    },
                }, [
                    h('option', { value: 'none', selected: qigRefSource === 'none', text: 'Text cues only (do not send portrait)' }),
                    canUsePersonaRef ? h('option', { value: 'persona', selected: qigRefSource === 'persona', text: 'Use my Persona portrait as reference' }) : null,
                    canUseNeutralRef ? h('option', { value: 'asset', selected: qigRefSource === 'asset', text: 'Use assigned neutral sprite as reference' }) : null,
                ]),
            ])
            : null;

        const spriteOptions = category === 'sprite' ? h('div', { class: 'bk-as-checks' }, [
            h('label', { class: 'bk-as-check' }, [
                h('input', {
                    type: 'checkbox',
                    checked: qigCutout,
                    disabled: !canMutate() || !ready || busy,
                    onchange: event => { qigCutout = Boolean(event.target.checked); },
                }),
                h('span', { text: 'Cut out flat backdrop automatically' }),
            ]),
            h('label', { class: 'bk-as-select-row' }, [
                h('span', { text: 'Backdrop key colour' }),
                h('select', {
                    class: 'bk-as-select',
                    disabled: !canMutate() || !ready || busy,
                    onchange: event => { qigKeyColour = event.target.value === 'green' ? 'green' : 'magenta'; },
                }, [
                    h('option', { value: 'magenta', selected: qigKeyColour === 'magenta', text: 'Flat magenta backdrop' }),
                    h('option', { value: 'green', selected: qigKeyColour === 'green', text: 'Flat green backdrop' }),
                ]),
            ]),
            personaRefSelect,
            canEditRef ? h('label', { class: 'bk-as-check' }, [
                h('input', {
                    type: 'checkbox',
                    checked: qigUseEdit,
                    disabled: !canMutate() || !ready || busy,
                    onchange: event => { qigUseEdit = Boolean(event.target.checked); },
                }),
                h('span', { text: 'Refine from the current assigned sprite (image editing)' }),
            ]) : null,
        ]) : null;

        const allJobs = Array.isArray(data.artJobs?.jobs) ? data.artJobs.jobs : [];
        const activeJobs = activeArtJobs();
        const activeGroupIds = [...new Set(activeJobs.map(item => item.groupId).filter(Boolean))];
        const ungroupedActive = activeJobs.filter(item => !item.groupId);
        const autoArt = data.autoArt || { backgrounds: false, sprites: false, limit: 4 };
        const autoUsed = Number(data.artJobs?.autoUsed) || 0;
        const autoLimit = Number(data.artJobs?.autoLimit) || 4;
        const queueCard = activeJobs.length ? h('div', { class: 'bk-as-status-card', dataset: { bkReady: 'true' } }, [
            h('div', { class: 'bk-as-status-head' }, [
                h('strong', { text: activeJobs.length === 1 ? 'Drawing 1 image in background' : `Drawing ${activeJobs.length} images in background` }),
                h('span', { class: 'bk-badge', text: 'Non-blocking' }),
            ]),
            ...activeGroupIds.map(groupId => {
                const groupJobs = allJobs.filter(item => item.groupId === groupId);
                const doneCount = groupJobs.filter(item => item.status === 'done').length;
                return h('div', { class: 'bk-as-group-progress', dataset: { bkGroupId: groupId } }, [
                    h('div', { class: 'bk-as-actions' }, [
                        h('span', { class: 'bk-quiet', text: `Expression pack: ${doneCount}/${groupJobs.length} ready (${groupJobs.map(item => `${item.expression || item.slot}: ${item.status}`).join(', ')})` }),
                        button('Cancel remaining', {
                            iconName: 'fa-xmark',
                            className: 'bk-as-cancel-group',
                            onclick: () => void handleCancelArtJob(groupId),
                        }),
                    ]),
                ]);
            }),
            ...ungroupedActive.map(job => h('div', { class: 'bk-as-actions' }, [
                h('span', { class: 'bk-quiet', text: `${job.slot || job.kind} (${job.status})` }),
                button('Cancel', {
                    iconName: 'fa-xmark',
                    onclick: () => void handleCancelArtJob(job.jobId),
                }),
            ])),
        ]) : null;

        const packPicker = personaTarget ? h('div', { class: 'bk-as-pack-box' }, [
            h('div', { class: 'bk-as-status-head' }, [
                h('strong', { text: 'Expression pack (up to 4 faces)' }),
                h('span', {
                    class: 'bk-badge bk-as-pack-count',
                    text: packExpressions.length === 1 ? '1 image request' : `${packExpressions.length} image requests`,
                }),
            ]),
            h('p', {
                class: 'bk-quiet',
                text: 'Pick up to 4 faces to queue one after another. Each face uses 1 image request; finished faces stay saved if you cancel the rest.',
            }),
            h('div', { class: 'bk-as-pack-grid', role: 'group', 'aria-label': 'Expression pack faces' }, PERSONA_EXPRESSIONS.map(expr => {
                const checked = packExpressions.includes(expr);
                const maxed = !checked && packExpressions.length >= 4;
                return h('label', { class: 'bk-as-pack-opt', dataset: { bkSelected: String(checked) } }, [
                    h('input', {
                        type: 'checkbox',
                        checked,
                        disabled: !canMutate() || !ready || busy || maxed,
                        onchange: event => {
                            if (event.target.checked) {
                                if (!packExpressions.includes(expr) && packExpressions.length < 4) {
                                    packExpressions = [...packExpressions, expr];
                                }
                            } else {
                                packExpressions = packExpressions.filter(item => item !== expr);
                            }
                            renderSourceBody();
                        },
                    }),
                    h('span', { text: expressionTitle(expr) }),
                ]);
            })),
            h('div', { class: 'bk-as-actions' }, [
                button(packExpressions.length === 1 ? 'Create expression pack (1 request)' : `Create expression pack (${packExpressions.length} requests)`, {
                    iconName: 'fa-layer-group',
                    className: 'bk-as-persona-pack-btn',
                    disabled: !canMutate() || !ready || busy || !packExpressions.length,
                    onclick: () => void handleGeneratePersonaPack(),
                }),
            ]),
        ]) : null;

        const autoArtControls = canMutate() && ready ? h('div', { class: 'bk-as-checks' }, [
            h('div', { class: 'bk-as-status-head' }, [
                h('strong', { text: 'Auto-generate missing art as you play' }),
                h('span', { class: 'bk-badge', text: `${autoUsed} / ${autoLimit} used` }),
            ]),
            h('label', { class: 'bk-as-check' }, [
                h('input', {
                    type: 'checkbox',
                    checked: Boolean(autoArt.backgrounds),
                    disabled: busy,
                    onchange: event => void handleAutoArtToggle({ backgrounds: Boolean(event.target.checked) }),
                }),
                h('span', { text: 'Fill missing scene backgrounds automatically' }),
            ]),
            h('label', { class: 'bk-as-check' }, [
                h('input', {
                    type: 'checkbox',
                    checked: Boolean(autoArt.sprites),
                    disabled: busy,
                    onchange: event => void handleAutoArtToggle({ sprites: Boolean(event.target.checked) }),
                }),
                h('span', { text: 'Fill missing character sprites automatically' }),
            ]),
        ]) : null;

        const globalArtInput = h('textarea', {
            id: 'bk-as-art-instructions',
            class: 'bk-as-textarea',
            rows: '2',
            maxlength: '240',
            placeholder: 'Optional global Quick Image Gen instructions shared across active campaigns...',
            disabled: busy,
            oninput: event => {
                globalArtInstructions = event.target.value;
            },
        });
        globalArtInput.value = globalArtInstructions;
        const saveGlobalArtBtn = button('Save global image instructions', {
            iconName: 'fa-check',
            className: 'bk-as-save-global-art',
            disabled: busy,
            onclick: async () => {
                if (!api?.putSettings) return;
                saveGlobalArtBtn.disabled = true;
                try {
                    const saved = await api.putSettings(settingsRev, { artInstructions: globalArtInstructions });
                    settingsRev = Number(saved?.revision) || settingsRev;
                    globalArtInstructions = String(saved?.values?.artInstructions ?? globalArtInstructions);
                    status.textContent = 'Saved global image generation instructions.';
                } catch (err) {
                    if (err?.code === 'settings_conflict' && err.data?.settings) {
                        settingsRev = Number(err.data.settings.revision) || settingsRev;
                        const retry = await api.putSettings(settingsRev, { artInstructions: globalArtInstructions });
                        settingsRev = Number(retry?.revision) || settingsRev;
                        globalArtInstructions = String(retry?.values?.artInstructions ?? globalArtInstructions);
                        status.textContent = 'Saved global image generation instructions.';
                    } else {
                        status.textContent = err?.message || 'Image generation instructions could not be saved.';
                    }
                } finally {
                    saveGlobalArtBtn.disabled = busy;
                }
            },
        });

        const primaryGenerateLabel = category === 'background'
            ? 'Generate scene background'
            : (personaTarget
                ? (selectedSlot === 'pc:neutral' ? 'Create neutral (1 request)' : `Create ${expressionTitle(selectedSlot.slice(3)).toLowerCase()} (1 request)`)
                : (qigUseEdit && canEditRef ? 'Refine sprite with Quick Image Gen' : 'Generate sprite'));

        return h('div', { class: 'bk-as-source-body', dataset: { bkSourcePanel: 'qig' } }, [
            renderGmOutfitPanel(),
            h('div', { class: 'bk-as-status-card', dataset: { bkReady: String(ready) } }, [
                h('div', { class: 'bk-as-status-head' }, [
                    h('strong', { text: ready ? 'Quick Image Gen ready' : 'Quick Image Gen unavailable' }),
                    h('span', { class: 'bk-badge', text: ready ? (qig.supportsEdit ? 'Generate + Edit' : 'Generate') : 'Not configured' }),
                ]),
                h('p', { class: 'bk-quiet', text: summary }),
                capabilityHint ? h('p', { class: 'bk-quiet', text: capabilityHint }) : null,
            ]),
            personaRefCard,
            queueCard,
            autoArtControls,
            !campaignId ? h('p', { class: 'bk-quiet', text: 'Start or open a campaign to generate and save artwork for its scenes and characters.' }) : null,
            h('label', { class: 'bk-as-field' }, [
                h('span', { text: personaTarget ? 'Optional visual details' : 'Extra art cues (optional)' }),
                detailsInput,
            ]),
            api?.putSettings ? h('div', { class: 'bk-as-field' }, [
                h('label', { for: 'bk-as-art-instructions', text: 'Image generation instructions (global)' }),
                globalArtInput,
                h('div', { class: 'bk-as-actions' }, [saveGlobalArtBtn]),
            ]) : null,
            spriteOptions,
            focalControls(),
            h('div', { class: 'bk-as-actions', dataset: { bkPair: 'true' } }, [
                button(primaryGenerateLabel, {
                    variant: 'primary',
                    iconName: 'fa-wand-magic-sparkles',
                    className: 'bk-as-primary bk-as-qig-generate',
                    disabled: !canMutate() || !ready || busy,
                    onclick: () => void handleGenerateQig(),
                }),
                button('Quick generate (one tap)', {
                    iconName: 'fa-bolt',
                    dataset: { bkPeer: 'true' },
                    disabled: !canMutate() || !ready || busy,
                    onclick: () => void handleGenerateQig({ quick: true }),
                }),
            ]),
            packPicker,
        ]);
    }

    function renderUploadTab() {
        const fileInput = h('input', {
            type: 'file',
            accept: 'image/png,image/jpeg,image/webp',
            class: 'bk-as-file-input',
            tabindex: '-1',
            'aria-hidden': 'true',
            disabled: !canMutate() || busy,
            'aria-label': 'Choose a custom picture file',
            onchange: async event => {
                const file = event.target.files?.[0];
                if (!file) return;
                if (!ALLOWED_UPLOAD_TYPES.has(file.type)) {
                    status.textContent = 'Use a PNG, JPEG or WebP picture.';
                    return;
                }
                if (file.size > MAX_UPLOAD_BYTES) {
                    status.textContent = 'That picture is larger than the 6 MiB limit.';
                    return;
                }
                try {
                    pendingDataUrl = await readFileAsDataUrl(file);
                    pendingFileName = file.name.replace(/\.[^.]+$/, '').slice(0, 80);
                    status.textContent = `Loaded ${file.name} into the live framing preview.`;
                    renderSourceBody();
                    syncPreviewImages();
                } catch (error) {
                    status.textContent = error?.message || 'Could not read that picture.';
                }
            },
        });

        const pickerTrigger = button(pendingFileName ? `Selected: ${pendingFileName}` : 'Choose image file', {
            iconName: 'fa-folder-open',
            className: 'bk-as-pick-file',
            disabled: !canMutate() || busy,
            onclick: () => fileInput.click(),
        });

        return h('div', { class: 'bk-as-source-body', dataset: { bkSourcePanel: 'upload' } }, [
            h('p', {
                class: 'bk-quiet',
                text: 'Upload a PNG, JPEG or WebP picture up to 6 MiB. It is converted to crisp WebP and saved inside this campaign so backups keep it safe.',
            }),
            !campaignId ? h('p', { class: 'bk-quiet', text: 'Start or open a campaign to upload custom backgrounds and sprites.' }) : null,
            h('div', { class: 'bk-as-upload-row' }, [fileInput, pickerTrigger]),
            category === 'sprite' ? h('label', { class: 'bk-as-check' }, [
                h('input', {
                    type: 'checkbox',
                    checked: uploadCutout,
                    class: 'bk-as-upload-cutout',
                    disabled: !canMutate() || busy,
                    onchange: event => { uploadCutout = Boolean(event.target.checked); },
                }),
                h('span', { text: 'Cut out flat background automatically' }),
            ]) : null,
            focalControls(),
            h('div', { class: 'bk-as-actions' }, [
                button('Upload and assign', {
                    variant: 'primary',
                    iconName: 'fa-upload',
                    className: 'bk-as-primary bk-as-upload-submit',
                    disabled: !canMutate() || !pendingDataUrl || busy,
                    onclick: () => void handleUploadFile(),
                }),
            ]),
        ]);
    }

    function renderSourceBody() {
        clear(sourceBody);
        if (sourceTab === 'qig') sourceBody.append(renderQigTab());
        else if (sourceTab === 'upload') sourceBody.append(renderUploadTab());
        else sourceBody.append(renderPackTab());
    }

    function renderLibrary() {
        clear(libraryHost);
        const items = (Array.isArray(data.assets) ? data.assets : []).filter(item => item.kind === category);
        libraryHost.append(sectionTitle(category === 'background' ? 'Saved campaign backgrounds' : 'Saved campaign sprites'));
        if (!items.length) {
            libraryHost.append(h('p', {
                class: 'bk-quiet',
                text: campaignId
                    ? 'No custom or generated artwork saved in this category yet.'
                    : 'Artwork you upload or generate during a campaign appears here.',
            }));
            return;
        }
        const assignedId = data.slots?.[selectedSlot]?.assetId || '';
        const grid = h('div', { class: 'bk-as-lib-grid' }, items.map(item => {
            const thumb = h('img', { class: 'bk-as-thumb', alt: item.label || item.kind, decoding: 'async', draggable: 'false' });
            setImageSource(thumb, withVersion(item.url));
            const isAssigned = assignedId === item.id;
            return h('article', { class: 'bk-as-card', dataset: { bkAssetId: item.id, bkAssigned: String(isAssigned) } }, [
                h('div', { class: 'bk-as-thumb-wrap', dataset: { bkKind: item.kind } }, [thumb]),
                h('div', { class: 'bk-as-card-meta' }, [
                    h('strong', { text: item.label || item.id }),
                    h('span', { class: 'bk-quiet', text: `${sourceBadgeLabel(item.source)} · ${item.width} x ${item.height}` }),
                ]),
                canMutate() ? h('div', { class: 'bk-as-card-actions', dataset: item.kind !== 'sprite' ? { bkPair: 'true' } : undefined }, [
                    button(isAssigned ? 'Assigned' : 'Assign to slot', {
                        variant: isAssigned ? 'quiet' : 'primary',
                        iconName: isAssigned ? 'fa-check' : 'fa-thumbtack',
                        className: isAssigned ? 'bk-as-assign-btn' : 'bk-as-primary bk-as-assign-btn',
                        disabled: busy || isAssigned,
                        onclick: () => void handleAssignSlot(item.id),
                    }),
                    item.kind === 'sprite' ? button('Cut out background', {
                        iconName: 'fa-scissors',
                        className: 'bk-as-cutout-btn',
                        disabled: busy,
                        onclick: () => void handleCutoutAsset(item.id),
                    }) : null,
                    button('Remove picture', {
                        iconName: 'fa-trash',
                        className: 'bk-as-remove-btn',
                        dataset: { bkPeer: 'true' },
                        disabled: busy,
                        onclick: () => void handleDeleteAsset(item.id),
                    }),
                ]) : null,
            ]);
        }));
        libraryHost.append(grid);
    }

    function renderViewTabs() {
        clear(viewTabs);
        const savedCount = (Array.isArray(data.assets) ? data.assets : []).filter(item => item.kind === category).length;
        const defs = [
            { id: 'make', label: 'Make' },
            { id: 'saved', label: savedCount ? `Saved (${savedCount})` : 'Saved' },
        ];
        const selectView = (id, moveFocus = false) => {
            viewTab = id;
            renderViewTabs();
            if (moveFocus) {
                viewTabs.querySelector(`[data-bk-view="${id}"]`)?.focus();
            }
        };
        for (const def of defs) {
            const active = viewTab === def.id;
            const tabBtn = h('button', {
                type: 'button',
                class: 'bk-btn bk-as-tab',
                role: 'tab',
                'aria-selected': String(active),
                tabindex: active ? '0' : '-1',
                dataset: { bkView: def.id, bkActive: String(active) },
                onclick: () => selectView(def.id, false),
                onkeydown: event => {
                    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
                    event.preventDefault();
                    const nextId = def.id === 'make' ? 'saved' : 'make';
                    selectView(nextId, true);
                },
            }, [def.label]);
            viewTabs.append(tabBtn);
        }
        makePanel.hidden = viewTab !== 'make';
        savedPanel.hidden = viewTab !== 'saved';
    }

    function renderAll() {
        renderCategoryTabs();
        renderViewTabs();
        renderSlotButtons();
        syncPreviewImages();
        renderSourceTabs();
        renderSourceBody();
        renderLibrary();
    }

    ensureSelectedSlot();
    buildPreviewFrames();
    renderAll();
    scheduleJobPoll();
    if (api?.settings) {
        Promise.resolve(api.settings()).then(loaded => {
            if (!loaded) return;
            settingsRev = Number(loaded.revision) || 0;
            globalArtInstructions = String(loaded.values?.artInstructions ?? '');
            if (sourceTab === 'qig') renderSourceBody();
        }).catch(() => {});
    }

    return h('section', { class: 'bk-asset-studio', 'aria-label': 'Sprite & Background Studio' }, [
        h('header', { class: 'bk-page-head' }, [
            button('Back', { iconName: 'fa-arrow-left', className: 'bk-back', onclick: () => { stopJobPoll(); actions.back?.(); } }),
            heading('Sprite & Background Studio', 1, 'bk-heading'),
            actions.artPacks ? button('Art Packs', { iconName: 'fa-images', className: 'bk-art-open', onclick: () => { stopJobPoll(); actions.artPacks(data.packDefaults?.sceneBgChapter || ''); } }) : null,
        ]),
        data.archived ? h('p', {
            class: 'bk-as-banner',
            text: 'This campaign is sealed. Its backgrounds and sprites are frozen for the Chronicle and cannot be changed.',
        }) : null,
        catTabs,
        viewTabs,
        makePanel,
        savedPanel,
        workingCard.element,
        status,
    ]);
}
