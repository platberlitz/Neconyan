import { button, h, heading, sectionTitle } from '../ui.js';
import { SPOTIFY_LINK_HINT, parseSpotifyLink, spotifyOpenUrl } from '../shared/spotify-uri.js';

const CALLBACK = '/api/boxes-and-kitties/spotify/callback';
const DEVICE_KEY = 'neconyan:boxes-and-kitties:audio-device:v1';
const CLIENT_ID = /^[0-9a-f]{32}$/i;
const STATES = {
    'not-configured': 'Add your Spotify Client ID to connect.',
    disconnected: 'Not connected.',
    'no-premium': 'Connected. Without Spotify Premium the Spotify player shows in the Sound sheet instead.',
    'no-device': 'Connected. Open Spotify on a phone, computer or speaker so it shows up here.',
    ready: 'Connected and ready.',
    'rate-limited': 'Spotify is busy. Try again in a moment.',
    offline: 'Spotify cannot be reached right now.',
};

const store = (key, value) => {
    try {
        if (value) localStorage.setItem(key, value);
        else localStorage.removeItem(key);
    } catch { /* private mode keeps the active device */ }
};
const stored = key => {
    try {
        return localStorage.getItem(key) || '';
    } catch {
        return '';
    }
};

/**
 * Workshop Audio > Spotify: your own Spotify app, sign-in and which moods play a Spotify link.
 * Spotify only returns to https addresses or to 127.0.0.1, so plain LAN addresses paste the return address.
 */
export async function renderWorkshopSpotify({ campaignId = '', api, say, slots, value, assign }) {
    const loopback = location.hostname === '127.0.0.1';
    const direct = location.protocol === 'https:' || loopback;
    const origin = direct ? location.origin : `http://127.0.0.1${location.port ? `:${location.port}` : ''}`;
    const redirect = `${origin}${CALLBACK}`;
    const wrap = h('div', { class: 'bk-ws-groups', dataset: { bkSpotifyWorkshop: 'true' } });
    let scope = 'account';
    let settings = null;
    let status = null;

    const failed = (error, fallback) => say(String(error?.message || '').trim() || fallback);

    async function load() {
        const [saved, live] = await Promise.all([api.settings(), api.call('GET', '/spotify/status').catch(() => null)]);
        settings = saved;
        status = live || { configured: Boolean(saved?.values?.audio?.spotifyClientId), connected: false, state: 'offline' };
    }

    async function saveClientId(text) {
        const clientId = text.trim();
        if (clientId && !CLIENT_ID.test(clientId)) return say('A Spotify Client ID is 32 letters and numbers.');
        const send = revision => api.putSettings(revision ?? 0, { audio: { spotifyClientId: clientId } });
        try {
            try {
                settings = await send(settings?.revision);
            } catch (error) {
                const fresh = error?.code === 'settings_conflict' && error.data?.settings;
                if (!fresh) throw error;
                settings = await send(fresh.revision);
            }
            say(clientId ? 'Client ID saved.' : 'Client ID removed.');
            await refresh();
        } catch (error) {
            failed(error, 'Could not save the Client ID.');
        }
    }

    async function refresh() {
        try {
            status = await api.call('GET', '/spotify/status');
        } catch (error) {
            failed(error, 'Could not check Spotify.');
        }
        paint();
    }

    async function connect() {
        const tab = window.open('', '_blank');
        if (tab) tab.opener = null;
        try {
            const { url } = await api.call('POST', '/spotify/auth/start', { origin });
            if (tab) tab.location.href = url;
            else location.assign(url);
            say('Allow access in Spotify, then come back here.');
        } catch (error) {
            tab?.close();
            failed(error, 'Could not start connecting Spotify.');
        }
    }

    async function finish(address) {
        try {
            await api.call('POST', '/spotify/auth/finish', { address: address.trim() });
            say('Spotify is connected.');
            await refresh();
        } catch (error) {
            failed(error, 'Paste the whole address Spotify sent you back to.');
        }
    }

    async function disconnect() {
        try {
            await api.call('POST', '/spotify/disconnect');
            store(DEVICE_KEY, '');
            say('Spotify is disconnected.');
            await refresh();
        } catch (error) {
            failed(error, 'Could not disconnect Spotify.');
        }
    }

    function appSection() {
        const field = h('input', {
            type: 'text',
            id: 'bk-spotify-client',
            class: 'text_pole bk-input',
            maxlength: '32',
            autocomplete: 'off',
            spellcheck: 'false',
            value: settings?.values?.audio?.spotifyClientId || '',
            dataset: { bkSpotifyClient: 'true' },
        });
        const address = h('code', { class: 'bk-spotify-address', text: redirect, 'data-i18n-ignore': 'true', dataset: { bkSpotifyRedirect: 'true' } });
        const copy = () => navigator.clipboard?.writeText(redirect).then(() => say('Copied.'), () => say('Select the address and copy it.'));
        return h('section', { class: 'bk-ws-group', 'aria-label': 'Your Spotify app' }, [
            sectionTitle('Your Spotify app'),
            h('p', { class: 'bk-ws-quiet', text: 'Create an app in the Spotify Developer Dashboard, then paste its Client ID here. Your sign-in stays on this server and is never shown here or put in backups.' }),
            h('label', { class: 'bk-field' }, [h('span', { text: 'Spotify Client ID' }), field]),
            h('div', { class: 'bk-spotify-actions' }, [button('Save Client ID', { variant: 'primary', onclick: () => void saveClientId(field.value) })]),
            h('p', { class: 'bk-ws-quiet', text: 'Add this address under Redirect URIs in your Spotify app.' }),
            h('div', { class: 'bk-spotify-actions' }, [address, button('Copy', { iconName: 'fa-copy', onclick: copy })]),
            location.hostname === 'localhost' ? h('p', { class: 'bk-ws-note', text: 'Open Neconyan at http://127.0.0.1:8000 instead of localhost to connect Spotify.' }) : null,
        ]);
    }

    function accountSection() {
        const state = status?.state || 'offline';
        const children = [
            sectionTitle('Spotify account'),
            h('p', { class: 'bk-ws-quiet', dataset: { bkSpotifyState: state }, text: [status?.displayName, STATES[state] || STATES.offline].filter(Boolean).join(': ') }),
        ];
        if (!status?.configured) return h('section', { class: 'bk-ws-group', 'aria-label': 'Spotify account' }, children);
        if (!status.connected) {
            const pasted = h('input', { type: 'url', class: 'text_pole bk-input', 'aria-label': 'Paste the return address here', placeholder: `${redirect}?code=...` });
            children.push(
                h('div', { class: 'bk-spotify-actions' }, [button('Connect Spotify', { variant: 'primary', iconName: 'fa-link', onclick: () => void connect() })]),
                direct ? null : h('p', { class: 'bk-ws-note', text: 'Spotify only sends you back to https addresses or to 127.0.0.1. After you allow access, copy the whole address of the page Spotify opens, even if it shows an error.' }),
                h('label', { class: 'bk-field' }, [h('span', { text: 'Paste the return address here' }), pasted]),
                h('div', { class: 'bk-spotify-actions' }, [button('Finish connecting', { onclick: () => void finish(pasted.value) })]),
            );
            return h('section', { class: 'bk-ws-group', 'aria-label': 'Spotify account' }, children);
        }
        const chosen = stored(DEVICE_KEY);
        const devices = status.devices || [];
        if (devices.length) {
            children.push(h('p', { class: 'bk-ws-quiet', text: 'Play on' }), h('ul', { class: 'bk-ws-list' }, [
                { id: '', name: 'The device Spotify is using' },
                ...devices,
            ].map(item => h('li', {}, [h('button', {
                type: 'button',
                class: 'bk-ws-row',
                'aria-pressed': String(item.id === chosen || (!item.id && !devices.some(device => device.id === chosen))),
                dataset: { bkSpotifyDevice: item.id || 'active' },
                onclick: () => { store(DEVICE_KEY, item.id); paint(); },
            }, [h('span', { class: 'bk-ws-row-copy' }, [h('strong', { text: item.name, 'data-i18n-ignore': item.id ? 'true' : null }), item.type ? h('span', { class: 'bk-ws-quiet', text: item.type }) : null])])]))));
        }
        children.push(h('div', { class: 'bk-spotify-actions' }, [
            button('Check again', { iconName: 'fa-rotate', onclick: () => void refresh() }),
            h('a', { class: 'menu_button bk-button', href: 'https://open.spotify.com', target: '_blank', rel: 'noopener noreferrer', text: 'Open Spotify' }),
            button('Disconnect Spotify', { iconName: 'fa-link-slash', onclick: () => void disconnect() }),
        ]));
        return h('section', { class: 'bk-ws-group', 'aria-label': 'Spotify account' }, children);
    }

    function slotRow(slot) {
        const linked = value(scope, slot.key);
        const spotify = linked?.type === 'spotify' ? linked : null;
        const field = h('input', {
            type: 'url',
            class: 'text_pole bk-input',
            'aria-label': `Spotify link for ${slot.label}`,
            placeholder: 'https://open.spotify.com/playlist/...',
            value: spotify ? spotifyOpenUrl(spotify.uri) : '',
            dataset: { bkSpotifyLink: slot.key },
        });
        const keep = async () => {
            const link = parseSpotifyLink(field.value);
            if (!link) return say(SPOTIFY_LINK_HINT);
            if (await assign(slot.key, { type: 'spotify', uri: link.uri, kind: link.kind }, scope)) paint();
        };
        const remove = async () => {
            if (await assign(slot.key, { type: 'default' }, scope)) paint();
        };
        return h('li', { class: 'bk-spotify-slot' }, [
            h('strong', { text: slot.label }),
            field,
            h('div', { class: 'bk-spotify-actions' }, [
                button('Save link', { onclick: () => void keep() }),
                spotify ? button('Remove link', { iconName: 'fa-xmark', onclick: () => void remove() }) : null,
            ]),
        ]);
    }

    function moodSection() {
        const scopes = campaignId ? h('div', { class: 'bk-ws-scope', role: 'group', 'aria-label': 'Where these links play' }, [['account', 'All campaigns'], ['campaign', 'This campaign']].map(([id, label]) => h('button', {
            type: 'button',
            class: 'bk-ws-scope-btn',
            'aria-pressed': String(scope === id),
            text: label,
            onclick: () => { scope = id; paint(); },
        }))) : null;
        return h('section', { class: 'bk-ws-group', 'aria-label': 'Spotify music by mood' }, [
            heading('Music by mood', 2, 'bk-heading bk-ws-scope-head'),
            h('p', { class: 'bk-ws-quiet', text: 'Paste a Spotify track, playlist or album link for a mood. Sound effects and voices still play here. When Spotify cannot play, the default music plays instead.' }),
            scopes,
            h('ul', { class: 'bk-ws-list' }, slots.map(slotRow)),
        ]);
    }

    function paint() {
        wrap.replaceChildren(appSection(), accountSection(), moodSection());
    }

    const back = () => {
        if (!wrap.isConnected) {
            document.removeEventListener('visibilitychange', back);
            return window.removeEventListener('focus', back);
        }
        if (document.visibilityState === 'visible' && status?.configured && !status.connected) void refresh();
    };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    await load();
    paint();
    return wrap;
}
