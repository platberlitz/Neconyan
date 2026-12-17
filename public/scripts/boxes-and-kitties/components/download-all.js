import { button, h, icon } from '../ui.js';

const ACTIVE = new Set(['running', 'paused']);
const REASONS = Object.freeze({
    network: 'Could not reach GitHub',
    checksum: 'The file did not match its checksum',
    space: 'Not enough free space',
});
const ITEM_STATES = Object.freeze({
    waiting: 'Waiting',
    installed: 'Installed',
    skipped: 'Already installed',
    cancelled: 'Cancelled',
});
const PHASES = Object.freeze({ downloading: 'Downloading', verifying: 'Checking', installing: 'Installing' });

export function formatSize(bytes) {
    const value = Math.max(0, Number(bytes) || 0);
    if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(1)} GB`;
    if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
    if (value >= 1024) return `${Math.round(value / 1024)} KB`;
    return `${value} B`;
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const mb = bytes => (Math.max(0, Number(bytes) || 0) / (1024 * 1024)).toFixed(1);
const reasonText = error => REASONS[error?.reason] || error?.message || 'Something went wrong';

function itemText(item, job) {
    if (item.state === 'failed') return `Failed: ${reasonText(item.error)}`;
    if (item.state === 'active') {
        const current = job.current?.id === item.id ? job.current : null;
        if (current?.phase === 'downloading' && current.bytes) return `Downloading ${Math.floor((current.bytesDone / current.bytes) * 100)}%`;
        return PHASES[current?.phase] || 'Downloading';
    }
    return ITEM_STATES[item.state] || 'Waiting';
}

export function createDownloadAll({ api, onChange } = {}) {
    let catalogue = null;
    let job = null;
    let confirming = false;
    let busy = false;
    let timer = 0;
    let lastState = '';
    let lastDone = -1;
    let destroyed = false;
    let mounted = false;

    const summary = h('p', { class: 'bk-dl-summary', dataset: { bkDlSummary: 'true' } });
    const body = h('div', { class: 'bk-dl-body' });
    const live = h('p', { class: 'bk-quiet bk-dl-live', role: 'status', 'aria-live': 'polite' });
    const element = h('section', { class: 'bk-dl', 'aria-label': 'Download all optional assets', dataset: { bkDownloadAll: 'idle' } }, [
        h('div', { class: 'bk-dl-head' }, [icon('fa-cloud-arrow-down'), summary]),
        body,
        live,
    ]);

    const say = text => { live.textContent = text; };

    async function act(work) {
        if (busy) return;
        busy = true;
        draw();
        try {
            await work();
        } catch (error) {
            if (error?.data?.job) job = error.data.job;
            if (error?.code === 'not_enough_space' && error.data?.disk && catalogue) catalogue = { ...catalogue, disk: error.data.disk };
            say(error?.message || 'That did not work. Try again.');
        } finally {
            busy = false;
            draw();
            schedule();
        }
    }

    async function load() {
        const next = await api.call('GET', '/assets/optional');
        if (destroyed) return;
        catalogue = next;
        job = next?.job || null;
        lastDone = job?.packsDone ?? -1;
        draw();
        schedule();
    }

    async function poll() {
        timer = 0;
        if (destroyed) return;
        if (mounted && !element.isConnected) return destroy();
        try {
            const next = (await api.call('GET', '/assets/download-all'))?.job || null;
            if (destroyed) return;
            const was = job?.state;
            job = next;
            if (was && !ACTIVE.has(next?.state)) {
                await load();
                onChange?.();
                return;
            }
            if (next && next.packsDone !== lastDone) {
                lastDone = next.packsDone;
                onChange?.();
            }
            draw();
        } catch {
            /* the next poll tries again */
        }
        schedule();
    }

    function schedule() {
        if (destroyed || timer || job?.state !== 'running') return;
        timer = setTimeout(poll, document.visibilityState === 'hidden' ? 5000 : 750);
    }

    function control(action) {
        return () => act(async () => {
            job = (await api.call('POST', `/assets/download-all/${action}`, {}))?.job || null;
            if (action === 'dismiss' || action === 'cancel') await load();
        });
    }

    function start() {
        return act(async () => {
            job = (await api.call('POST', '/assets/download-all', {}))?.job || null;
            confirming = false;
            say('Download started.');
        });
    }

    function idleView() {
        const totals = catalogue?.totals || {};
        if (!totals.remainingPacks) return [];
        if (!confirming) {
            return [button('Download all optional assets', {
                variant: 'primary',
                iconName: 'fa-download',
                className: 'bk-dl-start',
                disabled: busy,
                onclick: () => {
                    confirming = true;
                    draw();
                    element.querySelector('.bk-dl-go')?.focus();
                },
            })];
        }
        const disk = catalogue.disk || {};
        const enough = disk.enough !== false;
        const need = `Needed: about ${formatSize(disk.neededBytes)}.`;
        const diskLine = disk.freeBytes == null
            ? need
            : [enough ? '' : 'Not enough free space.', `Free space: ${formatSize(disk.freeBytes)}.`, need].filter(Boolean).join(' ');
        return [h('div', { class: 'bk-dl-confirm', role: 'group', 'aria-labelledby': 'bk-dl-confirm-title' }, [
            h('strong', { id: 'bk-dl-confirm-title', class: 'bk-dl-title', text: 'Download all optional assets' }),
            h('p', { class: 'bk-quiet bk-dl-note', text: `This downloads ${plural(totals.remainingPacks, 'pack')} (${formatSize(totals.remainingBytes)}) from GitHub and stores them in the shared Neconyan cache on this server. Packs you already have are skipped.` }),
            h('p', { class: enough ? 'bk-quiet bk-dl-disk' : 'bk-dl-disk bk-dl-warn', dataset: { bkDlDisk: enough ? 'ok' : 'low' }, text: diskLine }),
            h('div', { class: 'bk-dl-actions' }, [
                button('Start download', { variant: 'primary', iconName: 'fa-download', className: 'bk-dl-go', disabled: busy || !enough, onclick: start }),
                button('Cancel', {
                    variant: 'menu',
                    className: 'bk-dl-back',
                    onclick: () => {
                        confirming = false;
                        draw();
                    },
                }),
            ]),
        ])];
    }

    function itemList(items) {
        if (!items.length) return null;
        return h('details', { class: 'bk-dl-details' }, [
            h('summary', { class: 'bk-dl-toggle', text: 'Each pack' }),
            h('ul', { class: 'bk-dl-items' }, items.map(item => h('li', { class: 'bk-dl-item', dataset: { bkDlItem: item.id, bkDlState: item.state } }, [
                h('span', { class: 'bk-dl-item-title', text: item.title }),
                h('span', { class: 'bk-quiet bk-dl-item-state', text: itemText(item, job) }),
            ]))),
        ]);
    }

    function activeView() {
        const paused = job.state === 'paused';
        const current = job.current;
        let currentText = 'Getting ready';
        if (paused) currentText = 'Paused. Resume to carry on where it stopped.';
        else if (current?.phase === 'downloading') currentText = `Downloading ${current.title} · ${mb(current.bytesDone)} of ${mb(current.bytes)} MB`;
        else if (current) currentText = `${PHASES[current.phase] || 'Working on'} ${current.title}`;
        return [h('div', { class: 'bk-dl-progress', role: 'group', 'aria-label': 'Download progress' }, [
            h('progress', { class: 'bk-dl-bar', max: String(Math.max(1, job.bytesTotal || 1)), value: String(Math.min(job.bytesDone || 0, job.bytesTotal || 0)), 'aria-label': 'Download progress' }),
            h('p', { class: 'bk-dl-count', dataset: { bkDlCount: 'true' }, text: `${job.packsDone} of ${job.packsTotal} packs · ${mb(job.bytesDone)} of ${mb(job.bytesTotal)} MB` }),
            h('p', { class: 'bk-quiet bk-dl-current', dataset: { bkDlCurrent: 'true' }, text: currentText }),
            h('div', { class: 'bk-dl-actions' }, [
                paused
                    ? button('Resume', { variant: 'primary', iconName: 'fa-play', className: 'bk-dl-resume', disabled: busy, onclick: control('resume') })
                    : button('Pause', { variant: 'menu', iconName: 'fa-pause', className: 'bk-dl-pause', disabled: busy, onclick: control('pause') }),
                button('Cancel', { variant: 'menu', iconName: 'fa-xmark', className: 'bk-dl-cancel', disabled: busy, onclick: control('cancel') }),
            ]),
            itemList(job.items || []),
        ])];
    }

    function finishedView() {
        const items = job.items || [];
        const kept = items.filter(item => item.state === 'installed' || item.state === 'skipped').length;
        const failed = items.filter(item => item.state === 'failed');
        let text = 'All optional packs are installed.';
        if (job.state === 'cancelled') text = `Download cancelled. Packs installed and kept: ${kept}.`;
        else if (failed.length) text = `${kept} of ${items.length} packs installed. ${failed.length} failed.`;
        return [h('div', { class: 'bk-dl-done', role: 'group', 'aria-label': 'Download result' }, [
            h('p', { class: failed.length ? 'bk-dl-result bk-dl-warn' : 'bk-dl-result', dataset: { bkDlResult: job.state }, text }),
            failed.length ? h('ul', { class: 'bk-dl-items' }, failed.map(item => h('li', { class: 'bk-dl-item', dataset: { bkDlItem: item.id, bkDlState: 'failed' } }, [
                h('span', { class: 'bk-dl-item-title', text: item.title }),
                h('span', { class: 'bk-quiet bk-dl-item-state', text: reasonText(item.error) }),
            ]))) : null,
            h('div', { class: 'bk-dl-actions' }, [
                failed.length ? button(`Retry failed (${failed.length})`, { variant: 'primary', iconName: 'fa-rotate-right', className: 'bk-dl-retry', disabled: busy, onclick: control('retry-failed') }) : null,
                button('Dismiss', { variant: 'menu', className: 'bk-dl-dismiss', disabled: busy, onclick: control('dismiss') }),
            ]),
        ])];
    }

    function draw() {
        if (!catalogue) {
            summary.textContent = 'Checking optional packs...';
            body.replaceChildren();
            return;
        }
        const totals = catalogue.totals || {};
        const state = job?.state || 'idle';
        summary.textContent = ACTIVE.has(state)
            ? (state === 'paused' ? 'Download paused.' : 'Downloading optional packs...')
            : totals.remainingPacks
                ? `${plural(totals.remainingPacks, 'pack')} not installed · ${formatSize(totals.remainingBytes)} to download`
                : `All optional packs are installed · ${formatSize(totals.installedBytes)} on disk`;
        element.dataset.bkDownloadAll = state;
        if (state !== lastState) {
            if (state === 'paused') say('Download paused.');
            else if (state === 'done' && lastState) say('All optional packs are installed.');
            else if (state === 'failed') say('Some packs failed. You can retry them.');
            else if (state === 'cancelled') say('Download cancelled.');
            lastState = state;
        }
        const open = element.querySelector('.bk-dl-details')?.open;
        let view = idleView();
        if (ACTIVE.has(state)) view = activeView();
        else if (job) view = finishedView();
        body.replaceChildren(...view.filter(Boolean));
        if (open) {
            const details = element.querySelector('.bk-dl-details');
            if (details) details.open = true;
        }
    }

    function destroy() {
        destroyed = true;
        if (timer) clearTimeout(timer);
        timer = 0;
    }

    draw();
    void load().catch(error => {
        summary.textContent = error?.message || 'Could not check optional packs.';
    });
    queueMicrotask(() => {
        mounted = true;
    });

    return Object.freeze({
        element,
        refresh: () => load().catch(() => {}),
        catalogue: () => catalogue,
        confirm: () => {
            confirming = true;
            draw();
        },
        destroy,
    });
}
