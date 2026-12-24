import { getCurrentLocale, localizeMessage, t, translate } from '../../i18n.js';
import { formatInterfaceCount, formatLocaleSlots } from '../../localization-format.js';
import { Popup } from '../../popup.js';
import { escapeHtml } from '../../utils.js';
import { shownError } from '../../shown-error.js';
import { getStandardExpressionSpritePrompt } from './sprite-prompts.js';
import { controlDrawJobs, drawSprites, listDrawJobs } from './sprite-draw-client.js';
import { getSpriteBatchScope, isLiveSpriteJob, missingInScope, nextPollDelay, queueSummary, SPRITE_POLL_MAX, tileState } from './sprite-workshop.js';

const TAB_STORAGE_KEY = 'nn-expressions-tab';
const BASE_LABEL = 'neutral';
const CUE_LIMIT = 400;
const REQUEST_LIMIT = 64;
const byId = id => document.getElementById(id);
const stem = fileName => String(fileName || '').replace(/\.[^/.]+$/, '');

const counted = (family, count, ...others) => formatInterfaceCount(family, count, { translate, getCurrentLocale }, ...others);

function stateText(state) {
    switch (state) {
        case 'ready': return t`Ready`;
        case 'queued': return translate('Queued', 'scoped.expressions.queued');
        case 'paused': return t`Paused`;
        case 'drawing': return translate('Drawing', 'scoped.expressions.drawing');
        case 'saving': return t`Saving`;
        case 'failed': return t`Failed`;
        default: return translate('Missing', 'scoped.expressions.missing');
    }
}

function setText(element, text) {
    if (element && element.textContent !== text) element.textContent = text;
}

/** Moves focus and selection along a row of tabs. */
function bindTabKeys(row, selector) {
    row.addEventListener('keydown', event => {
        const tabs = [...row.querySelectorAll(selector)];
        const index = tabs.indexOf(event.target.closest(selector));
        if (index < 0) return;
        const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        const tab = tabs[(next + tabs.length) % tabs.length];
        tab.focus();
        tab.click();
    });
}

/**
 * Builds the queue request for a set of faces.
 * @param {object} settings Saved expression settings
 * @param {string} folder
 * @param {{ characterName: string, promptContext: object }} target
 * @param {{ label: string, spriteName?: string }[]} faces
 * @param {boolean} replace
 * @param {boolean} [usePixaiReference]
 */
export function buildDrawRequest(settings, folder, target, faces, replace, usePixaiReference = false) {
    const context = target.promptContext;
    const named = faces.filter(face => face.spriteName);
    return {
        name: folder,
        labels: [...new Set(faces.map(face => face.label))],
        ...(named.length ? { targets: named.map(({ label, spriteName }) => ({ label, spriteName })) } : {}),
        context: {
            characterName: String(context.characterName || target.characterName || '').slice(0, 120),
            characterCard: String(context.characterCard || '').slice(0, 2400),
        },
        options: {
            framing: context.framing,
            background: context.background,
            pose: context.pose,
            promptTemplate: String(settings.agentSpritePrompt || '').slice(0, 8000),
            removeBackground: !!settings.agentSpriteRemoveBackground,
            matting: !!settings.agentSpriteMatting,
            upscale: Number(settings.agentSpriteUpscale) || 0,
        },
        cues: String(settings.spriteCues?.[folder] || '').slice(0, CUE_LIMIT),
        globalCues: String(settings.spriteGlobalCues || '').slice(0, CUE_LIMIT),
        replace,
        usePixaiReference,
    };
}

/** Queues one face and waits for it. Used while chatting, where nobody is watching the page. */
export async function drawAndWait(request, { check = () => {} } = {}) {
    const { jobs } = await drawSprites(request);
    const id = jobs[0]?.jobId;
    let delay;
    let misses = 0;
    while (id) {
        delay = nextPollDelay(delay, false);
        await new Promise(resolve => setTimeout(resolve, delay));
        check();
        const result = await listDrawJobs(request.name).catch(error => {
            if (++misses >= 5) throw error;
            return null;
        });
        if (!result) continue;
        misses = 0;
        const job = result.jobs.find(item => item.jobId === id);
        if (!job || !isLiveSpriteJob(job)) return job?.status === 'done' || job?.status === 'superseded';
    }
    return false;
}

/**
 * The Sprites tab: who is shown, the base picture, the faces, the batch and its queue.
 * @param {object} host Callbacks into the expressions extension
 */
export function createSpriteWorkshop(host) {
    const settings = () => host.settings();
    let view = { folder: '', labels: [], sprites: [], name: '', kind: '', picture: '' };
    let jobs = [];
    let qig = null;
    let selected = '';
    let picking = null;
    let notice = '';
    let poseChanged = false;
    let sending = false;
    let timer = null;
    let delay;
    let pollController = null;
    let peopleRevision = 0;
    let onScreen = false;
    const peopleSprites = new Map();

    const tiles = () => [...document.querySelectorAll('#image_list .expression_list_item')];
    const tileKey = tile => `${tile.dataset.expression}/${tile.dataset.filename || ''}`;
    const describe = tile => ({ label: tile.dataset.expression, fileName: tile.dataset.filename, missing: tile.dataset.expressionType === 'failure' });
    const selectedTile = () => tiles().find(tile => tileKey(tile) === selected);
    const filesFor = label => view.sprites.find(sprite => sprite.label === label)?.files ?? [];
    const baseFile = () => {
        const files = filesFor(BASE_LABEL);
        return files.find(file => stem(file.fileName) === BASE_LABEL) ?? files[0];
    };
    const canDraw = () => !!view.folder && !sending && qig?.available !== false;

    function showTab(name, save = true) {
        const buttons = [...document.querySelectorAll('[data-expression-tab]')];
        const active = buttons.find(button => button.dataset.expressionTab === name) ?? buttons[0];
        if (!active) return;
        for (const button of buttons) {
            const on = button === active;
            button.setAttribute('aria-selected', String(on));
            button.tabIndex = on ? 0 : -1;
            byId(button.getAttribute('aria-controls')).hidden = !on;
        }
        if (save) localStorage.setItem(TAB_STORAGE_KEY, active.dataset.expressionTab);
    }

    async function renderPeople() {
        const row = byId('expression_people');
        if (!row) return;
        const revision = ++peopleRevision;
        const people = host.getPeople();
        const existing = new Map([...row.children].map(chip => [chip.dataset.person, chip]));
        const chips = people.map(person => {
            const chip = existing.get(person.key) ?? document.createElement('button');
            if (!chip.dataset.person) {
                chip.type = 'button';
                chip.className = 'expression_person_chip';
                chip.setAttribute('role', 'tab');
                chip.dataset.person = person.key;
                const face = document.createElement('span');
                face.className = 'expression_person_picture';
                face.setAttribute('aria-hidden', 'true');
                const text = document.createElement('span');
                text.className = 'expression_person_chip_text';
                const name = document.createElement('strong');
                name.setAttribute('data-i18n-ignore', '');
                text.append(name, document.createElement('small'));
                chip.append(face, text);
            }
            chip.setAttribute('aria-selected', String(person.selected));
            chip.setAttribute('aria-controls', 'open_chat_expressions');
            chip.tabIndex = person.selected ? 0 : -1;
            setText(chip.querySelector('strong'), person.name);
            return chip;
        });
        if (chips.length && !people.some(person => person.selected)) chips[0].tabIndex = 0;
        if (chips.length !== row.children.length || chips.some((chip, index) => row.children[index] !== chip)) row.replaceChildren(...chips);
        await Promise.all(people.map(async (person, index) => {
            let sprites = person.folder === view.folder ? view.sprites : peopleSprites.get(person.folder);
            if (!sprites) {
                sprites = await host.loadSprites(person.folder).catch(() => null);
                if (sprites) peopleSprites.set(person.folder, sprites);
            }
            if (revision !== peopleRevision) return;
            const ready = (sprites ?? []).filter(sprite => sprite.files?.length);
            const total = new Set([...view.labels, ...ready.map(sprite => sprite.label)]).size;
            setText(chips[index].querySelector('small'), sprites && total ? formatLocaleSlots(translate('${0} · ${1} of ${2}', 'scoped.expressions.group_progress'), person.kind, ready.length, total) : person.kind);
            const files = ready.find(sprite => sprite.label === BASE_LABEL)?.files ?? ready[0]?.files;
            renderFace(chips[index].querySelector('.expression_person_picture'), files?.[0]?.imageSrc || person.picture, person.name);
        }));
    }

    function renderFace(host, src, name) {
        if (!host) return;
        const image = host.querySelector('img');
        if (src) {
            if (image?.getAttribute('src') === src) return;
            const next = document.createElement('img');
            next.alt = '';
            next.decoding = 'async';
            next.src = src;
            host.replaceChildren(next);
        } else {
            host.setAttribute('data-i18n-ignore', '');
            host.textContent = [...String(name || '?').replace(/^You: /, '')][0]?.toUpperCase() ?? '?';
        }
    }

    function renderPerson() {
        setText(byId('expression_person_name'), view.name);
        setText(byId('expression_person_kind'), view.kind);
        renderFace(byId('expression_person_picture'), (baseFile() ?? view.sprites[0]?.files?.[0])?.imageSrc || view.picture, view.name);
    }

    function renderTiles() {
        const all = tiles();
        if (all.length && !selectedTile()) {
            const first = all.find(tile => tile.dataset.expression === BASE_LABEL) ?? all[0];
            // A drawn face takes the place of its empty tile, so follow the label before giving up.
            const label = selected.split('/')[0];
            selected = tileKey(all.find(tile => tile.dataset.expression === label) ?? first);
        }
        if (picking) for (const key of picking) if (!all.some(tile => tileKey(tile) === key)) picking.delete(key);
        for (const tile of all) {
            const key = tileKey(tile);
            const state = tileState(describe(tile), jobs);
            const chosen = picking ? picking.has(key) : key === selected;
            const text = picking && chosen ? t`Selected` : stateText(state);
            const name = stem(tile.dataset.filename) || tile.dataset.expression;
            tile.dataset.state = state;
            tile.setAttribute('aria-pressed', String(chosen));
            tile.setAttribute('aria-label', `${name}, ${text}`);
            tile.setAttribute('data-i18n-ignore', '');
            setText(tile.querySelector('.expression_list_state'), text);
        }
    }

    function renderStand() {
        const tile = selectedTile();
        const stand = byId('expression_stand_picture');
        if (!stand) return;
        const src = tile?.querySelector('.expression_list_image')?.getAttribute('src');
        const image = stand.querySelector('img');
        if (src) {
            if (image?.getAttribute('src') !== src) {
                const next = document.createElement('img');
                next.alt = tile.dataset.expression;
                next.decoding = 'async';
                next.src = src;
                stand.replaceChildren(next);
            }
        } else if (image || !stand.firstElementChild) {
            const icon = document.createElement('i');
            icon.className = 'fa-regular fa-image';
            icon.setAttribute('aria-hidden', 'true');
            stand.replaceChildren(icon);
        }
        const caption = byId('expression_stand_caption');
        caption.setAttribute('data-i18n-ignore', '');
        setText(caption, tile ? t`${tile.dataset.expression} · ${stateText(tile.dataset.state)}` : '');

        const base = baseFile();
        const generate = byId('expression_base_generate');
        setText(generate.querySelector('span'), base ? translate('Redraw base', 'scoped.expressions.redraw_base') : t`Generate base`);
        const baseLive = isLive(BASE_LABEL, base?.fileName);
        generate.disabled = !canDraw() || baseLive;
        byId('expression_base_upload').disabled = !view.folder || baseLive;
    }

    function isLive(label, fileName) {
        const state = tileState({ label, fileName, missing: !fileName }, jobs);
        return ['queued', 'paused', 'drawing', 'saving'].includes(state);
    }

    function renderActions() {
        const tile = selectedTile();
        const panel = byId('expression_face_actions');
        const selection = byId('expression_selection_actions');
        panel.hidden = !!picking || !tile;
        selection.hidden = !picking;
        const toggle = byId('expression_select');
        toggle.setAttribute('aria-pressed', String(!!picking));
        setText(toggle.querySelector('span'), picking ? t`Cancel` : t`Select...`);
        if (picking) {
            const chosen = tiles().filter(item => picking.has(tileKey(item)));
            setText(byId('expression_selection_count'), t`${chosen.length} selected`);
            byId('expression_selection_redo').disabled = !canDraw() || !chosen.length;
            byId('expression_selection_delete').disabled = !chosen.some(item => !describe(item).missing);
            return;
        }
        if (!tile) return;
        const { label, fileName, missing } = describe(tile);
        const state = tile.dataset.state;
        const live = isLive(label, missing ? '' : fileName);
        const name = missing ? label : stem(fileName);
        setText(byId('expression_face_selected'), formatLocaleSlots(translate('Selected: ${0} · ${1}', 'scoped.expressions.selected_line'), name, stateText(state)));
        const generate = byId('expression_face_generate');
        setText(generate.querySelector('span'), missing ? t`Generate ${name} face` : t`Redraw ${name} face`);
        generate.disabled = !canDraw() || live;
        const another = byId('expression_face_another');
        another.hidden = missing || !settings().allowMultiple;
        another.disabled = !canDraw();
        byId('expression_face_upload').disabled = live;
        byId('expression_face_show').disabled = false;
        const remove = byId('expression_face_delete');
        remove.disabled = missing || live;
        const failed = state === 'failed' ? jobs.findLast(job => job.status === 'failed' && (job.spriteName || job.label) === name)?.error : '';
        let note = '';
        if (live) note = t`This face is in the drawing queue. Its buttons return when it is finished.`;
        else if (qig?.available === false) note = t`Quick Image Gen is not set up yet. You can still upload pictures.`;
        else if (failed) note = localizeMessage(failed);
        else if (qig && !qig.edit && label !== BASE_LABEL) note = t`This provider cannot use a reference picture, so each face is drawn from the description alone.`;
        else if (label !== BASE_LABEL && !baseFile()) note = t`No base yet, so this face is drawn from the description alone. Generate the base first for a matching set.`;
        const noteElement = byId('expression_face_note');
        setText(noteElement, note);
        noteElement.hidden = !note;
    }

    const canUseReference = () => !!qig?.edit && (!qig.pixai || byId('expression_pixai_reference').checked);

    function renderBatch() {
        const scope = getSpriteBatchScope(settings().spriteBatchScope);
        for (const button of document.querySelectorAll('#expression_batch_scope [data-value]')) {
            button.setAttribute('aria-pressed', String(button.dataset.value === scope));
            setText(button, button.dataset.value === 'core' ? translate('Core 6', 'scoped.expressions.core_six') : formatLocaleSlots(translate('All ${0}', 'scoped.expressions.all_count'), view.labels.length));
        }
        const missing = missingInScope(view.labels, view.sprites, jobs, scope);
        const sheet = host.isSheetMode() && missing.length > 1;
        const button = byId('expressions_generate_missing_sprites');
        button.dataset.missing = String(missing.length);
        button.disabled = !canDraw() || !missing.length || (sheet && host.isBusy());
        setText(button.querySelector('span'), sheet ? t`Batch generate as one sheet (${missing.length})` : t`Batch generate expressions (${missing.length})`);
        let note = t`Each face is one picture from Quick Image Gen. They keep drawing if you leave this page.`;
        if (qig?.available === false) note = t`Quick Image Gen is not set up yet. You can still upload pictures.`;
        else if (!missing.length) note = missingInScope(view.labels, view.sprites, [], scope).length ? t`Every missing picture here is already in the queue.` : t`Nothing is missing here.`;
        else if (sheet) note = t`Keep this page open until the sheet is finished.`;
        else if (qig && !qig.edit) note = t`This provider cannot use a reference picture, so each face is drawn from the description alone.`;
        setText(byId('expression_batch_note'), note);
        byId('expression_denoise_note').hidden = !(qig?.edit && qig.provider === 'local' && settings().spritePoseVariety === 'lively');
        for (const id of ['expression_pixai_reference_row', 'expression_pixai_reference_hint']) byId(id).hidden = !(qig?.edit && qig.pixai);
        byId('expression_steady_note').hidden = !(poseChanged && settings().spritePoseVariety === 'lively' && view.sprites.length);
    }

    function renderQueue() {
        const summary = queueSummary(jobs);
        const browserRun = host.isBusy() && !summary.live;
        byId('expression_queue').hidden = !summary.visible && !browserRun;
        let status = '';
        if (browserRun) status = t`Working on your pictures. Keep this page open.`;
        else if (summary.live) status = summary.paused ? t`Paused: ${summary.done} of ${summary.total} ready.` : t`Drawing: ${summary.done} of ${summary.total} ready.`;
        else if (summary.failed) status = counted('sprites_failed', summary.failed);
        setText(byId('expression_queue_status'), status);
        const error = byId('expression_queue_error');
        setText(error, summary.error ? localizeMessage(summary.error) : '');
        error.hidden = !summary.error;
        const note = byId('expression_queue_note');
        setText(note, summary.live ? notice : '');
        note.hidden = !note.textContent;
        const pause = byId('expression_queue_pause');
        const resume = !summary.canPause && summary.canResume;
        pause.hidden = !summary.canPause && !summary.canResume;
        pause.dataset.action = resume ? 'resume' : 'pause';
        setText(pause.querySelector('span'), resume ? t`Resume` : t`Pause`);
        pause.querySelector('i').className = `fa-solid ${resume ? 'fa-play' : 'fa-pause'}`;
        setText(byId('expressions_stop_sprite_generation').querySelector('span'), summary.live || browserRun ? t`Cancel` : t`Dismiss`);
        const retry = byId('expression_queue_retry');
        retry.hidden = !summary.failed;
        setText(retry.querySelector('span'), t`Retry failed (${summary.failed})`);
    }

    function renderOptions() {
        const { agentSpriteFraming, agentSpritePrompt, spritePoseVariety } = settings();
        for (const button of document.querySelectorAll('#expression_framing [data-value]')) button.setAttribute('aria-pressed', String(button.dataset.value === agentSpriteFraming));
        for (const button of document.querySelectorAll('#expression_pose [data-value]')) button.setAttribute('aria-pressed', String(button.dataset.value === spritePoseVariety));
        byId('expressions_agent_sprite_pose').value = spritePoseVariety;
        const lively = spritePoseVariety === 'lively';
        setText(byId('expression_pose_hint'), !lively ? t`Same straight-on pose in every picture; only the face changes.`
            : agentSpritePrompt ? t`Your own prompt is used as written. If it asks for a front view, Lively poses will be weaker.`
                : t`Each mood gets its own pose and head angle.`);
        const note = byId('expression_pose_note');
        setText(note, poseChanged ? t`Applies to pictures drawn from now on.` : '');
        note.hidden = !poseChanged;
    }

    function renderCueCounts() {
        for (const id of ['expression_cues', 'expression_global_cues']) setText(byId(`${id}_count`), `${byId(id).value.length} / ${CUE_LIMIT}`);
    }

    function render() {
        if (!byId('expression_queue')) return;
        renderPerson();
        renderTiles();
        renderStand();
        renderActions();
        renderBatch();
        renderQueue();
    }

    function acceptJobs(result) {
        const before = new Map(jobs.map(job => [job.jobId, job]));
        jobs = result.jobs ?? [];
        qig = result.qig ?? qig;
        const now = new Map(jobs.map(job => [job.jobId, job]));
        const changed = jobs.length !== before.size || jobs.some(job => before.get(job.jobId)?.status !== job.status || before.get(job.jobId)?.paused !== job.paused);
        const fileFor = job => filesFor(job.label).some(file => stem(file.fileName) === job.spriteName);
        // A job that finished while the page was closed may already have left the list.
        const finished = [...before.values()].some(job => isLiveSpriteJob(job) && !isLiveSpriteJob(now.get(job.jobId)))
            || jobs.some(job => job.status === 'done' && !before.has(job.jobId) && (job.replace || !fileFor(job)));
        return { changed, finished };
    }

    async function poll() {
        clearTimeout(timer);
        pollController?.abort();
        const folder = view.folder;
        if (!folder) return;
        const controller = pollController = new AbortController();
        let changed = false;
        try {
            const result = await listDrawJobs(folder, controller.signal);
            if (controller.signal.aborted || folder !== view.folder) return;
            const outcome = acceptJobs(result);
            changed = outcome.changed;
            render();
            if (outcome.finished) await host.refresh(folder);
        } catch (error) {
            if (controller.signal.aborted) return;
            console.warn('[Expressions] Could not read the drawing queue:', error);
        }
        if (controller.signal.aborted || folder !== view.folder) return;
        const live = jobs.filter(isLiveSpriteJob);
        // Pictures still have to reach the open chat after this page closes, so keep a slow check running.
        if (!live.length || (!onScreen && live.every(job => job.paused))) return;
        delay = onScreen ? nextPollDelay(delay, changed) : SPRITE_POLL_MAX;
        timer = setTimeout(poll, delay);
    }

    function pollSoon() {
        delay = undefined;
        void poll();
    }

    async function draw(faces, { replace = false } = {}) {
        const folder = view.folder;
        if (!folder || !faces.length || sending) return false;
        sending = true;
        render();
        try {
            const result = await drawSprites(buildDrawRequest(settings(), folder, host.getTarget(folder), faces.slice(0, REQUEST_LIMIT), replace,
                canUseReference() && !!qig.pixai));
            if (folder === view.folder) {
                const ids = new Set(result.jobs.map(job => job.jobId));
                jobs = [...jobs.filter(job => !ids.has(job.jobId)), ...result.jobs];
                notice = counted('sprites_queued', result.jobs.length);
            }
            return true;
        } catch (error) {
            toastr.error(shownError(error), t`Sprite Generation`);
            return false;
        } finally {
            sending = false;
            render();
            pollSoon();
        }
    }

    const confirmRedraw = count => Popup.show.confirm(
        counted('sprites_redraw', count, escapeHtml(view.name)),
        t`Your image provider may charge for each picture. The current picture stays until the new one is ready.`,
    );

    async function drawFace(label, fileName) {
        const folder = view.folder;
        if (fileName && !await confirmRedraw(1)) return;
        if (folder !== view.folder) return;
        await draw([{ label, spriteName: stem(fileName) || label }], { replace: !!fileName });
    }

    async function drawBatch() {
        const missing = missingInScope(view.labels, view.sprites, jobs, settings().spriteBatchScope);
        if (!missing.length) return;
        if (host.isSheetMode() && missing.length > 1) {
            if (await Popup.show.confirm(t`Draw one sheet with ${missing.length} faces?`, t`Your image provider may charge for each picture.`)) await host.runSheet(missing, view.folder);
            return;
        }
        await draw(missing.map(label => ({ label })));
    }

    async function redoSelected() {
        const folder = view.folder;
        const chosen = tiles().filter(tile => picking?.has(tileKey(tile))).map(describe);
        const faces = chosen.filter(face => !isLive(face.label, face.missing ? '' : face.fileName))
            .map(face => ({ label: face.label, spriteName: face.missing ? face.label : stem(face.fileName) }));
        if (!faces.length || !await confirmRedraw(faces.length) || folder !== view.folder) return;
        if (await draw(faces, { replace: true })) setPicking(false);
    }

    async function deleteSelected() {
        const folder = view.folder;
        const chosen = tiles().filter(tile => picking?.has(tileKey(tile))).map(describe).filter(face => !face.missing);
        if (!chosen.length) return;
        const confirmed = await Popup.show.confirm(
            counted('sprites_delete', chosen.length, escapeHtml(view.name)),
            t`Deleted pictures cannot be brought back.`,
        );
        if (!confirmed || folder !== view.folder) return;
        setPicking(false);
        await host.deleteFaces(folder, chosen);
    }

    async function control(action) {
        const folder = view.folder;
        try {
            const result = await controlDrawJobs({ name: folder, action });
            if (folder !== view.folder) return;
            acceptJobs(result);
            if (action === 'cancel') notice = '';
            render();
            pollSoon();
        } catch (error) {
            toastr.error(shownError(error), t`Sprite Generation`);
        }
    }

    function setPicking(on) {
        picking = on ? new Set() : null;
        render();
    }

    function setPose(value) {
        if (settings().spritePoseVariety === value) return;
        settings().spritePoseVariety = value;
        poseChanged = true;
        host.save();
        if (!settings().agentSpritePrompt) byId('expressions_agent_sprite_prompt').value = getStandardExpressionSpritePrompt(value);
        renderOptions();
        renderBatch();
    }

    function bind() {
        const on = (id, type, handler) => byId(id).addEventListener(type, handler);
        const choice = (id, handler) => on(id, 'click', event => {
            const button = event.target.closest('[data-value]');
            if (button) handler(button.dataset.value);
        });
        const tabRow = document.querySelector('.expression_tabs');
        tabRow.addEventListener('click', event => {
            const tab = event.target.closest('[data-expression-tab]');
            if (tab) showTab(tab.dataset.expressionTab);
        });
        bindTabKeys(tabRow, '[data-expression-tab]');
        showTab(localStorage.getItem(TAB_STORAGE_KEY), false);

        const people = byId('expression_people');
        people.addEventListener('click', event => {
            const key = event.target.closest('[data-person]')?.dataset.person;
            const person = host.getPeople().find(item => item.key === key);
            if (person && !person.selected) void host.selectPerson(person);
        });
        bindTabKeys(people, '[data-person]');

        on('image_list', 'click', event => {
            const tile = event.target.closest('.expression_list_item');
            if (!tile) return;
            const key = tileKey(tile);
            if (!picking) selected = key;
            else if (!picking.delete(key)) picking.add(key);
            render();
        });
        on('expression_base_generate', 'click', () => drawFace(BASE_LABEL, baseFile()?.fileName));
        on('expression_base_upload', 'click', () => host.upload(BASE_LABEL, baseFile()?.fileName));
        choice('expression_framing', value => {
            const select = byId('expressions_agent_sprite_framing');
            select.value = value;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        on('expressions_agent_sprite_framing', 'change', () => renderOptions());
        choice('expression_pose', setPose);
        on('expressions_agent_sprite_pose', 'change', event => setPose(event.target.value));
        on('expressions_agent_sprite_prompt', 'input', () => renderOptions());
        on('expressions_agent_sprite_generation_mode', 'change', () => renderBatch());
        on('expressions_allow_multiple', 'input', () => renderActions());

        const withFace = handler => () => {
            const tile = selectedTile();
            if (tile) return handler(describe(tile), tile);
        };
        on('expression_face_generate', 'click', withFace(face => drawFace(face.label, face.missing ? '' : face.fileName)));
        on('expression_face_another', 'click', withFace(face => draw([{ label: face.label, spriteName: host.nextSpriteName(face.label, view.folder) }])));
        on('expression_face_upload', 'click', withFace(face => host.upload(face.label, face.missing ? null : face.fileName)));
        on('expression_face_show', 'click', withFace((face, tile) => host.showInChat(tile)));
        on('expression_face_delete', 'click', withFace(face => host.deleteFace(face.label, face.fileName)));

        on('expression_pixai_reference', 'change', () => render());
        on('expression_select', 'click', () => setPicking(!picking));
        on('expression_selection_redo', 'click', redoSelected);
        on('expression_selection_delete', 'click', deleteSelected);
        choice('expression_batch_scope', value => {
            settings().spriteBatchScope = getSpriteBatchScope(value);
            host.save();
            renderBatch();
        });
        on('expressions_generate_missing_sprites', 'click', drawBatch);
        on('expression_queue_pause', 'click', event => control(event.currentTarget.dataset.action));
        on('expression_queue_retry', 'click', () => control('retry'));
        on('expressions_stop_sprite_generation', 'click', async () => {
            if (host.isBusy()) await host.stopBrowserRun();
            if (jobs.length) await control('cancel');
        });

        on('expression_cues', 'input', event => {
            if (!view.folder) return;
            const cues = settings().spriteCues ??= {};
            const value = event.target.value.slice(0, CUE_LIMIT);
            if (value.trim()) cues[view.folder] = value;
            else delete cues[view.folder];
            host.save();
            renderCueCounts();
        });
        byId('expression_global_cues').value = settings().spriteGlobalCues || '';
        on('expression_global_cues', 'input', event => {
            settings().spriteGlobalCues = event.target.value.slice(0, CUE_LIMIT);
            host.save();
            renderCueCounts();
        });
        renderOptions();
        renderCueCounts();
        render();

        new IntersectionObserver(entries => {
            const shown = entries.at(-1).isIntersecting;
            if (shown === onScreen) return;
            onScreen = shown;
            if (shown) pollSoon();
        }).observe(document.querySelector('.expression_tabs').parentElement);
    }

    return {
        bind,
        showTab,
        renderPeople,
        /** Called after the tiles on the page were rebuilt. */
        drawn(next) {
            const moved = next.folder !== view.folder;
            view = next;
            peopleSprites.delete(next.folder);
            if (moved) {
                jobs = [];
                selected = '';
                picking = null;
                notice = '';
                const cues = byId('expression_cues');
                if (cues) cues.value = settings().spriteCues?.[next.folder] || '';
                renderCueCounts();
            }
            render();
            void renderPeople();
            if (moved) pollSoon();
        },
        busyChanged() {
            if (!byId('expression_queue')) return;
            renderBatch();
            renderQueue();
        },
    };
}
