import { setImageSource } from '../../loaded-images.js';
import { button, clear, h, heading, sectionTitle } from '../ui.js';
import { avatar, errText, fileInput, patchTable, readImage, readiness, sourceOf } from './asset-studio.js';

const ACTIVE = new Set(['queued', 'running']);
const OUTFITS = { 'pack-genre': 'Downloaded genre outfit', saved: 'Saved genre outfit', manual: 'Manual GM art' };
const faceLabel = face => ({ 'combat-ready': 'Combat ready', 'combat-struck': 'Combat struck' })[face] || face[0].toUpperCase() + face.slice(1);
const faceSlot = (base, face) => (base === 'pc' || base === 'gm' ? `${base}:${face}` : face === 'neutral' ? base : `${base}:${face}`);

export function renderPerson({ person, roster, campaignId, api, say, back, refresh, artPacks }) {
    let p = person;
    let face = 'neutral';
    let scope = 'core';
    let jobs = [];
    let busy = false;
    let timer = 0;
    let frameY = 50;
    let gmData = null;
    const faces = roster.faces || [];
    const core = roster.core || faces.slice(0, 6);
    const canEdit = !roster.readOnly;
    const qigOk = Boolean(roster.qig?.available) && canEdit;
    const root = h('section', { class: 'bk-ws-person', dataset: { bkKey: p.key }, 'aria-label': p.name });
    const details = h('textarea', { class: 'bk-as-textarea bk-ws-details', maxlength: '400', rows: '2', placeholder: 'Optional cues, such as a scarf, a scar or a colour palette...' });
    const target = () => ({ ...(p.lib || {}), name: p.name, base: p.base, lib: p.lib, autoSave: p.autoSave });
    const body = extra => ({ campaignId: campaignId || null, target: target(), ...extra });
    const active = () => jobs.filter(job => ACTIVE.has(job.status));
    const jobFor = f => active().find(job => job.expression === f) || jobs.find(job => job.expression === f && job.status === 'failed');
    const urlOf = f => p.faces?.[f]?.url || p.defaults?.[f] || '';
    const scopeFaces = () => (scope === 'core' ? core : faces);
    const missing = () => scopeFaces().filter(f => !p.faces?.[f] && !active().some(job => job.expression === f));

    function stateOf(f) {
        const job = jobFor(f);
        if (job) return job.status === 'running' ? 'Drawing' : job.status === 'failed' ? 'Failed' : job.paused ? 'Paused' : 'Queued';
        return p.faces?.[f] ? 'Custom' : p.defaults?.[f] ? 'Default' : 'Missing';
    }

    async function sync() {
        const before = active().length;
        try {
            const res = await api.workshopJobs(campaignId);
            jobs = (res?.jobs || []).filter(job => job.person === p.key);
        } catch {
            jobs = [];
        }
        if (active().length < before) p = (await refresh()) || p;
        if (!root.isConnected && timer) return;
        draw();
        clearTimeout(timer);
        timer = active().length && root.isConnected !== false ? setTimeout(() => root.isConnected && void sync(), 1500) : 0;
    }

    async function run(label, task, done) {
        if (busy) return;
        busy = true;
        say(label);
        draw();
        try {
            await task();
            say(done);
            p = (await refresh()) || p;
        } catch (error) {
            say(errText(error, 'That did not finish. Try again.'));
        }
        busy = false;
        await sync();
    }

    const generate = list => run('Queuing sprites...', () => api.workshopDo('generate', body({ expressions: list, details: details.value.trim() })),
        list.length > 1 ? `Queued ${list.length} expressions. You can keep working while they draw.` : 'Queued that expression. You can keep working while it draws.');
    const upload = file => readImage(file, say).then(data => data && run('Uploading your picture...', () => api.workshopDo('upload', body({ expression: face, data, cutout: true })), 'Uploaded your picture.'));
    const picker = fileInput(upload);
    const control = (groupId, action) => run('Updating the queue...', () => api.workshopDo('jobs/control', body({ groupId, action })), 'Queue updated.');

    async function saveFrame() {
        const url = p.faces?.[face]?.url || '';
        await run('Saving framing...', () => api.assignCampaignAsset(campaignId, { slot: faceSlot(p.base, face), assetId: url.split('/').pop(), focal: { x: 50, y: frameY } }), 'Saved framing for this expression.');
    }

    function standPanel() {
        const url = urlOf(face) || urlOf('neutral') || p.thumb || '';
        const img = h('img', { class: 'bk-ws-stand-img', alt: `${p.name}, ${faceLabel(face)}`, decoding: 'async', style: `object-position: 50% ${frameY}%` });
        if (url) setImageSource(img, url);
        const children = [h('figure', { class: 'bk-ws-stand' }, [url ? img : avatar(p, 'bk-ws-stand-empty'), h('figcaption', { text: `${faceLabel(face)} · ${stateOf(face)}` })])];
        const row = h('div', { class: 'bk-as-actions' });
        if (canEdit) {
            row.append(
                button(p.faces?.neutral ? 'Redraw base' : 'Generate base', { variant: 'primary', iconName: 'fa-wand-magic-sparkles', className: 'bk-ws-base', disabled: busy || !qigOk, onclick: () => generate(['neutral']) }),
                button('Upload', { iconName: 'fa-upload', className: 'bk-ws-upload', disabled: busy, onclick: () => picker.click() }),
            );
        }
        children.push(row, picker);
        if (campaignId && canEdit && p.faces?.[face]) {
            const range = h('input', { type: 'range', class: 'bk-as-range bk-ws-frame', min: '0', max: '100', value: String(frameY), 'aria-label': 'Vertical framing percentage' });
            range.addEventListener('input', () => { frameY = Number(range.value); img.style.objectPosition = `50% ${frameY}%`; });
            children.push(h('details', { class: 'bk-ws-adjust' }, [h('summary', { text: 'Adjust frame' }), range,
                button('Save framing', { iconName: 'fa-check', className: 'bk-as-save-focal', disabled: busy, onclick: saveFrame })]));
        }
        return h('div', { class: 'bk-ws-stand-col' }, children);
    }

    function tile(f) {
        const state = stateOf(f);
        const url = urlOf(f);
        const img = url ? h('img', { alt: '', loading: 'lazy', decoding: 'async' }) : h('span', { class: 'bk-ws-face-empty', 'aria-hidden': 'true' });
        if (url) setImageSource(img, url);
        return h('button', {
            type: 'button',
            class: 'bk-ws-face',
            dataset: { bkFace: f, bkState: state.toLowerCase() },
            'aria-pressed': String(face === f),
            'aria-label': `${faceLabel(f)}, ${state}`,
            onclick: () => { face = f; draw(); },
        }, [img, h('span', { class: 'bk-ws-face-name', text: faceLabel(f) }), h('span', { class: 'bk-ws-face-state', text: state })]);
    }

    function queuePanel() {
        if (!jobs.length) return null;
        const live = active();
        const failed = jobs.filter(job => job.status === 'failed');
        const groupId = (live[0] || failed[0] || jobs[0]).groupId;
        const paused = live.length > 0 && live.every(job => job.paused);
        const doneCount = jobs.filter(job => job.status === 'done').length;
        const row = h('div', { class: 'bk-as-actions' });
        if (live.length) {
            row.append(
                button(paused ? 'Resume' : 'Pause', { iconName: paused ? 'fa-play' : 'fa-pause', className: 'bk-ws-pause', disabled: busy, onclick: () => control(groupId, paused ? 'resume' : 'pause') }),
                button('Cancel', { iconName: 'fa-xmark', className: 'bk-ws-cancel', disabled: busy, onclick: () => control(groupId, 'cancel') }),
            );
        }
        if (failed.length) row.append(button(`Retry failed (${failed.length})`, { iconName: 'fa-rotate-right', className: 'bk-ws-retry', disabled: busy || !qigOk, onclick: () => control(failed[0].groupId, 'retry') }));
        const text = live.length
            ? `${paused ? 'Paused' : 'Drawing'}: ${doneCount} of ${doneCount + live.length} ready.`
            : `${failed.length} expression${failed.length === 1 ? '' : 's'} failed.`;
        return h('div', { class: 'bk-as-status-card bk-ws-queue', dataset: { bkReady: String(!failed.length) } }, [
            h('strong', { text }),
            failed[0]?.error ? h('p', { class: 'bk-ws-error', text: failed[0].error }) : null,
            row,
        ]);
    }

    function gmPanel() {
        if (!campaignId || p.base !== 'gm' || !canEdit) return null;
        const host = h('div', { class: 'bk-as-gm-outfit', dataset: { bkOutfitSource: 'classic' } });
        const fill = () => {
            const pd = gmData?.packDefaults || {};
            const app = pd.gmAppearance || {};
            const saved = pd.savedGmOutfits || [];
            const matchOn = pd.matchGmOutfitToGenre !== false;
            const setChoice = (patch, ok) => run('Updating GM outfit...', async () => {
                await patchTable(api, campaignId, gmData, patch);
                gmData = await api.campaignAssets(campaignId);
                fill();
            }, ok);
            host.dataset.bkOutfitSource = app.source || 'classic';
            const check = h('input', { type: 'checkbox', id: 'bk-as-match-gm-outfit', checked: matchOn, disabled: busy });
            check.addEventListener('change', () => setChoice({ matchGmOutfitToGenre: check.checked }, check.checked ? 'GM outfit matching turned on.' : 'GM outfit matching turned off.'));
            const row = h('div', { class: 'bk-as-actions' }, [
                button('Generate genre outfit', { variant: 'primary', iconName: 'fa-wand-magic-sparkles', className: 'bk-as-gm-outfit-gen', disabled: busy || !qigOk, onclick: () => run('Queuing genre outfit...', () => api.generateCampaignAsset(campaignId, {
                    purpose: 'gm-outfit', slot: 'gm:neutral', expression: 'neutral', genre: pd.wardrobeGenre, referenceSource: gmData?.qig?.supportsEdit ? 'gm' : null,
                    details: details.value.trim(), cutout: true, autoAssign: false, applyOutfit: true, backgroundJob: true,
                }), 'Queued genre outfit generation in the background.') }),
            ]);
            if (app.needsChapterDownload) row.append(button('Download genre pack', { iconName: 'fa-images', onclick: () => artPacks(app.chapter || pd.sceneBgChapter) }));
            const canPack = app.source === 'pack-genre' || (!app.needsChapterDownload && app.gmIdentity !== 'custom');
            if (canPack && app.source !== 'pack-genre' && matchOn) row.append(button('Use downloaded outfit', { onclick: () => setChoice({ gmOutfitChoice: { source: 'pack' }, matchGmOutfitToGenre: true }, 'Switched to the downloaded genre outfit.') }));
            if (saved.length && app.source !== 'saved') row.append(button('Use saved outfit', { onclick: () => setChoice({ gmOutfitChoice: { source: 'saved', groupId: saved[0].groupId }, matchGmOutfitToGenre: true }, 'Switched to the saved genre outfit.') }));
            if (app.hasManualGm && app.overrideManualGm) row.append(button('Restore my GM art', { onclick: () => setChoice({ gmOutfitChoice: { source: 'manual' } }, 'Restored your manual GM artwork.') }));
            clear(host).append(
                h('div', { class: 'bk-as-status-head' }, [h('strong', { text: 'Outfit' }), h('span', { class: 'bk-badge', text: OUTFITS[app.source] || 'Classic outfit' })]),
                h('label', { class: 'bk-as-check' }, [check, h('span', { text: 'Match GM outfit to genre' })]),
                app.needsChapterDownload ? h('p', { class: 'bk-ws-quiet', text: 'Classic outfit shown until this genre art pack is downloaded.' }) : null,
                row,
            );
        };
        if (gmData) fill();
        else api.campaignAssets(campaignId).then(data => { gmData = data; fill(); }, () => {});
        return host;
    }

    function draw() {
        const live = active();
        const todo = missing();
        const has = Boolean(p.faces?.[face]);
        const libraryRow = h('div', { class: 'bk-as-actions bk-ws-library' });
        if (campaignId && canEdit && p.libraryCount) libraryRow.append(button('Use this set', { iconName: 'fa-box-open', className: 'bk-ws-use-set', disabled: busy, onclick: () => run('Copying your Library set...', () => api.workshopDo('library', body({ action: 'use' })), 'Copied your Library set into this campaign.') }));
        if (campaignId && canEdit && p.have && p.lib && !p.autoSave) libraryRow.append(button('Save to Library', { iconName: 'fa-bookmark', className: 'bk-ws-save-lib', disabled: busy, onclick: () => run('Saving to your Library...', () => api.workshopDo('library', body({ action: 'save' })), 'Saved to your Library for future campaigns.') }));
        const scopeRow = h('div', { class: 'bk-ws-scope', role: 'group', 'aria-label': 'Batch size' }, [['core', 'Core 6'], ['all', 'All 14']].map(([id, label]) => h('button', {
            type: 'button', class: 'bk-ws-scope-btn', dataset: { bkScope: id }, 'aria-pressed': String(scope === id), onclick: () => { scope = id; draw(); },
        }, [label])));
        const faceRow = canEdit ? h('div', { class: 'bk-as-actions bk-ws-face-actions' }, [
            button(`Generate ${faceLabel(face)}`, { iconName: 'fa-wand-magic-sparkles', className: 'bk-ws-face-gen', disabled: busy || !qigOk || live.some(job => job.expression === face), onclick: () => generate([face]) }),
            button('Upload', { iconName: 'fa-upload', className: 'bk-ws-face-upload', disabled: busy, onclick: () => picker.click() }),
            has ? button('Clear', { iconName: 'fa-eraser', className: 'bk-ws-face-clear', disabled: busy, onclick: () => run('Clearing...', () => api.workshopDo('clear', body({ expression: face })), `Cleared ${faceLabel(face)}.`) }) : null,
        ]) : null;
        clear(root).append(
            h('div', { class: 'bk-ws-person-head' }, [
                button('All people', { iconName: 'fa-arrow-left', className: 'bk-ws-back', onclick: () => { clearTimeout(timer); back(); } }),
                avatar(p, 'bk-ws-thumb'),
                h('div', { class: 'bk-ws-row-copy' }, [heading(p.name, 2), h('span', { class: 'bk-ws-quiet', text: [sourceOf(p), readiness(p)].filter(Boolean).join(' · ') })]),
            ]),
            h('div', { class: 'bk-ws-person-grid' }, [
                standPanel(),
                h('div', { class: 'bk-ws-faces-col' }, [
                    gmPanel(),
                    sectionTitle('Expressions'),
                    h('div', { class: 'bk-ws-grid' }, faces.map(tile)),
                    faceRow,
                    canEdit ? h('div', { class: 'bk-ws-batch' }, [scopeRow,
                        button(`Batch generate expressions (${todo.length})`, { variant: 'primary', iconName: 'fa-layer-group', className: 'bk-ws-batch-go', disabled: busy || !qigOk || !todo.length, onclick: () => generate(todo) })]) : null,
                    queuePanel(),
                    canEdit ? h('label', { class: 'bk-as-field' }, [h('span', { class: 'bk-as-field-head', text: 'Extra art cues (optional)' }), details]) : null,
                    qigOk || !canEdit ? null : h('p', { class: 'bk-ws-note', text: roster.qig?.reason || 'Quick Image Gen is not configured yet. You can still upload pictures.' }),
                    libraryRow.childElementCount ? libraryRow : null,
                ]),
            ]),
        );
    }

    draw();
    void sync();
    return root;
}
