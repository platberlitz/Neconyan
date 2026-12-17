import { button, clear, h, heading, sectionTitle } from '../ui.js';
import { AUDIO_MOODS, MOOD_TITLES } from '../shared/audio-mood.js';
import { SFX_CUES } from '../shared/audio-slots.js';

const SFX_GROUPS = { interface: 'Interface', choices: 'Choices', dice: 'Dice rolls', story: 'Story', battle: 'Battle' };
const ACCEPT = 'audio/mpeg,audio/mp4,audio/x-m4a,audio/aac,audio/wav,audio/x-wav,audio/ogg,.mp3,.m4a,.wav,.ogg';
const MAX_BYTES = { music: 20 * 1048576, sfx: 2 * 1048576 };
const UNPLAYABLE = 'This file cannot be played on this device.';

export const audioErr = (error, fallback) => String(error?.message || '').trim() || fallback;
const megabytes = bytes => `${(Number(bytes || 0) / 1048576).toFixed(1)} MB`;
const sourceLabel = item => item?.source === 'ai' ? 'AI-made' : 'My audio';
const same = (a, b) => a?.type === b?.type && (a?.id || '') === (b?.id || '');

export function slotList(kind) {
    return kind === 'music'
        ? AUDIO_MOODS.map(key => ({ key, label: MOOD_TITLES[key] || key }))
        : SFX_CUES.map(cue => ({ key: cue.id, label: cue.label, group: cue.group }));
}

// One shared preview player; it stops itself once the Workshop is closed.
function createPreview(say, root) {
    let audio = null;
    let current = null;
    const mark = (btn, on) => {
        btn.setAttribute('aria-pressed', String(on));
        btn.querySelector('i')?.classList.replace(on ? 'fa-play' : 'fa-stop', on ? 'fa-stop' : 'fa-play');
        btn.querySelector('span').textContent = on ? 'Stop' : 'Play';
    };
    const stop = () => {
        audio?.pause();
        if (current) mark(current, false);
        current = null;
    };
    const fail = btn => { if (btn && current === btn) { stop(); say(UNPLAYABLE); } };
    return {
        stop,
        button(url, name) {
            const btn = button('Play', { iconName: 'fa-play', className: 'bk-au-play', 'aria-label': `Play ${name}`, 'aria-pressed': 'false' });
            btn.addEventListener('click', () => {
                if (current === btn) return stop();
                stop();
                audio ||= new Audio();
                audio.onended = stop;
                audio.onerror = () => fail(current);
                audio.ontimeupdate = () => { if (!root.isConnected) stop(); };
                audio.src = url;
                current = btn;
                mark(btn, true);
                audio.play()?.catch?.(error => { if (error?.name !== 'AbortError') fail(btn); });
            });
            return btn;
        },
    };
}

export function renderWorkshopAudio({ campaignId = '', api, say = () => {}, changed = () => {} }) {
    let tab = 'library';
    let open = null;
    let lib = { items: [], usage: {} };
    let data = { account: { revision: 0, music: {}, sfx: {} }, campaign: null };
    let token = 0;
    const call = (method, path, body) => api.audio(method, path, body);
    const ownPath = `/campaigns/${encodeURIComponent(campaignId)}/audio`;
    const tabs = h('div', { class: 'bk-ws-scope', role: 'group', 'aria-label': 'Audio sections' });
    const body = h('div', { class: 'bk-au-body' }, [h('p', { class: 'bk-ws-quiet', text: 'Loading audio...' })]);
    const root = h('section', { class: 'bk-au', 'aria-label': 'Audio' }, [tabs, body]);
    const player = createPreview(say, root);
    const items = kind => lib.items.filter(item => item.kind === kind);
    const byId = id => lib.items.find(item => item.id === id);
    const scopeData = scope => scope === 'campaign' ? data.campaign : data.account;

    async function refresh() {
        const [library, assigned] = await Promise.all([
            call('GET', '/audio/library'),
            call('GET', `/audio/assignments${campaignId ? `?campaign=${encodeURIComponent(campaignId)}` : ''}`),
        ]);
        lib = library;
        data = assigned;
    }

    function renderTabs() {
        clear(tabs);
        const list = [['library', 'Library'], ['account', 'All campaigns'], campaignId && ['campaign', 'This campaign'], ['ai', 'Make with AI'], ['voices', 'Voices'], ['spotify', 'Spotify']].filter(Boolean);
        for (const [id, label] of list) {
            tabs.append(h('button', {
                type: 'button',
                class: 'bk-ws-scope-btn',
                dataset: { bkAudioTab: id },
                'aria-pressed': String(tab === id),
                text: label,
                onclick: () => { tab = id; open = null; renderTabs(); void draw(); },
            }));
        }
    }

    function picker(onFile) {
        const input = h('input', { type: 'file', class: 'bk-as-file-input', accept: ACCEPT, tabindex: '-1', 'aria-hidden': 'true', 'aria-label': 'Choose an audio file' });
        input.addEventListener('change', () => { const file = input.files?.[0]; input.value = ''; if (file) onFile(file); });
        return input;
    }

    async function upload(kind, file, then) {
        if (file.size > MAX_BYTES[kind]) return say(kind === 'music' ? 'Music files can be up to 20 MB.' : 'Sound effects can be up to 2 MB.');
        say('Uploading...');
        try {
            const name = String(file.name || '').replace(/\.[a-z0-9]{1,5}$/i, '');
            const result = await call('PUT', `/audio/library?kind=${kind}&name=${encodeURIComponent(name)}`, file);
            lib = { items: result.items, usage: result.usage };
            say('Added to your Library.');
            if (then) await then(result.item);
            else void draw();
        } catch (error) {
            say(audioErr(error, 'Could not upload that file.'));
        }
    }

    async function save(group, key, next, { scope = tab, resetAll = false, redraw = true } = {}) {
        const own = scope === 'campaign';
        const change = resetAll ? { resetAll: true } : { [group]: { [key]: next } };
        const send = () => call('PUT', own ? ownPath : '/audio/assignments', { revision: scopeData(scope)?.revision ?? 0, ...change });
        try {
            let result;
            try {
                result = await send();
            } catch (error) {
                if (error?.status !== 409) throw error;
                await refresh();
                result = await send();
            }
            if (own) data.campaign = result.campaign;
            else data.account = result.account;
            say(resetAll ? 'This campaign now follows your account sounds.' : 'Saved.');
            changed?.();
            if (redraw) void draw();
            return true;
        } catch (error) {
            say(audioErr(error, 'Could not save that choice.'));
            return false;
        }
    }

    function itemCard(item) {
        const actions = h('div', { class: 'bk-as-card-actions' });
        const idle = () => {
            clear(actions);
            actions.append(player.button(item.url, item.name), button('Rename', { iconName: 'fa-pen', onclick: renaming }), button('Delete', { iconName: 'fa-trash-can', onclick: confirming }));
        };
        const renaming = () => {
            const field = h('input', { type: 'text', class: 'text_pole bk-ws-search', value: item.name, maxlength: '80', 'aria-label': 'New name' });
            const keep = async () => {
                try {
                    const result = await call('PATCH', `/audio/library/${item.id}`, { name: field.value });
                    Object.assign(item, result.item);
                    say('Renamed.');
                    void draw();
                } catch (error) {
                    say(audioErr(error, 'Could not rename it.'));
                }
            };
            clear(actions);
            actions.append(field, button('Save name', { variant: 'primary', onclick: keep }), button('Cancel', { onclick: idle }));
            field.focus();
        };
        const confirming = () => {
            const remove = async () => {
                try {
                    const result = await call('DELETE', `/audio/library/${item.id}`);
                    lib = { items: result.items, usage: result.usage };
                    await refresh().catch(() => {});
                    say('Deleted. Anything that used it plays the default again.');
                    changed?.();
                    void draw();
                } catch (error) {
                    say(audioErr(error, 'Could not delete it.'));
                }
            };
            clear(actions);
            actions.append(h('span', { class: 'bk-ws-quiet', text: 'Delete this sound? Anything that uses it goes back to the default.' }), button('Delete', { variant: 'primary', onclick: remove }), button('Keep', { onclick: idle }));
        };
        idle();
        return h('li', { class: 'bk-as-card', dataset: { bkAudio: item.id } }, [
            h('div', { class: 'bk-as-card-meta' }, [
                h('strong', { text: item.name, 'data-i18n-ignore': 'true' }),
                h('span', { class: 'bk-ws-quiet', text: [sourceLabel(item), megabytes(item.bytes)].join(' · ') }),
            ]),
            actions,
        ]);
    }

    function libraryView() {
        const usage = lib.usage || {};
        let kind = 'music';
        const input = picker(file => void upload(kind, file));
        const choose = next => () => { kind = next; input.click(); };
        const used = `${usage.files || 0} of ${usage.maxFiles || 400} sounds, ${megabytes(usage.bytes)} of ${Math.round((usage.maxBytes || 524288000) / 1048576)} MB used.`;
        return [
            h('p', { class: 'bk-ws-quiet', text: 'Your Library is shared by every campaign on this account. Campaigns point at these files instead of copying them.' }),
            h('p', { class: 'bk-ws-quiet', 'data-bk-usage': 'true', text: used }),
            h('div', { class: 'bk-as-upload-row' }, [
                button('Upload music', { iconName: 'fa-upload', onclick: choose('music') }),
                button('Upload sound effect', { iconName: 'fa-upload', onclick: choose('sfx') }),
                input,
            ]),
            h('p', { class: 'bk-ws-note', text: 'MP3, M4A, WAV or OGG. Music up to 20 MB, sound effects up to 2 MB.' }),
            h('p', { class: 'bk-ws-note', text: 'OGG may not play on older iPhones. MP3 or M4A plays everywhere.' }),
            h('p', { class: 'bk-ws-note', text: 'WAV files are large: 20 MB holds about two minutes of CD-quality stereo.' }),
            ...[['music', 'Music', 'No music yet.'], ['sfx', 'Sound effects', 'No sound effects yet.']].map(([group, label, none]) => h('section', { class: 'bk-ws-group', 'aria-label': label }, [
                sectionTitle(label),
                items(group).length ? h('ul', { class: 'bk-ws-list' }, items(group).map(itemCard)) : h('p', { class: 'bk-ws-quiet', text: none }),
            ])),
        ];
    }

    function current(group, key) {
        const live = value => value && (value.type !== 'library' || byId(value.id)) ? value : null;
        const own = live(scopeData(tab)?.[group]?.[key]);
        if (own) return { value: own, scope: tab === 'campaign' ? 'This campaign' : '' };
        const base = tab === 'campaign' ? live(data.account?.[group]?.[key]) : null;
        return base ? { value: base, scope: 'All campaigns' } : { value: { type: 'default' }, scope: '' };
    }

    function describe(value) {
        if (value.type === 'off') return { badge: 'Off', text: 'Silent' };
        if (value.type === 'spotify') return { badge: 'Spotify', text: value.name || 'Spotify link' };
        const item = value.type === 'library' ? byId(value.id) : null;
        return item ? { badge: sourceLabel(item), text: item.name, item } : { badge: 'Default', text: 'Built-in sound' };
    }

    function slotRow(group, slot) {
        const { value, scope } = current(group, slot.key);
        const shown = describe(value);
        return h('li', {}, [h('button', {
            type: 'button',
            class: 'bk-ws-row',
            dataset: { bkSlot: `${group}:${slot.key}` },
            onclick: () => { open = { ...slot, group }; void draw(); },
        }, [
            h('span', { class: 'bk-ws-row-copy' }, [
                h('strong', { text: slot.label }),
                h('span', { class: 'bk-ws-quiet', text: shown.text, 'data-i18n-ignore': shown.item ? 'true' : null }),
            ]),
            h('span', { class: 'bk-ws-row-meta' }, [h('span', { class: 'bk-badge', text: shown.badge }), scope ? h('span', { class: 'bk-ws-quiet', text: scope }) : null]),
        ])]);
    }

    function slotsView() {
        const own = tab === 'campaign';
        const sfx = slotList('sfx');
        return [
            h('p', { class: 'bk-ws-quiet', text: own ? 'Choices here play only in this campaign and replace your account choices.' : 'Choices here play in every campaign unless a campaign picks its own.' }),
            own ? h('div', { class: 'bk-as-actions' }, [button('Use account sounds everywhere', { iconName: 'fa-rotate-left', onclick: () => void save('music', '', null, { resetAll: true }) })]) : null,
            heading('Music', 2, 'bk-heading bk-ws-scope-head'),
            h('ul', { class: 'bk-ws-list' }, slotList('music').map(slot => slotRow('music', slot))),
            heading('Sound effects', 2, 'bk-heading bk-ws-scope-head'),
            ...Object.entries(SFX_GROUPS).map(([id, label]) => h('section', { class: 'bk-ws-group', 'aria-label': label }, [
                sectionTitle(label),
                h('ul', { class: 'bk-ws-list' }, sfx.filter(slot => slot.group === id).map(slot => slotRow('sfx', slot))),
            ])),
        ];
    }

    function slotView() {
        const { group, key, label } = open;
        const own = tab === 'campaign';
        const chosen = scopeData(tab)?.[group]?.[key] || { type: 'default' };
        const option = (text, note, next, item = null) => h('li', { class: 'bk-au-option' }, [
            h('button', { type: 'button', class: 'bk-ws-row', 'aria-pressed': String(same(chosen, next)), onclick: () => void save(group, key, next) }, [
                h('span', { class: 'bk-ws-row-copy' }, [h('strong', { text, 'data-i18n-ignore': item ? 'true' : null }), h('span', { class: 'bk-ws-quiet', text: note })]),
            ]),
            item ? player.button(item.url, item.name) : null,
        ]);
        const input = picker(file => void upload(group, file, item => save(group, key, { type: 'library', id: item.id })));
        return [
            h('div', { class: 'bk-as-actions' }, [button('All sounds', { iconName: 'fa-arrow-left', onclick: () => { open = null; void draw(); } })]),
            heading(label, 2, 'bk-heading bk-ws-scope-head'),
            h('p', { class: 'bk-ws-quiet', text: own ? 'Used only in this campaign.' : 'Used in every campaign that has not picked its own.' }),
            h('ul', { class: 'bk-ws-list' }, [
                option(own ? 'Same as all campaigns' : 'Default', own ? 'Follow your account choice' : 'The built-in sound', { type: 'default' }),
                option('Off', 'Silence for this moment', { type: 'off' }),
                ...items(group).map(item => option(item.name, sourceLabel(item), { type: 'library', id: item.id }, item)),
            ]),
            items(group).length ? null : h('p', { class: 'bk-ws-quiet', text: 'Nothing in your Library for this yet.' }),
            h('div', { class: 'bk-as-upload-row' }, [button('Upload audio', { iconName: 'fa-upload', onclick: () => input.click() }), input]),
        ];
    }

    async function aiView() {
        const { renderAudioAi } = await import('./workshop-audio-ai.js');
        return renderAudioAi({
            api,
            say,
            player,
            slotList,
            assign: (group, key, next) => save(group, key, next, { scope: 'account', redraw: false }),
            kept: result => { lib = { items: result.items, usage: result.usage }; changed?.(); },
        });
    }

    async function draw() {
        const mine = ++token;
        player.stop();
        try {
            const nodes = tab === 'library' ? libraryView() : tab === 'ai' ? await aiView() : tab === 'voices' ? await (await import('./workshop-voices.js')).renderWorkshopVoices({ campaignId, api, say }) : tab === 'spotify' ? await (await import('./workshop-spotify.js')).renderWorkshopSpotify({ campaignId, api, say, slots: slotList('music'), value: (scope, key) => scopeData(scope)?.music?.[key], assign: (key, next, scope) => save('music', key, next, { scope, redraw: false }) }) : open ? slotView() : slotsView();
            if (mine !== token) return;
            clear(body);
            body.append(...[].concat(nodes).filter(Boolean));
        } catch (error) {
            if (mine === token) clear(body).append(h('p', { class: 'bk-ws-note', text: audioErr(error, 'Could not load this section.') }));
        }
    }

    renderTabs();
    refresh().then(draw, error => { clear(body).append(h('p', { class: 'bk-ws-note', text: audioErr(error, 'Could not load your audio.') })); });
    return root;
}
