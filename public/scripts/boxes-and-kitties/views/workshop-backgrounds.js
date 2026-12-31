import { keepLoadedImages, setImageSource } from '../../loaded-images.js';
import { button, clear, h, icon, sectionTitle } from '../ui.js';
import { pictureButton } from '../components/picture-view.js';
import { createWorkingCard } from '../components/working.js';
import { errText, exportArt, fileInput, keepFocus, patchTable, readImage } from './asset-studio.js';
import { putSettingsPatch } from '../components/settings-patch.js';

const SOURCES = [['pack', 'Art Pack', 'fa-images'], ['qig', 'Quick Image Gen', 'fa-wand-magic-sparkles'], ['upload', 'Custom Upload', 'fa-upload']];
const sourceLabel = source => source === 'qig' ? 'Quick Image Gen' : source === 'upload' ? 'Custom Upload' : 'Pack default';
const clamp = (value, fallback) => Number.isFinite(Number(value)) ? Math.max(0, Math.min(100, Math.round(Number(value)))) : fallback;

export async function renderBackgrounds({ campaignId, initialSlot = '', api, say, artPacks }) {
    let data = await api.campaignAssets(campaignId);
    let slot = /^(scene|location:)/.test(initialSlot) ? initialSlot : 'scene';
    let source = 'pack';
    let focalX = 50;
    let focalY = 50;
    let pending = '';
    let pendingName = '';
    let busy = false;
    let pollTimer = 0;
    let watch = '';
    let settingsRev = 0;
    const cues = h('textarea', { class: 'text_pole bk-as-textarea', maxlength: '400', rows: '3', placeholder: 'Optional scene cues, such as rain-slick cobblestones under lantern light...' });
    const global = h('textarea', { id: 'bk-as-art-instructions', class: 'text_pole bk-as-textarea', maxlength: '240', rows: '2', placeholder: 'Optional global Quick Image Gen instructions shared across active campaigns...' });
    global.oninput = () => { global.dataset.bkTouched = '1'; };
    const working = createWorkingCard({ label: 'Working on artwork...', compact: true });
    working.setActive(false);
    const root = h('div', { class: 'bk-ws-backgrounds' });
    const slotRow = h('div', { class: 'bk-as-slots', role: 'group', 'aria-label': 'Background slots' });
    const meta = h('div', { class: 'bk-as-preview-meta' });
    const sourceRow = h('div', { class: 'bk-as-tabs bk-as-source-tabs', role: 'tablist', 'aria-label': 'Artwork source' });
    const sourceBody = h('div', { class: 'bk-as-source-body' });
    const gallery = h('div', { class: 'bk-as-library' });
    const frames = ['phone', 'desktop'].map(kind => {
        const bg = h('img', { class: 'bk-as-frame-bg', alt: '', decoding: 'async' });
        const figure = h('figure', { class: `bk-as-figure bk-as-figure-${kind}` }, [
            h('div', { class: `bk-as-frame bk-as-frame-${kind}`, dataset: { bkKind: 'background' } }, [bg, h('span', { class: 'bk-as-frame-scrim', 'aria-hidden': 'true' })]),
            h('figcaption', { text: kind === 'phone' ? 'Phone stage preview (393 x 236)' : 'Desktop stage preview (916 x 388)' }),
        ]);
        return { bg, figure };
    });

    const canMutate = () => !data.readOnly && !data.archived;
    const qig = () => data.qig || { available: false, reason: 'Quick Image Gen status could not be checked.' };
    const assigned = () => data.slots?.[slot] || null;
    const jobs = () => (data.artJobs?.jobs || []).filter(job => job.status === 'queued' || job.status === 'running');

    function loadFocal() {
        const a = assigned();
        focalX = clamp(a?.focalX ?? a?.focal?.x, 50);
        focalY = clamp(a?.focalY ?? a?.focal?.y, 50);
    }

    async function refresh() {
        data = await api.campaignAssets(campaignId);
    }

    async function run(label, task) {
        if (busy || !canMutate()) return;
        busy = true;
        working.setLabel(label);
        working.setActive(true);
        say(label);
        try {
            await task();
        } catch (error) {
            say(errText(error, 'That artwork action did not finish. Try again.'));
        } finally {
            busy = false;
            working.setActive(false);
            draw();
        }
    }

    function poll() {
        clearTimeout(pollTimer);
        if (!watch && !jobs().length) return;
        pollTimer = setTimeout(async () => {
            if (!root.isConnected) return;
            try {
                const before = jobs().map(job => job.jobId).join();
                data.artJobs = { ...data.artJobs, ...await api.campaignArtJobs(campaignId) };
                const mine = watch && data.artJobs.jobs?.find(job => job.jobId === watch);
                if (watch && !['queued', 'running', 'saving'].includes(mine?.status)) {
                    watch = '';
                    if (mine?.status === 'done' || !mine) await refresh();
                    say(mine?.status === 'done' || !mine ? ['Artwork generation finished.', mine?.note].filter(Boolean).join(' ') : mine.status === 'failed' ? `That background was not drawn: ${mine.error || 'the image provider failed.'} Try again.` : `That background was ${mine.status === 'superseded' ? 'replaced by newer art first' : 'cancelled'}.`);
                    draw();
                } else if (jobs().map(job => job.jobId).join() !== before) draw();
            } catch { /* keep polling quietly */ }
            poll();
        }, 1400);
    }

    const assign = assetId => run(assetId ? 'Updating artwork slot...' : 'Reverting to pack default...', async () => {
        await api.assignCampaignAsset(campaignId, { slot, assetId, focal: { x: focalX, y: focalY } });
        await refresh();
        say(assetId ? 'Assigned artwork and framing to this slot.' : 'Reverted this slot to the pack default.');
    });

    function generate(quick) {
        return run('Queueing artwork with Quick Image Gen...', async () => {
            const payload = { kind: 'background', slot, focal: { x: focalX, y: focalY }, backgroundJob: true };
            if (!quick && cues.value.trim()) payload.subject = cues.value.trim();
            const res = await api.generateCampaignAsset(campaignId, payload);
            watch = res?.jobId || '';
            await refresh();
            poll();
            say(res?.jobId ? 'Queued scene background in the background. You can keep playing while it draws.' : 'Generated a new scene background and assigned it to this slot.');
        });
    }

    function focalControls() {
        const range = (axis, label) => {
            const value = axis === 'x' ? focalX : focalY;
            const out = h('span', { class: 'bk-as-val', text: `${value}%` });
            const input = h('input', { type: 'range', min: '0', max: '100', step: '1', value: String(value), class: `bk-as-range bk-as-focal-${axis}`, 'aria-label': `${label} percentage` });
            input.addEventListener('input', () => {
                if (axis === 'x') focalX = Number(input.value); else focalY = Number(input.value);
                out.textContent = `${input.value}%`;
                paint();
            });
            return h('label', { class: 'bk-as-field' }, [h('span', { class: 'bk-as-field-head' }, [h('span', { text: label }), out]), input]);
        };
        return h('div', { class: 'bk-as-focal-grid' }, [range('x', 'Horizontal framing'), range('y', 'Vertical framing')]);
    }

    function paint() {
        const a = assigned();
        const url = pending && source === 'upload' ? pending : a?.url || data.packDefaults?.sceneBg || '';
        for (const { bg } of frames) {
            if (url) setImageSource(bg, url); else bg.removeAttribute('src');
            bg.hidden = !url;
            bg.style.objectPosition = `${focalX}% ${focalY}%`;
        }
        const label = (data.availableSlots?.backgrounds || []).find(entry => entry.slot === slot)?.label || 'Scene';
        clear(meta);
        meta.append(h('div', { class: 'bk-as-meta-copy' }, [
            h('strong', { text: label }),
            h('span', { class: 'bk-badge', text: pending && source === 'upload' ? 'Unsaved preview' : a?.url ? sourceLabel(a.source) : 'Pack default' }),
        ]));
        if (a?.assetId && canMutate()) {
            meta.append(h('div', { class: 'bk-as-meta-actions' }, [
                button('Save framing', { iconName: 'fa-check', className: 'bk-as-save-focal', disabled: busy, onclick: () => assign(a.assetId) }),
                button('Revert to pack default', { iconName: 'fa-rotate-left', className: 'bk-as-revert', disabled: busy, onclick: () => assign(null) }),
            ]));
        }
    }

    function renderSlots() {
        clear(slotRow);
        for (const entry of data.availableSlots?.backgrounds || [{ slot: 'scene', label: 'Scene' }]) {
            const custom = data.slots?.[entry.slot]?.source;
            slotRow.append(h('button', {
                type: 'button',
                class: 'bk-chip bk-as-slot',
                dataset: { bkSlot: entry.slot, bkActive: String(entry.slot === slot) },
                'aria-pressed': String(entry.slot === slot),
                onclick: () => { slot = entry.slot; pending = ''; loadFocal(); draw(); },
            }, [h('span', { text: entry.label || entry.slot }), custom ? h('span', { class: 'bk-badge', text: custom === 'qig' ? 'QIG' : 'Custom' }) : null]));
        }
    }

    function renderSources() {
        clear(sourceRow);
        for (const [id, label, iconName] of SOURCES) {
            const active = id === source;
            sourceRow.append(h('button', {
                type: 'button',
                role: 'tab',
                class: 'bk-as-tab',
                dataset: { bkSource: id, bkActive: String(active) },
                'aria-selected': String(active),
                tabindex: active ? '0' : '-1',
                onclick: () => { source = id; draw(); },
                onkeydown: event => {
                    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
                    if (!step) return;
                    event.preventDefault();
                    source = SOURCES[(SOURCES.findIndex(s => s[0] === id) + step + SOURCES.length) % SOURCES.length][0];
                    draw();
                    sourceRow.querySelector(`[data-bk-source='${source}']`)?.focus();
                },
            }, [icon(iconName), h('span', { text: label })]));
        }
    }

    function packTab() {
        const has = Boolean(data.packDefaults?.sceneBg);
        const a = assigned();
        const items = [
            h('p', { class: 'bk-ws-quiet', text: has ? 'Installed Art Packs supply matching backgrounds and portraits for this genre.' : 'No Art Pack picture is installed for this slot yet. You can download a pack or use Quick Image Gen or Custom Upload.' }),
        ];
        const actionsRow = h('div', { class: 'bk-as-actions' });
        if (a?.assetId && canMutate()) actionsRow.append(button('Use pack default', { variant: 'primary', iconName: 'fa-rotate-left', className: 'bk-as-primary', disabled: busy, onclick: () => assign(null) }));
        actionsRow.append(button('Manage Art Packs', { iconName: 'fa-images', onclick: () => artPacks(data.packDefaults?.sceneBgChapter || '') }));
        if (actionsRow.childElementCount > 1) actionsRow.dataset.bkPair = 'true';
        items.push(actionsRow);
        return items;
    }

    function queueCard() {
        const list = jobs();
        if (!list.length) return null;
        return h('div', { class: 'bk-as-status-card', dataset: { bkReady: 'true' } }, [
            h('div', { class: 'bk-as-status-head' }, [
                h('strong', { text: list.length === 1 ? 'Drawing 1 image in background' : `Drawing ${list.length} images in background` }),
                h('span', { class: 'bk-badge', text: 'Non-blocking' }),
            ]),
            h('div', { class: 'bk-as-actions' }, list.slice(0, 4).map(job => button(`Cancel ${job.label || job.slot || 'artwork'}`, {
                iconName: 'fa-xmark',
                onclick: () => run('Cancelling artwork...', async () => {
                    await api.cancelCampaignArtJob(campaignId, job.jobId);
                    await refresh();
                    say('Cancelled that artwork.');
                }),
            }))),
        ]);
    }

    async function saveGlobalArt(patch) {
        const current = await api.settings();
        return putSettingsPatch(api, current, patch);
    }

    function autoArtControls() {
        const auto = data.autoArt || {};
        const usage = data.artJobs || {};
        const toggle = (key, label) => {
            const input = h('input', { type: 'checkbox', checked: Boolean(auto[key]), disabled: busy || !canMutate() });
            input.addEventListener('change', () => run('Updating automatic art...', async () => {
                const change = { ...auto, [key]: input.checked, limit: auto.limit || 4 };
                await saveGlobalArt({ autoArt: change });
                const next = data.autoArt = change;
                await refresh();
                say(next.backgrounds || next.sprites
                    ? 'Automatic Quick Image Gen updated (backgrounds capped at 4 per story; missing sprite expressions reuse your Library first and draw up to 3 new images per turn via your image provider).'
                    : 'Automatic Quick Image Gen turned off for every story.');
            }));
            return h('label', { class: 'bk-as-check' }, [input, h('span', { text: label })]);
        };
        return h('div', { class: 'bk-as-checks' }, [
            h('div', { class: 'bk-as-status-head' }, [
                h('strong', { text: 'Auto-generate missing art as you play' }),
                h('span', { class: 'bk-badge', text: `${usage.autoUsed ?? 0} / ${usage.autoLimit ?? 4} backgrounds` }),
            ]),
            toggle('backgrounds', 'Fill missing scene backgrounds automatically (up to 4 per story)'),
            toggle('sprites', 'Fill missing character sprites automatically (reuses Library first; up to 3 new expressions per turn, uses your Quick Image Gen provider)'),
            momentToggle(),
            downloadedArtSwitch(auto),
        ]);
    }

    // Offered while anything is drawn automatically: one tap stops that and
    // lets the story model choose from the installed art packs instead.
    function downloadedArtSwitch(auto) {
        const packs = data.packDefaults || {};
        if (packs.borrowsPacks === false) return null;
        if (!packs.hasGenrePacks) {
            return h('div', { class: 'bk-as-checks bk-as-pack-switch' }, [
                h('p', { class: 'bk-ws-quiet', text: 'Download an art pack to play with downloaded art instead of automatic drawing.' }),
                h('div', { class: 'bk-as-actions' }, [button('Manage Art Packs', { iconName: 'fa-images', onclick: () => artPacks('') })]),
            ]);
        }
        if (!auto.backgrounds && !auto.sprites) {
            return packs.useArtPacks === false
                ? null
                : h('p', { class: 'bk-ws-quiet', text: 'The story model chooses scenes and characters from your downloaded art.' });
        }
        return h('div', { class: 'bk-as-checks bk-as-pack-switch' }, [
            h('p', { class: 'bk-ws-quiet', text: 'Stops automatic drawing and lets the story model choose from your downloaded art instead. Art you added yourself stays.' }),
            h('div', { class: 'bk-as-actions' }, [
                button('Switch to downloaded art', {
                    iconName: 'fa-images',
                    className: 'bk-as-use-downloaded',
                    disabled: busy || !canMutate(),
                    onclick: () => run('Switching to downloaded art...', async () => {
                        const change = { ...auto, backgrounds: false, sprites: false, limit: auto.limit || 4 };
                        await saveGlobalArt({ useArtPacks: true, autoArt: change });
                        data.autoArt = change;
                        await refresh();
                        say('Switched to downloaded art. Automatic drawing is off for every story.');
                    }),
                }),
            ]),
        ]);
    }

    // Opt-in pictures of special moments, such as a hug or a farewell.
    function momentToggle() {
        const limit = data.momentLimit ?? 3;
        const input = h('input', { type: 'checkbox', checked: data.moments === true, disabled: busy || !canMutate() });
        input.addEventListener('change', () => run('Updating moment pictures...', async () => {
            const res = await patchTable(api, campaignId, data, { moments: input.checked });
            data.moments = res?.campaign?.state?.table?.moments ?? input.checked;
            await refresh();
            say(data.moments
                ? `Moment pictures are on: up to ${limit} per story, each one image from your Quick Image Gen provider.`
                : 'Moment pictures are off for this story.');
        }));
        return h('label', { class: 'bk-as-check bk-as-moments' }, [
            input,
            h('span', { text: `Draw special moments, like a hug or a farewell, as a full-scene picture (up to ${limit} per story; each one uses one image from your Quick Image Gen provider)` }),
        ]);
    }

    function qigTab() {
        const q = qig();
        const target = [q.provider || 'configured provider', q.model ? `(${q.model})` : ''].filter(Boolean).join(' ');
        const saveGlobal = () => run('Saving image instructions...', async () => {
            let saved;
            try {
                saved = await api.putSettings(settingsRev, { artInstructions: global.value.trim() });
            } catch (error) {
                if (error?.code !== 'settings_conflict') throw error;
                saved = await api.putSettings(Number(error.data?.settings?.revision) || settingsRev, { artInstructions: global.value.trim() });
            }
            settingsRev = Number(saved?.revision) || settingsRev;
            say('Saved global image generation instructions.');
        });
        return [
            h('div', { class: 'bk-as-status-card', dataset: { bkReady: String(Boolean(q.available)) } }, [
                h('div', { class: 'bk-as-status-head' }, [
                    h('strong', { text: q.available ? 'Quick Image Gen ready' : 'Quick Image Gen unavailable' }),
                    h('span', { class: 'bk-badge', text: q.available ? (q.supportsEdit ? 'Generate + Edit' : 'Generate') : 'Not configured' }),
                ]),
                h('p', { class: 'bk-ws-quiet', text: q.available ? `Ready with ${target}.` : (q.reason || 'Quick Image Gen is not configured yet. Configure an image provider in Extensions -> Quick Image Gen to generate artwork here.') }),
            ]),
            queueCard(),
            autoArtControls(),
            h('label', { class: 'bk-as-field' }, [h('span', { class: 'bk-as-field-head', text: 'Extra art cues (optional)' }), cues]),
            h('label', { class: 'bk-as-field' }, [h('span', { class: 'bk-as-field-head', text: 'Image generation instructions (global)' }), global]),
            button('Save global image instructions', { iconName: 'fa-floppy-disk', className: 'bk-as-save-global-art', disabled: busy, onclick: saveGlobal }),
            focalControls(),
            h('div', { class: 'bk-as-actions', dataset: { bkPair: 'true' } }, [
                button('Generate scene background', { variant: 'primary', iconName: 'fa-wand-magic-sparkles', className: 'bk-as-primary bk-as-qig-generate', disabled: busy || !q.available || !canMutate(), onclick: () => generate(false) }),
                button('Quick generate (one tap)', { iconName: 'fa-bolt', disabled: busy || !q.available || !canMutate(), onclick: () => generate(true) }),
            ]),
        ];
    }

    function uploadTab() {
        const input = fileInput(async file => {
            const url = await readImage(file, say);
            if (!url) return;
            pending = url;
            pendingName = file.name;
            say(`Loaded ${file.name} into the live framing preview.`);
            draw();
        });
        return [
            h('p', { class: 'bk-ws-quiet', text: 'Upload a PNG, JPEG or WebP picture up to 6 MiB. It is converted to crisp WebP and saved inside this campaign so backups keep it safe.' }),
            h('div', { class: 'bk-as-upload-row' }, [
                input,
                button(pendingName ? `Selected: ${pendingName}` : 'Choose image file', { iconName: 'fa-folder-open', className: 'bk-as-pick-file', disabled: busy || !canMutate(), onclick: () => input.click() }),
            ]),
            focalControls(),
            button('Upload and assign', {
                variant: 'primary',
                iconName: 'fa-upload',
                className: 'bk-as-primary bk-as-upload-submit',
                disabled: busy || !pending || !canMutate(),
                onclick: () => run('Uploading your picture...', async () => {
                    await api.uploadCampaignAsset(campaignId, { data: pending, kind: 'background', slot, focal: { x: focalX, y: focalY }, label: pendingName });
                    pending = '';
                    pendingName = '';
                    await refresh();
                    say('Uploaded your picture and assigned it to this slot.');
                }),
            }),
        ];
    }

    function renderGallery() {
        const old = [...gallery.children];
        clear(gallery);
        const saved = (data.assets || []).filter(asset => asset.kind === 'background');
        if (data.storyPictures?.length) {
            gallery.append(sectionTitle('Story pictures'), h('div', { class: 'bk-as-lib-grid' }, data.storyPictures.map(picture => h('figure', { class: 'bk-as-card' }, [
                pictureButton(picture),
                h('figcaption', { class: 'bk-as-card-meta', text: picture.caption }),
            ]))));
        }
        gallery.append(sectionTitle('Saved campaign backgrounds'));
        if (saved.length) gallery.append(h('div', { class: 'bk-as-actions bk-ws-export' }, [button('Export all backgrounds', { iconName: 'fa-file-zipper', className: 'bk-ws-export-backgrounds', onclick: () => exportArt(api, say, { campaign: campaignId, part: 'backgrounds' }) })]));
        if (!saved.length) {
            gallery.append(h('p', { class: 'bk-ws-quiet', text: 'No saved backgrounds yet. Generated and uploaded pictures appear here.' }));
            return;
        }
        gallery.append(h('div', { class: 'bk-as-lib-grid' }, saved.map(asset => {
            const isAssigned = assigned()?.assetId === asset.id;
            const img = h('img', { class: 'bk-as-thumb', alt: asset.label || 'Saved background', loading: 'lazy', decoding: 'async' });
            setImageSource(img, asset.url);
            return h('div', { class: 'bk-as-card', dataset: { bkAssetId: asset.id, bkAssigned: String(isAssigned) } }, [
                h('div', { class: 'bk-as-thumb-wrap', dataset: { bkKind: 'background' } }, [img]),
                h('p', { class: 'bk-as-card-meta', text: [sourceLabel(asset.source), asset.width && asset.height ? `${asset.width} x ${asset.height}` : ''].filter(Boolean).join(' · ') }),
                h('div', { class: 'bk-as-card-actions' }, [
                    button('Export', { iconName: 'fa-file-arrow-down', className: 'bk-as-export-btn', onclick: () => exportArt(api, say, { campaign: campaignId, asset: asset.id }) }),
                    canMutate() && button(isAssigned ? 'Assigned' : 'Assign to slot', { iconName: 'fa-check', className: 'bk-as-assign-btn', disabled: busy || isAssigned, onclick: () => assign(asset.id) }),
                    canMutate() && button('Remove picture', {
                        iconName: 'fa-trash',
                        className: 'bk-as-remove-btn',
                        disabled: busy,
                        onclick: () => run('Removing picture...', async () => {
                            await api.deleteCampaignAsset(campaignId, asset.id);
                            await refresh();
                            say('Removed that picture from this campaign.');
                        }),
                    }),
                ]),
            ]);
        })));
        keepLoadedImages(old, gallery);
    }

    function draw() {
        keepFocus(() => {
            renderSlots();
            renderSources();
            clear(sourceBody);
            sourceBody.append(...(source === 'qig' ? qigTab() : source === 'upload' ? uploadTab() : packTab()).filter(Boolean));
            paint();
            renderGallery();
        });
    }

    loadFocal();
    draw();
    poll();
    api.settings().then(res => {
        settingsRev = Number(res?.revision) || 0;
        if (!global.dataset.bkTouched) global.value = String(res?.values?.artInstructions ?? '');
    }).catch(() => {});

    root.append(
        slotRow,
        h('div', { class: 'bk-as-previews' }, [h('div', { class: 'bk-as-frame-grid' }, frames.map(f => f.figure)), meta]),
        sourceRow,
        sourceBody,
        gallery,
        working.element,
    );
    return root;
}
