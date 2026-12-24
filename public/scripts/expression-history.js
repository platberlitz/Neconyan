// Through the host context, so the tests and the start order keep this module free of imports.
const translate = text => globalThis.SillyTavern?.getContext?.()?.translate?.(text) ?? text;

// Exact selected assets, never labels that would reroll a historical expression.
export function isExpressionSource(src) {
    if (src === null) return true;
    if (typeof src !== 'string' || !src.startsWith('/') || src.startsWith('//') || /[\\\r\n\t]/.test(src)) return false;
    try {
        const url = new URL(src, 'https://expression.invalid');
        const path = decodeURIComponent(url.pathname);
        return url.origin === 'https://expression.invalid' && !url.hash
            && !path.split('/').some(part => part === '..' || part === '.') && !path.includes('\\')
            && /^\/(characters\/.+|img\/default-expressions\/[^/]+)\.(png|jpe?g|webp|gif|avif|bmp|svg)$/i.test(path);
    } catch {
        return false;
    }
}

export function readMessageExpression(message, avatar) {
    if (!message || !avatar) return undefined;
    // A swipe without history must not inherit the previous swipe's top-level value.
    const extra = Array.isArray(message.swipe_info)
        ? message.swipe_info[message.swipe_id ?? 0]?.extra : message.extra;
    const saved = extra?.neconyanExpression;
    return saved && saved.avatar === avatar && isExpressionSource(saved.src) ? saved : undefined;
}

export function writeMessageExpression(message, avatar, src) {
    if (!avatar || !isExpressionSource(src)) return false;
    const saved = readMessageExpression(message, avatar);
    if (saved?.src === src && message.extra?.neconyanExpression?.avatar === avatar
        && message.extra.neconyanExpression.src === src) return false;
    message.extra ??= {};
    message.extra.neconyanExpression = { avatar, src };
    const swipe = message.swipe_info?.[message.swipe_id ?? 0];
    if (swipe) {
        swipe.extra ??= {};
        swipe.extra.neconyanExpression = { avatar, src };
    }
    return true;
}

export function renderMessageExpression(row, message, avatar) {
    if (!row) return;
    const ripple = document.body.classList.contains('ripplestyle');
    const src = readMessageExpression(message, avatar)?.src;
    renderExpressionImage(row.querySelector('.mesAvatarWrapper > .avatar'), ripple && src);
    let portrait = row.querySelector('.neconyan-mobile-expression');
    if (ripple || !src || !document.body.classList.contains('neconyan-mobile-expressions')) {
        portrait?.remove();
        return;
    }
    if (!portrait) {
        const text = row.querySelector('.mes_block > .mes_text');
        if (!text) return;
        portrait = document.createElement('div');
        portrait.className = 'neconyan-mobile-expression';
        portrait.setAttribute('role', 'button');
        portrait.setAttribute('aria-expanded', 'false');
        portrait.setAttribute('aria-label', translate('Mood picture. Tap to resize or move.'));
        portrait.tabIndex = 0;
        text.before(portrait);
    }
    renderExpressionImage(portrait, src, 'neconyan-expression-portrait');
}

// A redrawn row can take over the previous row's loaded expression, which fires no new load event.
export function showLoadedMessageExpressions(root) {
    for (const image of root?.querySelectorAll?.('img.neconyan-expression-avatar, img.neconyan-expression-portrait') ?? []) {
        if (image.complete && image.naturalWidth > 0) image.parentElement?.classList.add('has-expression');
    }
}

function renderExpressionImage(holder, src, className = 'neconyan-expression-avatar') {
    if (!holder) return;
    let image = holder.querySelector(`.${className}`);
    if (image?.getAttribute('src') === src) return;
    image?.remove();
    holder.classList.remove('has-expression');
    if (!src) return;
    image = document.createElement('img');
    image.className = className;
    image.alt = '';
    image.decoding = 'async';
    image.onload = () => {
        if (image.parentElement === holder) holder.classList.add('has-expression');
    };
    image.onerror = () => {
        if (image.parentElement === holder) holder.classList.remove('has-expression');
    };
    image.src = src;
    holder.prepend(image);
}
