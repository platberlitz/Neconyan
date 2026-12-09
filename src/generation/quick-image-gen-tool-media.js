import { attachmentIdentity } from '../../public/scripts/prompt-media-policy.js';
import { roleplayHash } from '../roleplay-store.js';

const MODES = ['display-only', 'include', 'caption'];

/** The pictures a saved generate_image answer sent, in the order the model asked for them. */
export function qigToolResultImages(answer) {
    const result = answer?.result;
    if (result?.status !== 'success' || !Array.isArray(result.images)) return [];
    const mode = MODES.includes(result.chatImageInput) ? result.chatImageInput : 'display-only';
    const title = typeof result.prompt === 'string' ? result.prompt : '';
    return result.images.filter(image => typeof image?.url === 'string' && image.url.startsWith('/user/images/'))
        .map(image => ({ url: image.url, title, mode }));
}

/** A chat media entry shaped like the ones Quick Image Gen adds in the browser. */
export function qigToolMediaItem({ url, title = '', mode = 'display-only' }) {
    const item = { url, type: 'image', title, source: 'generated' };
    return { ...item, neconyan_prompt: { version: 1, mode: MODES.includes(mode) ? mode : 'display-only',
        attachment_hash: roleplayHash(attachmentIdentity(item)),
        ...(mode === 'caption' ? { caption: { source: 'media-title' } } : {}) } };
}

/** Shows the pictures on the reply itself, so they stay with the text that introduced them. */
export function attachQigToolImages(output, images) {
    if (!images?.length || !output || typeof output !== 'object') return output;
    const target = output.message ?? output.messages?.[0] ?? output;
    const extra = target.extra && typeof target.extra === 'object' ? target.extra : {};
    const existing = Array.isArray(extra.media) ? extra.media : [];
    const known = new Set(existing.map(item => item?.url));
    const added = images.filter(image => !known.has(image.url) && known.add(image.url)).map(qigToolMediaItem);
    if (!added.length) return output;
    target.extra = { ...extra, media: [...existing, ...added], media_display: extra.media_display ?? 'gallery',
        media_index: existing.length, inline_image: true };
    return output;
}
