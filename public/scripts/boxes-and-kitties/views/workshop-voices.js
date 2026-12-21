import { browserVoices, previewVoice, refreshVoices } from '../audio/voice.js';
import { button, h, sectionTitle } from '../ui.js';

const HOUSE = [['gm:beau', 'Beau'], ['gm:bella', 'Bella'], ['gm:mecha-kris', 'Mecha-Kris'], ['narrator', 'Narrator'], ['pc', 'Persona']];
const slug = id => String(id || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '').slice(0, 64);
const field = (label, control, note) => h('label', { class: 'bk-as-field' }, [h('span', { class: 'bk-as-field-head', text: label }), control, note && h('span', { class: 'bk-ws-quiet', text: note })]);
const pole = (label, value, type = 'text', placeholder) => h('input', { type, class: 'text_pole bk-ws-search', autocomplete: 'off', value, placeholder, 'aria-label': label });
const select = (label, options, value) => h('select', { class: 'bk-as-select', 'aria-label': label, 'data-i18n-ignore': 'true' },
    options.map(([id, name]) => h('option', { value: id, selected: id === value, text: name })));

export async function renderWorkshopVoices({ campaignId = '', api, say = () => {} }) {
    const call = (method, path, body) => api.audio(method, path, body);
    const q = encodeURIComponent(campaignId);
    let data = await call('GET', '/voices' + (campaignId && `?campaign=${q}`));
    const view = campaignId && await api.campaign(campaignId).catch(() => null);
    const list = (items, prefix) => (items || []).slice(0, 24).map(m => [prefix + slug(m.id), m.name]);
    const people = [...HOUSE, ...list(view?.state?.party?.active, 'party:'), ...list(view?.state?.npcs, 'npc:')].filter(([key, name]) => !key.endsWith(':') && name);
    const root = h('section', { class: 'bk-ws-group bk-au-body bk-voices', 'aria-label': 'Voices' });

    async function save(body, scope) {
        try {
            if (scope) data.campaign = (await call('PUT', `/campaigns/${q}/voices`, { revision: data.campaign?.revision ?? 0, ...body })).campaign;
            else data = { ...await call('PUT', '/voices', body), campaign: data.campaign };
            say(body.key ? 'Saved on the server. The key is never shown again.' : body.key === '' ? 'Key removed.' : 'Saved.');
            refreshVoices().catch(() => {});
        } catch (error) {
            say(error.message || 'Could not save that.');
        }
        await draw();
    }

    async function draw() {
        const active = data.active?.provider || '';
        const service = data.providers.find(p => p.id === active);
        const server = service?.route === 'server';
        let voices = [];
        let note = server ? 'Lines are read on the server and kept in a small cache.' : 'Runs on this device. Nothing is sent to a voice service.';
        try {
            voices = !service ? [] : server ? service.ready ? (await call('GET', `/voices/${active}/list`)).voices : [] : (await browserVoices(active)).map(id => ({ id, name: id }));
        } catch (error) {
            note = error.message || 'Could not list the voices.';
        }
        const pickService = select('Voice service', [['', 'Choose a voice service'], ...data.providers.map(p => [p.id, p.label])], active);
        pickService.onchange = () => void save({ provider: pickService.value });
        const parts = [sectionTitle('Voice service'), field('Service', pickService, service && note)];
        if (server) {
            const key = pole('API key', '', 'password', service.hasKey ? 'Paste a new key to replace it' : 'Paste your key');
            const custom = service.id === 'custom' && [pole('Address', service.url, 'url', 'https://example.com/v1/audio/speech'), pole('Model', service.model), pole('Voice names, separated by commas', service.voices.join(', '))];
            for (const input of custom || []) parts.push(field(input.getAttribute('aria-label'), input));
            parts.push(field('API key', key, service.hasKey && 'A key is saved. It is never shown again.'), h('div', { class: 'bk-as-actions' }, [
                button(custom ? 'Save' : 'Save key', {
                    iconName: 'fa-key',
                    onclick: () => {
                        const body = custom ? { custom: { url: custom[0].value.trim(), model: custom[1].value.trim(), voices: custom[2].value.split(',').map(v => v.trim()).filter(Boolean) } } : {};
                        if (key.value.trim()) Object.assign(body, { key: key.value.trim(), keyFor: active });
                        Object.keys(body).length ? save(body) : say('Paste a key first.');
                    },
                }),
                service.hasKey && button('Remove key', { iconName: 'fa-trash-can', onclick: () => save({ key: '', keyFor: active }) }),
            ]));
        }
        parts.push(sectionTitle('Who speaks with which voice'), h('div', { class: 'bk-voice-rows' }, people.map(([speaker, name]) => {
            const scope = campaignId && /^(pc|party:|npc:)/.test(speaker);
            const entry = (scope ? data.campaign : data.account)?.entries?.[speaker];
            const pick = select(`Voice for ${name}`, [['', 'Automatic'], ...voices.map(v => [v.id, v.name])], entry?.provider === active ? entry.voiceId : '');
            pick.disabled = !active;
            pick.onchange = () => save({ entries: { [speaker]: pick.value ? { provider: active, voiceId: pick.value, name: pick.selectedOptions[0].text } : null } }, scope);
            return h('div', { class: 'bk-voice-row', dataset: { bkVoiceSpeaker: speaker } }, [
                h('span', { class: 'bk-voice-name', text: name, 'data-i18n-ignore': 'true' }),
                pick,
                button('Test voice', {
                    iconName: 'fa-play',
                    disabled: !active,
                    onclick: () => previewVoice({ provider: active, voiceId: pick.value, speakerKey: speaker, text: data.sample, campaignId }).catch(error => say(error.message)),
                }),
            ]);
        })), h('div', { class: 'bk-as-actions' }, [button('Clear voice cache', {
            iconName: 'fa-broom',
            onclick: () => call('DELETE', '/voice/cache').then(() => say('Voice cache cleared.'), () => say('Could not clear the cache.')),
        })]));
        root.replaceChildren(...parts);
    }

    await draw();
    return root;
}
