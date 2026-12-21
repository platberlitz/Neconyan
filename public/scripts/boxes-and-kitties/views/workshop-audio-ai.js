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
    let jobs = [];
    const drafts = new Map();
    let fails = 0;
    let timer = 0;
    let draft = { description: '', seconds: '', loop: false };
    const form = h('section', { class: 'bk-ws-group bk-au-body', 'aria-label': 'Make a sound with AI' });
    const status = h('div', { class: 'bk-au-body', 'aria-live': 'polite' });
    const root = h('div', { class: 'bk-au-body' }, [form, status]);
    const provider = () => providers.find(p => p.id === chosen) || providers[0];
    const activeJob = () => jobs.find(item => ACTIVE.has(item.state)) || null;
    const draftFor = item => {
        if (!drafts.has(item.id)) drafts.set(item.id, { name: String(item.description || '').slice(0, 80), target: '' });
        return drafts.get(item.id);
    };
    const dropJob = id => { jobs = jobs.filter(item => item.id !== id); drafts.delete(id); };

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
        const busy = Boolean(activeJob());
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
            const created = (await call('POST', '/audio/generate', body)).job;
            if (created) jobs = [created, ...jobs.filter(item => item.id !== created.id)];
            say('Started. This can take a minute.');
            fails = 0;
            drawStatus();
            drawForm();
            schedule();
        } catch (error) {
            say(errOf(error, 'Could not start that.'));
        }
    }

    async function act(targetJob, verb, body = {}) {
        try {
            const result = await call('POST', `/audio/jobs/${targetJob.id}/${verb}`, body);
            return result || {};
        } catch (error) {
            say(errOf(error, 'That did not work. Try again.'));
            return null;
        }
    }

    function renderCard(item) {
        const card = h('div', { class: 'bk-as-card', dataset: { bkJob: item.state, bkJobId: item.id } }, [
            h('div', { class: 'bk-as-card-meta' }, [
                h('strong', { text: STATE[item.state] || item.state }),
                h('span', { class: 'bk-ws-quiet', text: item.description, 'data-i18n-ignore': 'true' }),
                h('span', { class: 'bk-ws-quiet', text: [item.providerLabel, KINDS[item.kind]].join(' · '), 'data-i18n-ignore': 'true' }),
            ]),
        ]);
        const actions = h('div', { class: 'bk-as-card-actions' });
        if (ACTIVE.has(item.state)) {
            if (Number.isFinite(item.progress)) card.append(h('p', { class: 'bk-ws-quiet', text: `About ${Math.round(item.progress * 100)}% done.` }));
            actions.append(button('Stop', { iconName: 'fa-stop', onclick: async () => { if (await act(item, 'cancel')) { item.state = 'cancelled'; drawStatus(); drawForm(); } } }));
        } else if (item.state === 'ready') {
            const savedDraft = draftFor(item);
            const name = h('input', { type: 'text', class: 'text_pole bk-ws-search', maxlength: '80', value: savedDraft.name, 'aria-label': 'Name in your Library' });
            name.addEventListener('input', () => { savedDraft.name = name.value; });
            const target = h('select', { class: 'bk-as-select', 'aria-label': 'Use it for' }, [
                h('option', { value: '', text: 'Just keep it in my Library', selected: !savedDraft.target }),
                ...slotList(item.kind).map(slot => h('option', { value: slot.key, text: slot.label, selected: slot.key === savedDraft.target })),
            ]);
            target.value = savedDraft.target;
            target.addEventListener('change', () => { savedDraft.target = target.value; });
            const keep = async () => {
                const slot = target.value;
                const result = await act(item, 'keep', { name: name.value.trim() || item.description.slice(0, 80) });
                if (!result?.item) return;
                kept?.(result);
                dropJob(item.id);
                let ok = false;
                if (slot) ok = (await assign(item.kind, slot, { type: 'library', id: result.item.id }).catch(() => false)) === true;
                say(!slot ? 'Kept in your Library.' : ok ? 'Kept in your Library and set for every campaign.' : 'Kept in your Library, but could not set it. Assign it from Library.');
                drawStatus();
                drawForm();
            };
            card.append(field('Name', name), field('Use it for', target));
            actions.append(player.button(item.previewUrl, item.description), button('Keep in Library', { variant: 'primary', iconName: 'fa-floppy-disk', onclick: () => void keep() }), button('Discard', { onclick: async () => { if (await act(item, 'discard')) { dropJob(item.id); drawStatus(); drawForm(); } } }));
        } else {
            if (item.error) card.append(h('p', { class: 'bk-ws-error', role: 'alert', text: item.error }));
            actions.append(button('Try again', { iconName: 'fa-rotate-right', onclick: () => void make(item) }), button('Close', { onclick: async () => { if (await act(item, 'discard')) { dropJob(item.id); drawStatus(); drawForm(); } } }));
        }
        card.append(actions);
        return card;
    }

    function drawStatus() {
        clear(status);
        const live = new Set(jobs.map(item => item.id));
        for (const id of drafts.keys()) if (!live.has(id)) drafts.delete(id);
        for (const item of jobs) status.append(renderCard(item));
    }

    function schedule() {
        clearTimeout(timer);
        if (!activeJob()) return;
        timer = setTimeout(() => { if (root.isConnected) void poll(); }, Math.min(15000, 1500 * 2 ** fails));
    }

    async function poll() {
        try {
            const before = activeJob()?.state || '';
            const res = await call('GET', '/audio/jobs');
            jobs = Array.isArray(res?.jobs) ? res.jobs : [];
            fails = 0;
            drawStatus();
            if (before !== (activeJob()?.state || '')) drawForm();
        } catch {
            fails += 1;
        }
        schedule();
    }

    Promise.all([call('GET', '/audio/providers'), call('GET', '/audio/jobs')]).then(([list, listJobs]) => {
        providers = list.providers || [];
        jobs = Array.isArray(listJobs?.jobs) ? listJobs.jobs : [];
        chosen = activeJob()?.provider || jobs[0]?.provider || providers.find(p => p.hasKey)?.id || '';
        drawForm();
        drawStatus();
        schedule();
    }, error => form.append(h('p', { class: 'bk-ws-note', text: errOf(error, 'Could not load the AI services.') })));
    return root;
}
