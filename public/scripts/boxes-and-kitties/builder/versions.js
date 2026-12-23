// Versions in Fine-tuning (plan 2.4): newest first, with 'Restore' and 'Delete'. Restoring first keeps the
// build as it is now as a version, so it can be undone; at 20 the player deletes one before saving another.

import { button, h, sectionTitle } from '../ui.js';
import { buildPath } from './api-builder.js';

export function renderVersions(ctx) {
    const { state } = ctx;
    const list = h('ul', { class: 'bk-bld-versions' });
    const status = h('p', { class: 'bk-quiet bk-bld-note', role: 'status' });
    const call = (method, suffix, body) => Promise.resolve().then(() => ctx.api.call(method, buildPath(state.id, suffix), body));
    const fail = text => error => { status.textContent = error?.message || text; };
    const load = () => (state.id ? call('GET', '/versions') : Promise.resolve({})).then(({ versions = [], limit = 20 } = {}) => {
        status.textContent = versions.length ? `${versions.length} of ${limit} versions kept.` : 'No versions yet. Save a version keeps one.';
        list.replaceChildren(...[...versions].reverse().map(version => {
            let armed = false;
            const remove = button('Delete', { iconName: 'fa-trash-can', className: 'bk-bld-version-delete', onclick: () => {
                if (armed) return void call('DELETE', `/versions/${version.n}`).then(load, fail('That version could not be deleted. Try again.'));
                armed = true;
                remove.lastChild.textContent = 'Delete for good';
            } });
            // Every part may change: the restored build opens afresh.
            const restore = button('Restore', { iconName: 'fa-clock-rotate-left', className: 'bk-bld-version-restore', disabled: version.readOnly, onclick: () => void state.flush()
                .then(() => !state.conflict && call('POST', `/versions/${version.n}/restore`, { revision: state.build.revision }).then(() => ctx.reopen()))
                .catch(fail('That version could not be restored. Try again.')) });
            return h('li', { class: 'bk-bld-version-row', dataset: { bkVersion: String(version.n) } }, [
                h('p', { class: 'bk-bld-item-title', 'data-i18n-ignore': 'true', text: version.name || version.notice }),
                h('div', { class: 'bk-bld-pair', dataset: { bkPair: 'true' } }, [remove, restore]),
            ]);
        }));
    }, fail('The versions did not load. Try again.'));
    ctx.versions = load;
    void load();
    return h('div', { class: 'bk-bld-versions-box' }, [sectionTitle('Versions'), status, list]);
}
