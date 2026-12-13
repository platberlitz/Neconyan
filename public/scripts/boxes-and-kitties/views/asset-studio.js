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

export function renderAssetStudio({ campaignId = '', initial = null, qigStatus = null, api, actions = {} }) {
    let data = initial || {
        campaignId: campaignId || null,
        archived: false,
        readOnly: !campaignId,
        assets: [],
        slots: {},
        availableSlots: defaultSlotsList(null),
        packDefaults: null,
        qig: qigStatus || null,
    };
    let category = 'background';
    let sourceTab = 'pack';
    let viewTab = 'make';
    let selectedSlot = 'scene';
    let busy = false;
    let pendingDataUrl = '';
    let pendingFileName = '';
    let uploadCutout = true;
    let qigCutout = true;
    let qigKeyColour = 'magenta';
    let qigUseEdit = false;
    let qigDetails = '';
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
    const previewHost = h('div', { class: 'bk-as-previews' });
    const sourceTabs = h('div', { class: 'bk-as-tabs bk-as-source-tabs', role: 'tablist', 'aria-label': 'Artwork source' });
    const sourceBody = h('div', { class: 'bk-as-panel', role: 'tabpanel', 'aria-label': 'Artwork source options' });
    const libraryHost = h('div', { class: 'bk-as-library' });
    const makePanel = h('div', { class: 'bk-as-section', role: 'tabpanel', dataset: { bkAsSection: 'make' } }, [
        slotList,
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

        const spriteUrl = pendingDataUrl && sourceTab === 'upload'
            ? pendingDataUrl
            : (assigned?.url ? withVersion(assigned.url) : packUrl);
        const activeSource = pendingDataUrl && sourceTab === 'upload'
            ? 'Unsaved preview'
            : (assigned?.url ? sourceBadgeLabel(assigned.source) : 'Pack default');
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
                button('Revert to pack default', {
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

    async function handleGenerateQig({ slotOverride = null, quick = false } = {}) {
        if (!canMutate()) return;
        const targetSlot = slotOverride || selectedSlot;
        const slotInfo = defaultSlotsList(data).find(entry => entry.slot === targetSlot);
        const targetKind = slotInfo?.kind || category;
        const qig = activeQig();
        const assigned = data.slots?.[targetSlot] || null;
        const useEdit = Boolean(!quick && qigUseEdit && qig.supportsEdit && assigned?.assetId);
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
                if (useEdit && assigned?.assetId) {
                    payload.useReference = true;
                    payload.referenceAssetId = assigned.assetId;
                }
            }
            const res = await api.generateCampaignAsset(campaignId, payload);
            await refreshAssets();
            if (res?.jobId) {
                scheduleJobPoll();
                status.textContent = targetKind === 'background'
                    ? 'Queued scene background in the background. You can keep playing while it draws.'
                    : 'Queued character sprite in the background. You can keep playing while it draws.';
            } else {
                status.textContent = targetKind === 'background'
                    ? 'Generated a new scene background and assigned it to this slot.'
                    : 'Generated a new sprite and assigned it to this slot.';
            }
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

    async function handleAutoArtToggle(patch) {
        if (!canMutate() || typeof api.putTable !== 'function') return;
        const next = { ...(data.autoArt || { backgrounds: false, sprites: false }), ...patch, limit: 4 };
        const save = seq => api.putTable(campaignId, { seq, autoArt: next });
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
            data = { ...data, autoArt: next, seq: Number.isInteger(nextSeq) ? nextSeq : data.seq };
            renderSourceBody();
            status.textContent = (next.backgrounds || next.sprites)
                ? 'Automatic Quick Image Gen updated (fills missing art only, capped at 4 per campaign).'
                : 'Automatic Quick Image Gen turned off for this campaign.';
            await refreshAssets();
            scheduleJobPoll();
        } catch (error) {
            status.textContent = error?.message || 'Could not update automatic art settings.';
        }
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
        const slots = slotsForCategory(category);
        slotList.append(...slots.map(entry => {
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
        return h('div', { class: 'bk-as-source-body', dataset: { bkSourcePanel: 'pack' } }, [
            h('p', {
                class: 'bk-quiet',
                text: packUrl
                    ? 'Installed Art Packs supply matching backgrounds and portraits for this genre.'
                    : 'No Art Pack picture is installed for this slot yet. You can download a pack or use Quick Image Gen or Custom Upload.',
            }),
            h('div', { class: 'bk-as-actions', dataset: canMutate() && assigned?.url && actions.artPacks ? { bkPair: 'true' } : undefined }, [
                canMutate() && assigned?.url ? button('Use pack default', {
                    variant: 'primary',
                    iconName: 'fa-rotate-left',
                    className: 'bk-as-primary',
                    disabled: busy,
                    onclick: () => void handleAssignSlot(null),
                }) : null,
                actions.artPacks ? button('Manage Art Packs', {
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
        const canEditRef = Boolean(ready && qig.supportsEdit && assigned?.assetId);

        const target = [qig.provider || 'configured provider', qig.model ? `(${qig.model})` : ''].filter(Boolean).join(' ');
        const summary = ready
            ? `Ready with ${target}.`
            : (qig.reason || 'Quick Image Gen is not configured yet. Configure an image provider in Extensions -> Quick Image Gen to generate artwork here.');

        const capabilityHint = !browserQig.available && !ready
            ? 'Quick Image Gen is currently unavailable in this browser session.'
            : '';

        const detailsInput = h('textarea', {
            class: 'bk-as-textarea',
            rows: '2',
            maxlength: '400',
            placeholder: category === 'background'
                ? 'Optional scene cues, such as rain-slick cobblestones, lantern light or mist...'
                : 'Optional appearance or mood cues, such as weathered cloak, warm smile or brass goggles...',
            disabled: !canMutate() || !ready || busy,
            oninput: event => {
                qigDetails = event.target.value;
            },
        });
        detailsInput.value = qigDetails;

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

        const activeJobs = activeArtJobs();
        const autoArt = data.autoArt || { backgrounds: false, sprites: false, limit: 4 };
        const autoUsed = Number(data.artJobs?.autoUsed) || 0;
        const autoLimit = Number(data.artJobs?.autoLimit) || 4;
        const queueCard = activeJobs.length ? h('div', { class: 'bk-as-status-card', dataset: { bkReady: 'true' } }, [
            h('div', { class: 'bk-as-status-head' }, [
                h('strong', { text: activeJobs.length === 1 ? 'Drawing 1 image in background' : `Drawing ${activeJobs.length} images in background` }),
                h('span', { class: 'bk-badge', text: 'Non-blocking' }),
            ]),
            ...activeJobs.map(job => h('div', { class: 'bk-as-actions' }, [
                h('span', { class: 'bk-quiet', text: `${job.slot || job.kind} (${job.status})` }),
                button('Cancel', {
                    iconName: 'fa-xmark',
                    onclick: () => void handleCancelArtJob(job.jobId),
                }),
            ])),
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

        return h('div', { class: 'bk-as-source-body', dataset: { bkSourcePanel: 'qig' } }, [
            h('div', { class: 'bk-as-status-card', dataset: { bkReady: String(ready) } }, [
                h('div', { class: 'bk-as-status-head' }, [
                    h('strong', { text: ready ? 'Quick Image Gen ready' : 'Quick Image Gen unavailable' }),
                    h('span', { class: 'bk-badge', text: ready ? (qig.supportsEdit ? 'Generate + Edit' : 'Generate') : 'Not configured' }),
                ]),
                h('p', { class: 'bk-quiet', text: summary }),
                capabilityHint ? h('p', { class: 'bk-quiet', text: capabilityHint }) : null,
            ]),
            queueCard,
            autoArtControls,
            !campaignId ? h('p', { class: 'bk-quiet', text: 'Start or open a campaign to generate and save artwork for its scenes and characters.' }) : null,
            h('label', { class: 'bk-as-field' }, [
                h('span', { text: 'Extra art cues (optional)' }),
                detailsInput,
            ]),
            spriteOptions,
            focalControls(),
            h('div', { class: 'bk-as-actions', dataset: { bkPair: 'true' } }, [
                button(category === 'background' ? 'Generate scene background' : (qigUseEdit && canEditRef ? 'Refine sprite with Quick Image Gen' : 'Generate sprite'), {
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
