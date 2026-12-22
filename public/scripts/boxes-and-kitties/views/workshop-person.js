import { keepLoadedImages, setImageSource } from '../../loaded-images.js';
import { POPUP_RESULT, POPUP_TYPE, callGenericPopup } from '../../popup.js';
import { putSettingsPatch, settingsFailure } from '../components/settings-patch.js';
import { button, clear, append, h, icon, sectionTitle } from '../ui.js';
import { avatar, errText, exportArt, fileInput, fitFace, frameFace, keepFocus, patchTable, readImage, readiness, refit, sourceOf } from './asset-studio.js';

const ACTIVE = new Set(['queued', 'running', 'saving']);
const OUTFITS = { 'pack-genre': 'Downloaded genre outfit', saved: 'Saved genre outfit', manual: 'Manual GM art' };
const faceLabel = face => ({ 'combat-ready': 'Combat ready', 'combat-struck': 'Combat struck' })[face] || face[0].toUpperCase() + face.slice(1);
const faceSlot = (base, face) => (base === 'pc' || base === 'gm' ? `${base}:${face}` : face === 'neutral' ? base : `${base}:${face}`);

// A Scenario Note set shows its own faces and borrows the rest from the Default set.
function noteView(row, noteId) {
    const note = !row.base && noteId ? row.notes?.find(item => item.id === noteId) : null;
    if (!note) return row;
    const faces = { ...note.faces };
    for (const [f, item] of Object.entries(row.faces || {})) if (!faces[f]) faces[f] = { ...item, inherited: true };
    return { ...row, key: note.key, faces, have: note.have, lib: { ...row.lib, noteId: note.id, noteName: note.name } };
}

export function renderPerson({ person, roster, campaignId, api, say, back, refresh, artPacks }) {
    let row = person;
    let noteId = '';
    let p = row;
    const reload = async () => { row = (await refresh()) || row; p = noteView(row, noteId); };
    let face = 'neutral';
    let scope = 'core';
    let jobs = [];
    let busy = false;
    let notice = null;
    let timer = 0;
    let fails = 0;
    let polls = 0;
    let seen = null;
    let shown = '';
    let pickFor = face;
    const frames = {};
    const heads = {};
    let gmData = null;
    const faces = roster.faces || [];
    const core = roster.core || faces.slice(0, 6);
    const cid = p.base ? campaignId : '';
    const canEdit = !(roster.readOnly && cid);
    const qigOk = Boolean(roster.qig?.available) && canEdit;
    const root = h('section', { class: 'bk-ws-person', dataset: { bkKey: p.key }, 'aria-label': p.name });
    const details = h('textarea', { class: 'bk-as-textarea bk-ws-details', maxlength: '400', rows: '2', placeholder: 'Optional cues, such as a scarf, a scar or a colour palette...' });
    const target = () => ({ ...(p.lib || {}), name: p.name, base: p.base, lib: p.lib, autoSave: p.autoSave });
    const body = extra => ({ campaignId: campaignId || null, target: target(), ...extra });
    const active = () => jobs.filter(job => ACTIVE.has(job.status));
    const jobFor = f => active().find(job => job.expression === f) || jobs.find(job => job.expression === f && job.status === 'failed');
    const urlOf = f => p.faces?.[f]?.url || (f === 'neutral' ? p.pack?.neutral?.url : '') || p.defaults?.[f] || '';
    const frameMetaOf = f => p.faces?.[f] || (f === 'neutral' ? p.pack?.neutral : null);
    const scopeFaces = () => (scope === 'core' ? core : faces);
    const own = f => p.faces?.[f] && !p.faces[f].inherited;
    const missing = () => scopeFaces().filter(f => !own(f) && !active().some(job => job.expression === f));
    // Select... keeps a selection for this person and sprite set only.
    let picking = false;
    const picked = new Set();
    const clearable = f => (cid ? Boolean(p.faces?.[f]) : own(f));
    const drawing = f => active().some(job => job.expression === f);
    const many = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const pickMode = on => { picking = on; picked.clear(); draw(); };
    const saved = list => ({ campaign: cid || undefined, person: cid ? p.base : p.key, faces: list.join(',') });

    function stateOf(f) {
        const job = jobFor(f);
        if (job) return { running: 'Drawing', saving: 'Saving', failed: 'Failed' }[job.status] || (job.paused ? 'Paused' : 'Queued');
        return own(f) ? 'Custom' : p.faces?.[f] ? 'Using Default' : f === 'neutral' && p.pack?.neutral ? 'Pack' : p.defaults?.[f] ? 'Default' : 'Missing';
    }

    // Polls redraw only on a change, so sprites do not blink.
    async function sync(poll) {
        const mine = ++polls;
        clearTimeout(timer);
        let res = null;
        let fresh = !poll;
        let sig = shown;
        try {
            res = await api.workshopJobs(campaignId);
            fails = 0;
        } catch {
            fails += 1;
            say('Could not check the drawing queue. Trying again...');
        }
        if (mine !== polls || !root.isConnected) return;
        if (res) {
            jobs = (res.jobs || []).filter(job => job.person === p.key);
            const done = jobs.filter(job => !ACTIVE.has(job.status)).map(job => job.jobId + job.status).join();
            sig = JSON.stringify(jobs.map(job => [job.jobId, job.status, job.paused, job.error]));
            if (seen !== null && done !== seen) {
                await reload();
                gmData = null;
                fresh = true;
            }
            seen = done;
            if (mine !== polls || !root.isConnected) return;
        }
        if ((fresh || sig !== shown) && !root.querySelector('.bk-ws-adjust input:active')) {
            draw();
            shown = sig;
        }
        if (active().length || fails) timer = setTimeout(sync, Math.min(15000, 1500 * 2 ** fails), 1);
    }

    async function run(label, task, done) {
        if (busy) return;
        notice = { text: label, error: false };
        busy = true;
        say(label);
        draw();
        try {
            const res = await task();
            const msg = res?.message || done;
            notice = res?.notice ? { text: msg, error: false } : null;
            say(msg);
            await reload();
            gmData = null;
        } catch (error) {
            const msg = errText(error, 'That did not finish. Try again.');
            notice = { text: msg, error: true };
            say(msg);
            draw();
        }
        busy = false;
        await sync();
        if (notice?.error) root.querySelector('.bk-ws-action-error')?.scrollIntoView?.({ block: 'nearest' });
    }

    /** Moves pictures between this person's Library set and their chat expressions. */
    async function shareWithChat(direction) {
        try {
            const { openLibraryCopy } = await import('../../extensions/expressions/library-copy-ui.js');
            const text = await openLibraryCopy({ direction, kind: p.lib.kind, avatar: p.lib.owner, name: p.name, picture: p.thumb });
            if (!text) return;
            notice = { text, error: false };
            say(text);
            await reload();
        } catch (error) {
            notice = { text: errText(error, 'That did not finish. Try again.'), error: true };
            say(notice.text);
        }
        if (root.isConnected) draw();
    }

    const draftBy = roster.qig?.draft;
    const mode = h('select', { class: 'bk-as-select bk-ws-prompt-mode', 'aria-label': 'Prompt' },
        [['direct', 'Direct'], ['auto', 'Automatic draft'], ['review', 'Review draft']].map(([value, text]) => h('option', { value, text, disabled: value !== 'direct' && !draftBy })));
    const share = h('input', { type: 'checkbox', class: 'bk-ws-draft-context' });
    const hasPixaiRef = Boolean(roster.qig?.hasSavedPixaiRef);
    const pixaiRefBox = h('input', { type: 'checkbox', class: 'bk-ws-pixai-ref' });
    const maxGlobalCues = 400;
    const globalCuesInput = h('textarea', {
        class: 'bk-as-textarea bk-ws-global-cues',
        rows: '2',
        placeholder: 'Account-wide cues for all sprites, such as painterly gouache shading or fully clothed...',
        'aria-label': 'Global extra art cues (optional)',
    });
    const globalCuesCount = h('span', { class: 'bk-prose-char-count bk-ws-global-cues-count', 'aria-live': 'polite', text: `0 / ${maxGlobalCues}` });
    const globalCuesStatus = h('p', { class: 'bk-quiet bk-ws-global-cues-status', role: 'status', 'aria-live': 'polite', text: '' });
    const globalCuesSave = h('button', {
        type: 'button',
        class: 'bk-btn bk-btn-small bk-ws-global-cues-save',
        text: 'Save global cues',
    });
    const globalCuesClear = h('button', {
        type: 'button',
        class: 'bk-btn bk-btn-small bk-btn-ghost bk-ws-global-cues-clear',
        text: 'Clear global cues',
    });
    let savedPrefs = null;
    let prefRev = { workshopPromptMode: 'direct', workshopShareAppearance: false, workshopGlobalArtCues: '' };
    let dirtyMode = false;
    let dirtyShare = false;
    let dirtyGlobalCues = false;
    let savingGlobalCues = false;
    let seqMode = 0;
    let seqShare = 0;
    let seqGlobalCues = 0;
    let prefChain = Promise.resolve();
    const syncGlobalCuesUi = (statusText = null) => {
        const raw = String(globalCuesInput.value || '');
        const over = raw.length > maxGlobalCues;
        const trimmed = raw.trim();
        const saved = String(prefRev.workshopGlobalArtCues || '');
        globalCuesCount.textContent = `${raw.length} / ${maxGlobalCues}`;
        globalCuesCount.dataset.bkOverLimit = String(over);
        globalCuesSave.disabled = savingGlobalCues || over || trimmed === saved;
        globalCuesClear.disabled = savingGlobalCues || (!raw && !saved);
        if (over) {
            globalCuesStatus.textContent = `Global extra art cues must be ${maxGlobalCues} characters or fewer. Shorten them before saving.`;
            globalCuesStatus.dataset.bkError = 'true';
        } else if (statusText !== null) {
            globalCuesStatus.textContent = statusText;
            delete globalCuesStatus.dataset.bkError;
        } else if (savingGlobalCues) {
            globalCuesStatus.textContent = 'Saving global extra art cues...';
            delete globalCuesStatus.dataset.bkError;
        } else if (dirtyGlobalCues && trimmed !== saved) {
            globalCuesStatus.textContent = 'Unsaved changes. Save to apply to all sprites.';
            delete globalCuesStatus.dataset.bkError;
        } else {
            globalCuesStatus.textContent = saved ? 'Saved across your account for all sprites.' : '';
            delete globalCuesStatus.dataset.bkError;
        }
    };
    const applyPrefs = snap => {
        if (!snap?.values) return;
        savedPrefs = snap;
        const m = ['direct', 'auto', 'review'].includes(snap.values.workshopPromptMode) ? snap.values.workshopPromptMode : 'direct';
        const sh = snap.values.workshopShareAppearance === true;
        const gc = typeof snap.values.workshopGlobalArtCues === 'string' ? snap.values.workshopGlobalArtCues : '';
        prefRev = { workshopPromptMode: m, workshopShareAppearance: sh, workshopGlobalArtCues: gc };
        if (!dirtyMode) mode.value = draftBy ? m : 'direct';
        if (!dirtyShare) share.checked = sh;
        if (!dirtyGlobalCues) globalCuesInput.value = gc;
        syncGlobalCuesUi();
    };
    const loadPrefs = () => (typeof api?.settings === 'function' ? api.settings().then(snap => { applyPrefs(snap); return snap; }).catch(() => null) : Promise.resolve(null));
    const savePref = patch => {
        if (typeof api?.putSettings !== 'function') return;
        const mSeq = patch.workshopPromptMode !== undefined ? ++seqMode : null;
        const sSeq = patch.workshopShareAppearance !== undefined ? ++seqShare : null;
        const gSeq = patch.workshopGlobalArtCues !== undefined ? ++seqGlobalCues : null;
        if (gSeq !== null) {
            savingGlobalCues = true;
            syncGlobalCuesUi();
        }
        prefChain = prefChain.then(async () => {
            if (!savedPrefs) await loadPrefs();
            try {
                const updated = await putSettingsPatch(api, savedPrefs || { revision: 0, values: prefRev }, patch);
                if (updated?.values) {
                    savedPrefs = updated;
                    if (mSeq !== null) { prefRev.workshopPromptMode = updated.values.workshopPromptMode; if (mSeq === seqMode) dirtyMode = false; }
                    if (sSeq !== null) { prefRev.workshopShareAppearance = updated.values.workshopShareAppearance === true; if (sSeq === seqShare) dirtyShare = false; }
                    if (gSeq !== null) {
                        const savedCues = typeof updated.values.workshopGlobalArtCues === 'string' ? updated.values.workshopGlobalArtCues : '';
                        prefRev.workshopGlobalArtCues = savedCues;
                        if (gSeq === seqGlobalCues) {
                            dirtyGlobalCues = false;
                            globalCuesInput.value = savedCues;
                            savingGlobalCues = false;
                            syncGlobalCuesUi(savedCues ? 'Saved global extra art cues.' : 'Cleared global extra art cues.');
                            say(savedCues ? 'Saved global extra art cues.' : 'Cleared global extra art cues.');
                        }
                    }
                }
            } catch (error) {
                const latestM = mSeq !== null && mSeq === seqMode;
                const latestS = sSeq !== null && sSeq === seqShare;
                const latestG = gSeq !== null && gSeq === seqGlobalCues;
                if (latestM) dirtyMode = false;
                if (latestS) dirtyShare = false;
                if (latestG) {
                    savingGlobalCues = false;
                    dirtyGlobalCues = false;
                }
                settingsFailure(error, snap => applyPrefs(snap), say);
                if (error?.code !== 'settings_conflict') {
                    if (latestM) mode.value = draftBy ? prefRev.workshopPromptMode : 'direct';
                    if (latestS) share.checked = prefRev.workshopShareAppearance;
                    if (latestG) {
                        globalCuesInput.value = prefRev.workshopGlobalArtCues;
                        syncGlobalCuesUi(errText(error, 'Global extra art cues could not be saved.'));
                    }
                }
            }
        });
    };
    mode.addEventListener('change', () => { dirtyMode = true; savePref({ workshopPromptMode: mode.value }); });
    share.addEventListener('change', () => { dirtyShare = true; savePref({ workshopShareAppearance: share.checked }); });
    globalCuesInput.addEventListener('input', () => {
        dirtyGlobalCues = globalCuesInput.value.trim() !== String(prefRev.workshopGlobalArtCues || '');
        syncGlobalCuesUi();
    });
    globalCuesSave.addEventListener('click', () => {
        const raw = String(globalCuesInput.value || '');
        if (raw.length > maxGlobalCues) {
            syncGlobalCuesUi();
            return;
        }
        const cleaned = raw.trim();
        dirtyGlobalCues = true;
        savePref({ workshopGlobalArtCues: cleaned });
    });
    globalCuesClear.addEventListener('click', () => {
        globalCuesInput.value = '';
        if (String(prefRev.workshopGlobalArtCues || '')) {
            dirtyGlobalCues = true;
            savePref({ workshopGlobalArtCues: '' });
        } else {
            dirtyGlobalCues = false;
            syncGlobalCuesUi('Cleared global extra art cues.');
        }
    });
    syncGlobalCuesUi();
    void loadPrefs();
    const generate = list => run(mode.value === 'direct' ? 'Queuing sprites...' : 'Drafting prompts...', async () => {
        const base = body({
            expressions: list,
            details: details.value.trim(),
            ...(hasPixaiRef && pixaiRefBox.checked ? { usePixaiRef: true } : {}),
        });
        const send = extra => api.workshopDo('generate', { ...base, ...extra });
        return mode.value === 'direct' ? send() : (await import('./workshop-prompts.js')).draftThenDraw({ api, base, review: mode.value === 'review', context: share.checked, send });
    }, list.length > 1 ? `Queued ${list.length} expressions. You can keep working while they draw.` : 'Queued that expression. You can keep working while it draws.');
    const ask = async (title, text, okButton) => await callGenericPopup(h('div', { class: 'bk-confirm' }, [h('h3', { text: title }), h('p', { text })]),
        POPUP_TYPE.CONFIRM, '', { okButton, cancelButton: 'Cancel' }) === POPUP_RESULT.AFFIRMATIVE;

    // Lists are checked again at click time, so a stale selection only acts on what is still there.
    async function clearFaces(list) {
        const todo = list.filter(f => clearable(f) || drawing(f));
        if (!todo.length) return say('Nothing to clear here.');
        const where = cid ? 'this campaign. Downloaded or built-in art shows in their place where there is some' : `the ${p.lib?.noteName || 'Default'} sprite set in your Library`;
        if (!await ask(`Clear ${many(todo.length, 'picture')} of ${p.name}?`, `This removes them from ${where}. Any drawing still under way for them is dropped. Other people and other sprite sets stay as they are.`, 'Clear')) return;
        await run('Clearing...', async () => {
            const res = await api.workshopDo('clear', body({ expressions: todo }));
            const failed = res?.failed || [];
            picked.clear();
            failed.forEach(f => picked.add(f));
            picking = picking && failed.length > 0;
            return { message: failed.length ? `Cleared ${many(res.cleared?.length || 0, 'picture')}. ${many(failed.length, 'picture')} could not be cleared and stay selected. Try again.` : `Cleared ${many(todo.length, 'picture')} of ${p.name}.` };
        });
    }

    async function redo(list) {
        const todo = list.filter(f => !drawing(f));
        if (!todo.length) return say('Those faces are already drawing.');
        const count = todo.length;
        if (!await ask(`Redraw ${many(todo.length, 'picture')} of ${p.name}?`, `Your image provider may charge for each picture, so this asks for ${many(count, 'new picture')}. Each current picture stays until its new one is ready.`, 'Redraw')) return;
        pickMode(false);
        await generate(todo);
    }
    const picker = fileInput(file => {
        const f = pickFor;
        return readImage(file, say).then(data => data && root.isConnected && run('Uploading your picture...', () => api.workshopDo('upload', body({ expression: f, data, cutout: true })), 'Uploaded your picture.'));
    });
    const pick = () => { pickFor = face; picker.click(); };
    const control = action => run('Updating the queue...', () => api.workshopDo('jobs/control', body({ person: p.key, action })), 'Queue updated.');
    const headOf = f => heads[f?.assetId] || (f?.headH ? { headTop: f.headTop ?? 0, headH: f.headH } : null);
    const frameOf = () => ({ x: p.faces?.[face]?.x ?? 50, y: frames[p.faces?.[face]?.assetId] ?? p.faces?.[face]?.y ?? 50, ...headOf(p.faces?.[face]) });

    function faceBox(url, x) {
        const f = p.faces[face];
        const box = { headTop: 3, headH: 16, ...headOf(f) };
        const pic = h('img', { alt: '', decoding: 'async' });
        const view = h('span', { class: 'bk-ws-headbox-view', 'aria-hidden': 'true' }, [pic]);
        const paint = () => frameFace(pic, { top: box.headTop / 100, h: box.headH / 100, cx: x / 100 }, 100, 0);
        pic.addEventListener('load', paint);
        if (url) setImageSource(pic, url);
        const slider = (key, label, min, max) => {
            const range = h('input', { type: 'range', class: 'bk-as-range', min, max, value: String(box[key]) });
            range.addEventListener('input', () => { box[key] = Number(range.value); heads[f.assetId] = box; paint(); });
            return h('label', { class: 'bk-ws-headbox-row' }, [h('span', { text: label }), range]);
        };
        return h('fieldset', { class: 'bk-ws-headbox' }, [h('legend', { text: 'Frame the face' }), view, slider('headTop', 'Face top', '0', '60'), slider('headH', 'Face height', '4', '60')]);
    }

    async function saveFrame() {
        const f = p.faces?.[face];
        await run('Saving framing...', () => api.assignCampaignAsset(cid, { slot: faceSlot(p.base, face), assetId: f.assetId, focal: frameOf() }), 'Saved framing for this expression.');
    }

    function standPanel(kept) {
        const url = urlOf(face) || urlOf('neutral') || p.thumb || '';
        const { x, y } = frameOf();
        const img = h('img', { class: 'bk-ws-stand-img', alt: `${p.name}, ${faceLabel(face)}`, decoding: 'async', style: `object-position: ${x}% ${y}%` });
        if (url) setImageSource(img, url);
        const children = [h('figure', { class: 'bk-ws-stand' }, [url ? img : avatar(p, 'bk-ws-stand-empty'), h('figcaption', { text: `${faceLabel(face)} · ${stateOf(face)}` })])];
        const row = h('div', { class: 'bk-as-actions' });
        if (canEdit) {
            row.append(
                button(p.faces?.neutral || p.pack?.neutral ? 'Redraw base' : 'Generate base', { variant: 'primary', iconName: 'fa-wand-magic-sparkles', className: 'bk-ws-base', disabled: busy || !qigOk, onclick: () => generate(['neutral']) }),
                button('Upload', { iconName: 'fa-upload', className: 'bk-ws-upload', disabled: busy, onclick: pick }),
            );
        }
        children.push(row, picker);
        const key = face + p.faces?.[face]?.assetId;
        if (kept?.dataset.bkKey === key) {
            kept.querySelector('.bk-as-save-focal').disabled = busy;
            children.push(kept);
        } else if (cid && canEdit && p.faces?.[face]) {
            const range = h('input', { type: 'range', class: 'bk-as-range bk-ws-frame', min: '0', max: '100', value: String(y), 'aria-label': 'Vertical framing percentage' });
            range.addEventListener('input', () => { frames[p.faces[face].assetId] = Number(range.value); root.querySelector('.bk-ws-stand-img').style.objectPosition = `${x}% ${range.value}%`; });
            children.push(h('details', { class: 'bk-ws-adjust', dataset: { bkKey: key } }, [h('summary', { text: 'Adjust frame' }), range, faceBox(url, x),
                button('Save framing', { iconName: 'fa-check', className: 'bk-as-save-focal', disabled: busy, onclick: saveFrame })]));
        }
        return h('div', { class: 'bk-ws-stand-col' }, children);
    }

    function tile(f) {
        const state = stateOf(f);
        const url = urlOf(f);
        const img = h('img', { alt: '', loading: 'lazy', decoding: 'async' });
        if (url) fitFace(img, url, { x: frameMetaOf(f)?.x, ...headOf(frameMetaOf(f)) }, 55, 12);
        const pic = h('span', { class: 'bk-ws-face-pic', 'aria-hidden': 'true' }, [url ? img : icon('fa-image')]);
        return h('button', {
            type: 'button',
            class: 'bk-ws-face',
            dataset: { bkFace: f, bkState: state.toLowerCase() },
            'aria-pressed': String(picking ? picked.has(f) : face === f),
            'aria-label': `${faceLabel(f)}, ${state}`,
            onclick: () => { if (!picking) face = f; else if (!picked.delete(f)) picked.add(f); draw(); },
        }, [pic, h('span', { class: 'bk-ws-face-name', text: faceLabel(f) }), picking && picked.has(f)
            ? h('span', { class: 'bk-ws-face-state' }, [icon('fa-circle-check'), ' Selected'])
            : h('span', { class: 'bk-ws-face-state', text: state })]);
    }

    function queuePanel() {
        const live = active();
        const failed = jobs.filter(job => job.status === 'failed');
        if (!live.length && !failed.length) return null;
        const paused = live.some(job => job.groupId) && live.every(job => job.paused || !job.groupId);
        const doneCount = jobs.filter(job => job.status === 'done').length;
        const row = h('div', { class: 'bk-as-actions' });
        if (live.length) {
            row.append(
                live.some(job => job.groupId) ? button(paused ? 'Resume' : 'Pause', { iconName: paused ? 'fa-play' : 'fa-pause', className: 'bk-ws-pause', disabled: busy, onclick: () => control(paused ? 'resume' : 'pause') }) : '',
                button('Cancel', { iconName: 'fa-xmark', className: 'bk-ws-cancel', disabled: busy, onclick: () => control('cancel') }),
            );
        }
        const retry = failed.filter(job => job.groupId).length;
        if (retry) row.append(button(`Retry failed (${retry})`, { iconName: 'fa-rotate-right', className: 'bk-ws-retry', disabled: busy || !qigOk, onclick: () => control('retry') }));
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
        if (!cid || p.base !== 'gm' || !canEdit) return null;
        const host = h('div', { class: 'bk-as-gm-outfit', dataset: { bkOutfitSource: 'classic' } });
        const fill = () => {
            const pd = gmData?.packDefaults || {};
            const app = pd.gmAppearance || {};
            const saved = pd.savedGmOutfits || [];
            const matchOn = pd.matchGmOutfitToGenre !== false;
            const setChoice = (patch, ok) => run('Updating GM outfit...', async () => {
                await patchTable(api, cid, gmData, patch);
            }, ok);
            host.dataset.bkOutfitSource = app.source || 'classic';
            const check = h('input', { type: 'checkbox', id: 'bk-as-match-gm-outfit', checked: matchOn, disabled: busy });
            check.addEventListener('change', () => setChoice({ matchGmOutfitToGenre: check.checked }, check.checked ? 'GM outfit matching turned on.' : 'GM outfit matching turned off.'));
            const row = h('div', { class: 'bk-as-actions' }, [
                button('Generate genre outfit', { variant: 'primary', iconName: 'fa-wand-magic-sparkles', className: 'bk-as-gm-outfit-gen', disabled: busy || !qigOk, onclick: () => run('Queuing genre outfit...', () => api.generateCampaignAsset(cid, {
                    purpose: 'gm-outfit', slot: 'gm:neutral', expression: 'neutral', genre: pd.wardrobeGenre, referenceSource: gmData?.qig?.supportsEdit ? 'gm' : null,
                    subject: details.value.trim(), cutout: true, autoAssign: false, applyOutfit: true, backgroundJob: true,
                }), 'Queued genre outfit generation in the background.') }),
            ]);
            if (app.packOutfit === 'download') row.append(button('Download genre pack', { iconName: 'fa-images', onclick: () => artPacks(app.chapter || pd.sceneBgChapter) }));
            if (app.packOutfit === 'ready' && app.source !== 'pack-genre') row.append(button('Use downloaded outfit', { onclick: () => setChoice({ gmOutfitChoice: { source: 'pack' }, matchGmOutfitToGenre: true }, 'Switched to the downloaded genre outfit.') }));
            if (saved.length && app.source !== 'saved') row.append(button('Use saved outfit', { onclick: () => setChoice({ gmOutfitChoice: { source: 'saved', groupId: saved[0].groupId }, matchGmOutfitToGenre: true }, 'Switched to the saved genre outfit.') }));
            if (!pd.customWorld) row.append(button(pd.ownLook ? 'Use the style pack look' : 'Switch to my world\'s look', { className: 'bk-as-own-look', disabled: busy, onclick: () => setChoice({ ownLook: !pd.ownLook }, pd.ownLook ? 'Back to the style pack look.' : 'Classic Game Master and a neutral stage. Nothing was deleted.') }));
            if (app.hasManualGm && app.overrideManualGm) row.append(button('Restore my GM art', { onclick: () => setChoice({ gmOutfitChoice: { source: 'manual' } }, 'Restored your manual GM artwork.') }));
            append(clear(host), [
                h('div', { class: 'bk-as-status-head' }, [h('strong', { text: 'Outfit' }), h('span', { class: 'bk-badge', text: OUTFITS[app.source] || 'Classic outfit' })]),
                h('label', { class: 'bk-as-check' }, [check, h('span', { text: 'Match GM outfit to genre' })]),
                app.needsChapterDownload ? h('p', { class: 'bk-ws-quiet', text: 'Classic outfit shown until this genre art pack is downloaded.' }) : null,
                row,
            ]);
        };
        if (gmData) fill();
        else api.campaignAssets(cid).then(data => { gmData = data; fill(); }, () => {});
        return host;
    }

    function setPanel() {
        const notes = row.notes || [];
        const onStage = row.base === 'pc';
        if (!notes.length || (row.base && !onStage) || (onStage && !canEdit)) return null;
        const value = onStage ? row.spriteSet?.noteId || '' : noteId;
        const select = h('select', { class: 'bk-as-select bk-ws-set-select', 'aria-label': 'Sprite set', disabled: busy },
            [h('option', { value: '', text: 'Default', selected: !value }), ...notes.map(note => h('option', { value: note.id, text: note.name, selected: note.id === value, 'data-i18n-ignore': 'true' }))]);
        select.addEventListener('change', () => {
            picking = false;
            picked.clear();
            if (!onStage) {
                noteId = select.value;
                p = noteView(row, noteId);
                seen = null;
                draw();
                return void sync();
            }
            const spriteChoice = select.value ? { mode: 'note', noteId: select.value } : { mode: 'default' };
            void run('Switching sprite set...', () => api.workshopDo('library', body({ action: 'use', spriteChoice })), 'Switched sprite set.');
        });
        const label = onStage ? row.spriteSet?.label : notes.find(note => note.id === noteId)?.name;
        return h('div', { class: 'bk-ws-set' }, [
            h('label', { class: 'bk-as-field' }, [h('span', { class: 'bk-as-field-head', text: 'Sprite set' }), select]),
            value ? h('p', { class: 'bk-ws-quiet', text: `Using ${label || 'Scenario Note'} sprites. Missing faces use Default.` }) : null,
        ]);
    }

    function draw() {
        const kept = root.querySelector('.bk-ws-adjust[open]');
        const old = [...root.children];
        const live = active();
        const todo = missing();
        const has = clearable(face);
        const all = faces.filter(f => clearable(f) || drawing(f));
        const sel = [...picked];
        const libraryRow = h('div', { class: 'bk-as-actions bk-ws-library' });
        if (cid && canEdit && p.libraryCount) libraryRow.append(button('Use this set', { iconName: 'fa-box-open', className: 'bk-ws-use-set', disabled: busy, onclick: () => run('Copying your Library set...', () => api.workshopDo('library', body({ action: 'use', ...(row.spriteSet ? { spriteChoice: row.spriteSet.mode === 'auto' ? { mode: 'auto' } : row.spriteSet.noteId ? { mode: 'note', noteId: row.spriteSet.noteId } : { mode: 'default' } } : {}) })), 'Copied your Library set into this campaign.') }));
        if (cid && canEdit && p.have && p.lib && !p.autoSave) libraryRow.append(button('Save to Library', { iconName: 'fa-bookmark', className: 'bk-ws-save-lib', disabled: busy, onclick: () => run('Saving to your Library...', () => api.workshopDo('library', body({ action: 'save' })), 'Saved to your Library for future campaigns.') }));
        const canShare = ['character', 'persona'].includes(p.lib?.kind);
        if (canShare) {
            libraryRow.append(
                button('Copy from Character Expressions', { iconName: 'fa-file-import', className: 'bk-ws-copy-in', disabled: busy, onclick: () => shareWithChat('to-library') }),
                button('Copy to Character Expressions', { iconName: 'fa-file-export', className: 'bk-ws-copy-out', disabled: busy, onclick: () => shareWithChat('from-library') }),
            );
        }
        const scopeRow = h('div', { class: 'bk-ws-scope', role: 'group', 'aria-label': 'Batch size' }, [['core', 'Core 6'], ['all', 'All 14']].map(([id, label]) => h('button', {
            type: 'button', class: 'bk-ws-scope-btn', dataset: { bkScope: id }, 'aria-pressed': String(scope === id), onclick: () => { scope = id; draw(); },
        }, [label])));
        const faceRow = canEdit ? h('div', { class: 'bk-as-actions bk-ws-face-actions' }, [
            button(`Generate ${faceLabel(face)} face`, { iconName: 'fa-wand-magic-sparkles', className: 'bk-ws-face-gen', disabled: busy || !qigOk || live.some(job => job.expression === face), onclick: () => generate([face]) }),
            button('Upload', { iconName: 'fa-upload', className: 'bk-ws-face-upload', disabled: busy, onclick: pick }),
            has ? button('Clear', { iconName: 'fa-eraser', className: 'bk-ws-face-clear', disabled: busy, onclick: () => run('Clearing...', () => api.workshopDo('clear', body({ expression: face })), `Cleared ${faceLabel(face)}.`) }) : null,
            own(face) ? button('Export', { iconName: 'fa-file-arrow-down', className: 'bk-ws-face-export', onclick: () => exportArt(api, say, saved([face])) }) : null,
        ]) : null;
        keepFocus(() => append(clear(root), [
            h('div', { class: 'bk-ws-person-head' }, [
                button('All people', { iconName: 'fa-arrow-left', className: 'bk-ws-back', onclick: () => { clearTimeout(timer); back(); } }),
                avatar(p, 'bk-ws-thumb'),
                h('div', { class: 'bk-ws-row-copy' }, [h('h2', { class: 'bk-heading', text: p.name, 'data-i18n-ignore': 'true' }), h('span', { class: 'bk-ws-quiet', text: [sourceOf(p), readiness(p)].filter(Boolean).join(' · ') })]),
            ]),
            notice?.text ? h('p', { class: notice.error ? 'bk-error bk-ws-error bk-ws-action-error' : 'bk-ws-note bk-ws-action-note', role: notice.error ? 'alert' : 'status', text: notice.text }) : null,
            h('div', { class: 'bk-ws-person-grid' }, [
                standPanel(kept),
                h('div', { class: 'bk-ws-faces-col' }, [
                    gmPanel(),
                    setPanel(),
                    sectionTitle('Expressions'),
                    canEdit ? h('div', { class: 'bk-as-actions bk-ws-pick' }, picking ? [
                        h('span', { class: 'bk-ws-quiet bk-ws-pick-count', 'aria-live': 'polite', text: `${sel.length} selected` }),
                        button('Cancel', { iconName: 'fa-xmark', className: 'bk-ws-pick-cancel', onclick: () => pickMode(false) }),
                    ] : [
                        button('Select...', { iconName: 'fa-list-check', className: 'bk-ws-select', disabled: busy, onclick: () => pickMode(true) }),
                        button('Clear all', { iconName: 'fa-eraser', className: 'bk-ws-clear-all', disabled: busy || !all.length, onclick: () => clearFaces(all) }),
                    ]) : null,
                    h('div', { class: 'bk-ws-grid' }, faces.map(tile)),
                    picking ? h('div', { class: 'bk-as-actions bk-ws-pick-bar' }, [
                        button('Clear selected', { iconName: 'fa-eraser', className: 'bk-ws-clear-picked', disabled: busy || !sel.some(f => clearable(f) || drawing(f)), onclick: () => clearFaces(sel) }),
                        button('Redo selected', { iconName: 'fa-rotate-right', className: 'bk-ws-redo-picked', disabled: busy || !qigOk || !sel.some(f => !drawing(f)), onclick: () => redo(sel) }),
                        button('Export selected', { iconName: 'fa-file-zipper', className: 'bk-ws-export-picked', disabled: !sel.some(own), onclick: () => exportArt(api, say, saved(sel.filter(own))) }),
                    ]) : faceRow,
                    canEdit && !picking ? h('div', { class: 'bk-ws-batch' }, [scopeRow,
                        button(`Batch generate expressions (${todo.length})`, { variant: 'primary', iconName: 'fa-layer-group', className: 'bk-ws-batch-go', disabled: busy || !qigOk || !todo.length, onclick: () => generate(todo) })]) : null,
                    queuePanel(),
                    canEdit ? h('label', { class: 'bk-as-field' }, [h('span', { class: 'bk-as-field-head', text: 'Extra art cues (optional)' }), details]) : null,
                    canEdit ? h('div', { class: 'bk-ws-global-cues-card' }, [
                        h('div', { class: 'bk-ws-global-cues-head' }, [
                            h('label', { class: 'bk-as-field-head bk-ws-global-cues-title', for: `bk-ws-global-cues-${p.key}`, text: 'Global extra art cues (optional)' }),
                            globalCuesCount,
                        ]),
                        h('p', { class: 'bk-ws-quiet', text: 'All sprites · Saved across your account for Library and campaign sprites. Does not affect backgrounds or ordinary Quick Image Gen, and stays separate from per-character cues and general image instructions.' }),
                        (() => { globalCuesInput.id = `bk-ws-global-cues-${p.key}`; return globalCuesInput; })(),
                        h('div', { class: 'bk-as-actions bk-ws-global-cues-actions' }, [globalCuesSave, globalCuesClear]),
                        globalCuesStatus,
                    ]) : null,
                    qigOk ? h('label', { class: 'bk-as-field' }, [h('span', { class: 'bk-as-field-head', text: 'Prompt' }), mode,
                        h('span', { class: 'bk-ws-quiet', text: draftBy ? `All sprites · Drafts use ${draftBy}, one Text AI request per batch.` : 'All sprites · Turn on Use separate AI for image prompts in Quick Image Gen to draft.' })]) : null,
                    qigOk && draftBy ? h('label', { class: 'bk-as-check' }, [share, h('span', { text: 'Share appearance notes' })]) : null,
                    qigOk && draftBy ? h('p', { class: 'bk-ws-quiet', text: `All sprites · Ticked, ${draftBy} also gets the appearance notes and chosen Scenario Note this sprite uses. Off: only your cues, the role and the expressions go.` }) : null,
                    qigOk && hasPixaiRef ? h('label', { class: 'bk-as-check' }, [pixaiRefBox, h('span', { text: 'Use saved QIG reference image instead of LoRAs' })]) : null,
                    qigOk && hasPixaiRef ? h('p', { class: 'bk-ws-quiet', text: 'This draw only · Default uses LoRAs and text settings. Ticked sends your saved Quick Image Gen reference picture and omits LoRAs, negative prompt, size and prompt helper.' }) : null,
                    qigOk || !canEdit ? null : h('p', { class: 'bk-ws-note', text: roster.qig?.reason || 'Quick Image Gen is not configured yet. You can still upload pictures.' }),
                    qigOk && !roster.qig.edit ? h('p', { class: 'bk-ws-quiet', text: 'This provider cannot use a reference picture, so each face is drawn from the description alone.' }) : null,
                    libraryRow.childElementCount ? libraryRow : null,
                    canShare && cid ? h('p', { class: 'bk-ws-quiet', text: 'Copying from Character Expressions changes your Library set. Press Use this set to bring it into this campaign.' }) : null,
                ]),
            ]),
        ]));
        keepLoadedImages(old, root, { selector: '.bk-ws-stand-img, [data-bk-fit]' });
        for (const img of root.querySelectorAll('[data-bk-fit]')) if (img.naturalWidth) refit(img);
    }

    draw();
    void sync();
    return root;
}
