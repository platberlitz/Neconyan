import { button, clear, h, sectionTitle } from '../ui.js';

const ACTIVE = new Set(['queued', 'running']);
const STATE = { queued: 'Waiting to start', running: 'Making your sound', ready: 'Ready to hear', failed: 'Could not make it', cancelled: 'Stopped' };
const KINDS = { music: 'Music', sfx: 'Sound effect' };
const errOf = (error, fallback) => String(error?.message || '').trim() || fallback;

function field(label, control, note = '') {
    return h('label', { class: 'bk-as-field' }, [h('span', { class: 'bk-as-field-head', text: label }), control, note ? h('span', { class: 'bk-ws-quiet', text: note }) : null]);
}

export function renderAudioAi({ api, say = () => {}, player, slotList, assign, kept }) {
    const call = (method, path, body) => api.audio(method, path, body);
    let providers = [];
    let chosen = '';
    let kind = 'sfx';
    let job = null;
    let fails = 0;
    let timer = 0;
    let draft = { description: '', seconds: '', loop: false };
    const form = h('section', { class: 'bk-ws-group bk-au-body', 'aria-label': 'Make a sound with AI' });
    const status = h('div', { class: 'bk-au-body', 'aria-live': 'polite' });
    const root = h('div', { class: 'bk-au-body' }, [form, status]);
    const provider = () => providers.find(p => p.id === chosen) || providers[0];

    function drawForm() {
        clear(form);
        const p = provider();
        if (!p) return form.append(h('p', { class: 'bk-ws-quiet', text: 'No AI sound services are available on this server.' }));
        if (!p.kinds.includes(kind)) kind = p.kinds[0];
        const select = h('select', { class: 'bk-as-select', 'aria-label': 'AI service', 'data-i18n-ignore': 'true' }, providers.map(item => h('option', { value: item.id, selected: item.id === p.id, text: item.label })));
        select.addEventListener('change', () => { chosen = select.value; drawForm(); });
        const key = h('input', { type: 'password', class: 'text_pole bk-ws-search', autocomplete: 'off', placeholder: p.hasKey ? 'Paste a new key to replace it' : 'Paste your key', 'aria-label': 'API key' });
        const url = p.needsUrl ? h('input', { type: 'url', class: 'text_pole bk-ws-search', value: p.url || '', placeholder: 'https://example.com/make-sound', 'aria-label': 'Service address' }) : null;
        const saveKey = async remove => {
            const body = remove ? { key: '' } : { ...(key.value.trim() ? { key: key.value.trim() } : {}), ...(url ? { url: url.value.trim() } : {}) };
            if (!Object.keys(body).length) return say('Paste a key first.');
            try {
                providers = (await call('PUT', `/audio/providers/${p.id}/key`, body)).providers;
                say(remove ? 'Key removed.' : 'Saved on the server. The key is never shown again.');
                drawForm();
            } catch (error) {
                say(errOf(error, 'Could not save that.'));
            }
        };
        const text = h('textarea', { class: 'bk-as-textarea', maxlength: String(p.limits?.promptMax || 600), placeholder: 'A wooden door creaks open in a quiet stone hall', 'aria-label': 'Describe the sound' });
        text.value = draft.description;
        text.addEventListener('input', () => { draft.description = text.value; });
        const seconds = h('input', { type: 'number', class: 'text_pole bk-ws-search', min: String(p.limits.minSeconds), max: String(p.limits.maxSeconds), step: '0.5', value: draft.seconds || (kind === 'music' ? '30' : '3'), 'aria-label': 'Length in seconds' });
        seconds.addEventListener('input', () => { draft.seconds = seconds.value; });
        const loop = h('input', { type: 'checkbox', checked: draft.loop });
        loop.addEventListener('change', () => { draft.loop = loop.checked; });
        const kinds = h('div', { class: 'bk-ws-scope', role: 'group', 'aria-label': 'Kind of sound' }, p.kinds.map(id => h('button', {
            type: 'button', class: 'bk-ws-scope-btn', 'aria-pressed': String(kind === id), text: KINDS[id], onclick: () => { kind = id; draft.seconds = ''; drawForm(); },
        })));
        const busy = ACTIVE.has(job?.state);
        form.append(...[
            sectionTitle('Make a sound with AI'),
            h('p', { class: 'bk-ws-quiet', text: 'Your key stays on the server. Sounds you make wait here for a day until you keep or discard them.' }),
            field('Service', select),
            p.notice ? h('p', { class: 'bk-ws-note', text: p.notice }) : null,
            url ? field('Service address', url) : null,
            field('Key', key, p.hasKey ? 'A key is saved.' : p.needsUrl ? 'Optional for your own service.' : 'No key saved yet.'),
            h('div', { class: 'bk-as-actions' }, [button('Save key', { iconName: 'fa-key', onclick: () => void saveKey(false) }), p.hasKey ? button('Remove key', { onclick: () => void saveKey(true) }) : null]),
            p.kinds.length > 1 ? kinds : null,
            field('Describe it', text),
            field('Length in seconds', seconds, `From ${p.limits.minSeconds} to ${p.limits.maxSeconds} seconds.`),
            h('label', { class: 'bk-as-check' }, [loop, h('span', { text: 'Make it loop' })]),
            h('div', { class: 'bk-as-actions' }, [button(busy ? 'Making it...' : 'Make sound', { variant: 'primary', iconName: 'fa-wand-magic-sparkles', disabled: busy, onclick: () => void make() })]),
        ].filter(Boolean));
    }

    async function make(from = null) {
        const p = provider();
        const body = from
            ? { provider: from.provider, kind: from.kind, description: from.description, seconds: from.seconds, loop: from.loop }
            : { provider: p.id, kind, description: draft.description.trim(), seconds: Number(draft.seconds || (kind === 'music' ? 30 : 3)), loop: draft.loop };
        if (!body.description) return say('Describe the sound first.');
        try {
            if (job && !ACTIVE.has(job.state)) await call('POST', `/audio/jobs/${job.id}/discard`).catch(() => {});
            job = (await call('POST', '/audio/generate', body)).job;
            say('Started. This can take a minute.');
            fails = 0;
            drawStatus();
            drawForm();
            schedule();
        } catch (error) {
            say(errOf(error, 'Could not start that.'));
        }
    }

    async function act(verb, body = {}) {
        try {
            const result = await call('POST', `/audio/jobs/${job.id}/${verb}`, body);
            return result || {};
        } catch (error) {
            say(errOf(error, 'That did not work. Try again.'));
            return null;
        }
    }

    function drawStatus() {
        clear(status);
        if (!job) return;
        const card = h('div', { class: 'bk-as-card', dataset: { bkJob: job.state } }, [
            h('div', { class: 'bk-as-card-meta' }, [
                h('strong', { text: STATE[job.state] || job.state }),
                h('span', { class: 'bk-ws-quiet', text: job.description, 'data-i18n-ignore': 'true' }),
                h('span', { class: 'bk-ws-quiet', text: [job.providerLabel, KINDS[job.kind]].join(' · '), 'data-i18n-ignore': 'true' }),
            ]),
        ]);
        const actions = h('div', { class: 'bk-as-card-actions' });
        if (ACTIVE.has(job.state)) {
            if (Number.isFinite(job.progress)) card.append(h('p', { class: 'bk-ws-quiet', text: `About ${Math.round(job.progress * 100)}% done.` }));
            actions.append(button('Stop', { iconName: 'fa-stop', onclick: async () => { if (await act('cancel')) { job.state = 'cancelled'; drawStatus(); drawForm(); } } }));
        } else if (job.state === 'ready') {
            const name = h('input', { type: 'text', class: 'text_pole bk-ws-search', maxlength: '80', value: String(job.description || '').slice(0, 80), 'aria-label': 'Name in your Library' });
            const target = h('select', { class: 'bk-as-select', 'aria-label': 'Use it for' }, [
                h('option', { value: '', text: 'Just keep it in my Library' }),
                ...slotList(job.kind).map(slot => h('option', { value: slot.key, text: slot.label })),
            ]);
            const keep = async () => {
                const done = job;
                const result = await act('keep', { name: name.value.trim() || done.description.slice(0, 80) });
                if (!result?.item) return;
                kept?.(result);
                job = null;
                if (target.value) await assign(done.kind, target.value, { type: 'library', id: result.item.id });
                say(target.value ? 'Kept in your Library and set for every campaign.' : 'Kept in your Library.');
                drawStatus();
                drawForm();
            };
            card.append(field('Name', name), field('Use it for', target));
            actions.append(player.button(job.previewUrl, job.description), button('Keep in Library', { variant: 'primary', iconName: 'fa-floppy-disk', onclick: () => void keep() }), button('Discard', { onclick: async () => { if (await act('discard')) { job = null; drawStatus(); drawForm(); } } }));
        } else {
            if (job.error) card.append(h('p', { class: 'bk-ws-error', role: 'alert', text: job.error }));
            const old = job;
            actions.append(button('Try again', { iconName: 'fa-rotate-right', onclick: () => void make(old) }), button('Close', { onclick: async () => { if (await act('discard')) { job = null; drawStatus(); } } }));
        }
        card.append(actions);
        status.append(card);
    }

    function schedule() {
        clearTimeout(timer);
        if (!ACTIVE.has(job?.state)) return;
        timer = setTimeout(() => { if (root.isConnected) void poll(); }, Math.min(15000, 1500 * 2 ** fails));
    }

    async function poll() {
        try {
            const { jobs } = await call('GET', '/audio/jobs');
            const before = job?.state;
            job = jobs?.[0] || null;
            fails = 0;
            drawStatus();
            if (before !== job?.state) drawForm();
        } catch {
            fails += 1;
        }
        schedule();
    }

    Promise.all([call('GET', '/audio/providers'), call('GET', '/audio/jobs')]).then(([list, jobs]) => {
        providers = list.providers || [];
        job = jobs.jobs?.[0] || null;
        chosen = job?.provider || providers.find(p => p.hasKey)?.id || '';
        drawForm();
        drawStatus();
        schedule();
    }, error => form.append(h('p', { class: 'bk-ws-note', text: errOf(error, 'Could not load the AI services.') })));
    return root;
}
