import { StoreError } from '../store/paths.js';

// Upload and AI-result checks for the account audio Library. Every file is
// identified by its first bytes; the declared type only has to agree.
export const MiB = 1024 * 1024;
export const AUDIO_LIMITS = Object.freeze({
    music: 20 * MiB,
    sfx: 2 * MiB,
    files: 400,
    totalBytes: 500 * MiB,
});
export const AUDIO_LIBRARY_KINDS = Object.freeze(['music', 'sfx']);
export const AUDIO_NAME_MAX = 80;

export const AUDIO_FORMATS = Object.freeze({
    mp3: Object.freeze({ mime: 'audio/mpeg', ext: 'mp3' }),
    m4a: Object.freeze({ mime: 'audio/mp4', ext: 'm4a' }),
    wav: Object.freeze({ mime: 'audio/wav', ext: 'wav' }),
    ogg: Object.freeze({ mime: 'audio/ogg', ext: 'ogg' }),
});

const DECLARED = Object.freeze({
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/mp4': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/m4a': 'm4a',
    'audio/aac': 'm4a',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/wave': 'wav',
    'audio/vnd.wave': 'wav',
    'audio/ogg': 'ogg',
});
const M4A_BRANDS = new Set(['M4A ', 'M4B ', 'mp42', 'isom', 'iso2']);
const MP3_SCAN = 4096;

function ascii(bytes, start, length) {
    if (bytes.length < start + length) return '';
    return Buffer.from(bytes.subarray(start, start + length)).toString('latin1');
}

function mp3FrameAt(bytes, index) {
    if (bytes[index] !== 0xFF || (bytes[index + 1] & 0xE0) !== 0xE0) return false;
    const version = (bytes[index + 1] >> 3) & 0x03;
    const layer = (bytes[index + 1] >> 1) & 0x03;
    const bitrate = (bytes[index + 2] >> 4) & 0x0F;
    const rate = (bytes[index + 2] >> 2) & 0x03;
    return version !== 1 && layer !== 0 && bitrate !== 0 && bitrate !== 0x0F && rate !== 0x03;
}

function looksLikeMp3(bytes) {
    if (ascii(bytes, 0, 3) === 'ID3') return true;
    const end = Math.min(bytes.length - 3, MP3_SCAN);
    for (let index = 0; index < end; index++) {
        if (mp3FrameAt(bytes, index)) return true;
    }
    return false;
}

/** Identify an audio file from its first bytes: 'mp3', 'm4a', 'wav', 'ogg' or ''. */
export function sniffAudio(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(0);
    if (bytes.length < 12) return '';
    if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE') return 'wav';
    if (ascii(bytes, 0, 4) === 'OggS') return 'ogg';
    if (ascii(bytes, 4, 4) === 'ftyp' && M4A_BRANDS.has(ascii(bytes, 8, 4))) return 'm4a';
    if (looksLikeMp3(bytes)) return 'mp3';
    return '';
}

/** The format a Content-Type names, '' for none or octet-stream, null for a type we refuse. */
export function declaredFormat(contentType) {
    const type = String(contentType || '').split(';')[0].trim().toLowerCase();
    if (!type || type === 'application/octet-stream') return '';
    return DECLARED[type] ?? null;
}

export function cleanAudioName(value, fallback = 'Untitled sound') {
    const text = String(value ?? '')
        .normalize('NFC')
        .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, AUDIO_NAME_MAX)
        .trim();
    return text || fallback;
}

export function assertAudioKind(kind) {
    if (!AUDIO_LIBRARY_KINDS.includes(kind)) {
        throw new StoreError(400, 'bad_kind', 'Choose music or a sound effect.');
    }
    return kind;
}

/**
 * Check an uploaded or generated audio body. Returns { format, mime, ext, bytes }.
 * Throws StoreError with a plain message the Workshop can show as it is.
 */
export function checkAudioBody(body, { kind, contentType = '' } = {}) {
    assertAudioKind(kind);
    const bytes = Buffer.isBuffer(body) ? body : (body instanceof Uint8Array ? Buffer.from(body) : null);
    if (!bytes || bytes.length === 0) {
        throw new StoreError(400, 'empty_audio', 'That file is empty.');
    }
    const limit = AUDIO_LIMITS[kind];
    if (bytes.length > limit) {
        throw new StoreError(413, 'audio_too_large', kind === 'music'
            ? 'Music files can be up to 20 MB.'
            : 'Sound effects can be up to 2 MB.');
    }
    const declared = declaredFormat(contentType);
    if (declared === null) {
        throw new StoreError(415, 'bad_audio_type', 'Use an MP3, M4A, WAV or OGG file.');
    }
    const format = sniffAudio(bytes);
    if (!format) {
        throw new StoreError(415, 'not_audio', 'That file is not MP3, M4A, WAV or OGG audio.');
    }
    if (declared && declared !== format) {
        throw new StoreError(415, 'mime_mismatch', 'That file does not match its type. Save it again as MP3, M4A, WAV or OGG.');
    }
    return { format, ...AUDIO_FORMATS[format], bytes };
}
