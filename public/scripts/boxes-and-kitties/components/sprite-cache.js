import { distinctSprites } from '../shared/gm-face.js';

/** People's pictures, without their story faces: the pages ask for those they show. */
function actorSprites(view) {
    return Object.entries(view.art?.actorSprites || {})
        .filter(([slot]) => !/:.+:(?!combat)/.test(slot))
        .flatMap(([, value]) => (typeof value === 'string' ? value : Object.values(value || {})))
        .map(url => url?.replace(/^api/, '/api'));
}

/** Fetches and decodes stage pictures before they are shown. The table loads it after its first page. */
export function createSpriteCache() {
    const running = new Map();
    const done = new Set();

    /** Null when the picture is ready, else a promise of whether it loaded. */
    function load(url) {
        if (!url || done.has(url)) return null;
        if (running.has(url)) return running.get(url);
        if (typeof Image !== 'function') { done.add(url); return null; }
        const promise = new Promise((resolve) => {
            const loader = new Image();
            loader.decoding = 'async';
            const finish = (ok) => {
                if (ok) done.add(url);
                running.delete(url);
                resolve(ok);
            };
            const loaded = () => finish(true);
            loader.onload = () => (loader.decode ? loader.decode().then(loaded, loaded) : loaded());
            loader.onerror = () => finish(false);
            loader.src = url;
            if (loader.complete && loader.naturalWidth) loaded();
        });
        running.set(url, promise);
        return promise;
    }

    return {
        load,
        ready: url => done.has(url),
        ahead(view, gm) {
            for (const url of [...distinctSprites(view.frozen?.gm?.sprites || gm.sprites), ...actorSprites(view)]) load(url);
        },
    };
}
