// Spotify links for music slots. Shared by the browser and the server, so it stays DOM-free.
// Only track, playlist and album links are accepted, either as open.spotify.com addresses or
// as spotify: URIs. Everything else is refused, so a slot can never point at another site.

export const SPOTIFY_KINDS = Object.freeze(['track', 'playlist', 'album']);
export const SPOTIFY_LINK_HINT = 'Paste a Spotify track, playlist or album link.';
export const SPOTIFY_NAME_MAX = 120;

const ID = /^[A-Za-z0-9]{22}$/;
const URI = /^spotify:(track|playlist|album):([A-Za-z0-9]{22})$/;
const LOCALE = /^intl-[a-z]{2}(?:-[a-z]{2})?$/i;

function result(kind, id) {
    if (!SPOTIFY_KINDS.includes(kind) || !ID.test(id)) return null;
    return { kind, id, uri: `spotify:${kind}:${id}` };
}

/** Reads a pasted link or URI. Returns { kind, id, uri } or null. */
export function parseSpotifyLink(value) {
    if (typeof value !== 'string') return null;
    const text = value.trim();
    if (!text || text.length > 300) return null;
    const direct = URI.exec(text);
    if (direct) return result(direct[1], direct[2]);
    let url;
    try {
        url = new URL(text);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' || url.hostname !== 'open.spotify.com' || url.port || url.username || url.password) return null;
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts.length > 0 && LOCALE.test(parts[0])) parts.shift();
    if (parts[0] === 'embed') parts.shift();
    if (parts.length !== 2) return null;
    return result(parts[0], parts[1]);
}

/** The Spotify web page for a stored URI. */
export function spotifyOpenUrl(uri) {
    const found = parseSpotifyLink(uri);
    return found ? `https://open.spotify.com/${found.kind}/${found.id}` : '';
}

/** The embeddable player page for a stored URI. */
export function spotifyEmbedUrl(uri) {
    const found = parseSpotifyLink(uri);
    return found ? `https://open.spotify.com/embed/${found.kind}/${found.id}` : '';
}
