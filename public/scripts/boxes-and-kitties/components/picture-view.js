// One picture by itself, whole and uncropped, and the small pictures that open it.
import { setImageSource } from '../../loaded-images.js';
import { button, h } from '../ui.js';

import('../../dynamic-styles.js')
    .then(({ loadStylesheetAsync }) => loadStylesheetAsync('css/neconyan-boxes-and-kitties-pictures.css', { id: 'bk-pictures-stylesheet' }))
    .catch(() => {});

/** A tap, the button or Escape closes it, and the browser puts the focus back. */
export function showPicture({ url, uprightUrl, caption, label = caption, alt = label }, close = 'Close') {
    const img = h('img', { alt, decoding: 'async' });
    const box = h('dialog', {
        class: 'bk-picture-view',
        'aria-label': label,
        onclick: () => box.close(),
        onclose: () => box.remove(),
        onkeydown: event => event.stopPropagation(),
    }, [
        h('picture', {}, [uprightUrl ? h('source', { media: '(orientation: portrait)', srcset: uprightUrl }) : null, img]),
        h('div', { class: 'bk-picture-bar' }, [h('span', { text: label }), button(close, { variant: 'primary' })]),
    ]);
    img.addEventListener('error', () => box.close());
    img.src = url;
    document.getElementById('bk-root').append(box);
    box.showModal();
}

export function pictureButton(picture, className = '', gone = null) {
    const img = h('img', { class: className, alt: picture.caption || picture.label || '', decoding: 'async', loading: 'lazy', draggable: 'false' });
    const node = h('button', { type: 'button', class: 'bk-picture-open', onclick: () => showPicture(picture) }, [img]);
    if (gone) img.addEventListener('error', () => node.replaceWith(gone()), { once: true });
    setImageSource(img, picture.url);
    return node;
}
