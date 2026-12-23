let labels = null;

function readLabels() {
    try {
        return JSON.parse(globalThis.document?.getElementById('neconyan-style-labels')?.textContent || '{}');
    } catch {
        return {};
    }
}

/**
 * Adds the label the server calculated from the file, so the address changes whenever the sheet does.
 * A sheet without a label keeps its plain address, which the browser checks with the server on each load.
 * The inline head script in index.html builds its addresses the same way.
 * @param {string} path Path from the site root, such as 'css/world-info.css'
 */
export function styleUrl(path) {
    labels ??= readLabels();
    return Object.hasOwn(labels, path) ? `${path}?v=${labels[path]}` : path;
}
