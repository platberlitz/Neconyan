import { setImageSource } from '../../loaded-images.js';
import { button, clear, h, heading, icon, sectionTitle } from '../ui.js';
import { readImageBounds } from '../components/bust-fit.js';
import { coreHeadFor, estimateHeadBox } from '../shared/stage-fit.js';

const GROUPS = { party: 'Party', cast: 'Supporting cast', foes: 'Foes', personas: 'My Personas', gms: 'Game Masters', characters: 'Characters', 'saved-foes': 'Saved foes' };
const TAGS = { persona: 'Persona', gm: 'Game Master', 'gm-party': 'Game Master, Party', party: 'Party', cast: 'Supporting cast', foe: 'Foe', character: 'Character' };
const UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

export const errText = (error, fallback) => String(error?.message || '').trim() || fallback;

export async function exportArt(api, say, q) {
    try {
        const { count } = await api.workshopExport(q, true);
        const link = h('a', { href: api.workshopExport(q), download: '', hidden: true });
        document.body.append(link);
        link.click();
        link.remove();
        say(count === 1 ? 'Exporting 1 picture.' : `Exporting ${count} pictures.`);
    } catch (error) {
        say(errText(error, 'Could not export these pictures.'));
    }
}

export function readiness(p) {
    if (p.have) return `${p.have}/14`;
    return p.defaults ? 'Default only' : p.pack?.neutral ? 'Pack base' : p.thumb ? 'Portrait only' : 'Needs base';
}

export function sourceOf(p) {
    if (p.base && p.have) return 'This campaign';
    if (p.libraryCount || (!p.base && p.have)) return 'Library';
    return p.defaults ? 'Core' : p.pack?.neutral ? 'Pack' : p.thumb ? 'Portrait' : '';
}

// The head ({top, h, cx} shares) fills fill% of the frame, its top at top%.
export function frameFace(img, head, fill, top) {
    const r = img.naturalHeight / img.naturalWidth;
    const w = Math.max(fill / (head.h * r), 100, 100 / r);
    if (!w) return;
    const at = (v, lo) => Math.min(0, Math.max(lo, v));
    img.style.cssText = `position:absolute;max-width:none;height:auto;width:${w}%;left:${at(50 - head.cx * w, 100 - w)}%;top:${at(top - head.top * r * w, 100 - w * r)}%`;
}

// Saved box, bundled GM head or a standing cutout's scanned head; busts keep the cover crop.
export function refit(img) {
    const [saved, fill, top] = JSON.parse(img.dataset.bkFit);
    const url = img.getAttribute('src');
    let head = saved?.headH ? { top: (saved.headTop || 0) / 100, h: saved.headH / 100, cx: (saved.x ?? 50) / 100 } : coreHeadFor(url);
    const scan = head ? null : readImageBounds(img, url);
    const b = scan?.bounds;
    head ||= b && (b.maxY - b.minY) * scan.nh > 1.8 * (b.maxX - b.minX) * scan.nw ? estimateHeadBox(scan.rows, scan.nw, scan.nh) : null;
    img.dataset.bkFaceFit = head ? 'head' : 'cover';
    if (head) frameFace(img, head, fill, top);
}

export function fitFace(img, url, saved, fill, top) {
    img.dataset.bkFit = JSON.stringify([saved, fill, top]);
    img.addEventListener('load', () => refit(img));
    setImageSource(img, url);
}

export function avatar(p, className) {
    const box = h('span', { class: className, 'aria-hidden': 'true' });
    const url = p.faces?.neutral?.url || p.defaults?.neutral || p.thumb;
    if (url) {
        const img = h('img', { alt: '', loading: 'lazy', decoding: 'async' });
        fitFace(img, url, p.faces?.neutral, 64, 12);
        box.append(img);
    } else {
        box.textContent = String(p.name || '?').split(/\s+/).map(word => word[0] || '').join('').slice(0, 2).toUpperCase();
    }
    return box;
}

export function readImage(file, say) {
    if (!file) return Promise.resolve(null);
    if (!UPLOAD_TYPES.includes(file.type)) return say('Use a PNG, JPEG or WebP picture.'), Promise.resolve(null);
    if (file.size > 6 * 1024 * 1024) return say('That picture is larger than the 6 MiB limit.'), Promise.resolve(null);
    return new Promise(resolve => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => { say('Could not read that picture.'); resolve(null); };
        reader.readAsDataURL(file);
    });
}

export function keepFocus(redraw) {
    const el = document.activeElement;
    const [a, b] = [el?.selectionStart, el?.selectionEnd];
    redraw();
    if (el?.isConnected && el !== document.activeElement) {
        el.focus();
        if (a != null) el.setSelectionRange(a, b);
    }
}

export function fileInput(onFile) {
    const input = h('input', { type: 'file', class: 'bk-as-file-input', accept: UPLOAD_TYPES.join(','), tabindex: '-1', 'aria-hidden': 'true', 'aria-label': 'Choose a custom picture file' });
    input.addEventListener('change', () => { const file = input.files?.[0]; input.value = ''; if (file) onFile(file); });
    return input;
}

export async function patchTable(api, campaignId, data, patch) {
    const readSeq = async () => { const v = await api.campaign(campaignId); return v?.state?.seq ?? v?.seq; };
    let res;
    try {
        res = await api.putTable(campaignId, { seq: Number.isInteger(data.seq) ? data.seq : await readSeq(), ...patch });
    } catch (error) {
        if (error?.status !== 409 && error?.code !== 'stale_seq') throw error;
        res = await api.putTable(campaignId, { seq: await readSeq(), ...patch });
    }
    const seq = res?.state?.seq ?? res?.seq;
    if (Number.isInteger(seq)) data.seq = seq;
    return res;
}

export function renderAssetStudio({ campaignId = '', initial = null, initialSlot = '', initialTab = '', api, actions = {} }) {
    let roster = initial || { groups: [], faces: [], core: [] };
    let tab = initialTab || (/^(scene|location:)/.test(initialSlot) ? 'backgrounds' : 'sprites');
    let query = '';
    let searchTimer = 0;
    let reloads = 0;
    let openKey = /^pc/.test(initialSlot) ? 'pc' : '';
    let chapter = '';
    const status = h('p', { class: 'bk-announce', role: 'status', 'aria-live': 'polite' });
    const say = text => { status.textContent = text || ''; };
    const body = h('div', { class: 'bk-ws-body' });
    const tabRow = h('div', { class: 'bk-as-tabs bk-ws-tabs', role: 'tablist', 'aria-label': 'Workshop sections' });

    const people = () => roster.groups.flatMap(group => group.people);
    const findPerson = key => people().find(p => p.key === key) || null;

    async function reload() {
        const mine = ++reloads;
        try {
            const next = await api.workshop(campaignId, query);
            if (mine === reloads) roster = next;
        } catch (error) {
            if (mine === reloads) say(errText(error, 'Could not load the Workshop.'));
        }
        return roster;
    }

    function renderTabs() {
        const tabs = [['sprites', 'Sprites', 'fa-user-astronaut'], campaignId && ['backgrounds', 'Backgrounds', 'fa-panorama'], ['packs', 'Packs', 'fa-images'], ['audio', 'Audio', 'fa-music']].filter(Boolean);
        clear(tabRow);
        for (const [id, label, iconName] of tabs) {
            const active = tab === id;
            tabRow.append(h('button', {
                type: 'button',
                role: 'tab',
                class: `bk-as-tab${id === 'packs' ? ' bk-art-open' : ''}`,
                dataset: { bkTab: id, bkActive: String(active) },
                'aria-selected': String(active),
                tabindex: active ? '0' : '-1',
                onclick: () => select(id),
                onkeydown: event => {
                    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
                    if (!step) return;
                    event.preventDefault();
                    const next = tabs[(tabs.findIndex(t => t[0] === id) + step + tabs.length) % tabs.length][0];
                    select(next);
                    tabRow.querySelector(`[data-bk-tab='${next}']`)?.focus();
                },
            }, [icon(iconName), h('span', { text: label })]));
        }
    }

    function select(next, options = {}) {
        tab = next;
        if (options.chapter) chapter = options.chapter;
        renderTabs();
        void draw();
    }

    function row(p) {
        const source = sourceOf(p);
        return h('li', {}, [h('button', { type: 'button', class: 'bk-ws-row', dataset: { bkKey: p.key }, onclick: () => { clearTimeout(searchTimer); openKey = p.key; void draw(); } }, [
            avatar(p, 'bk-ws-thumb'),
            h('span', { class: 'bk-ws-row-copy' }, [
                h('strong', { text: p.name, 'data-i18n-ignore': 'true' }),
                h('span', { class: 'bk-ws-quiet', text: [TAGS[p.tag], p.role].filter(Boolean).join(' · ') }),
            ]),
            h('span', { class: 'bk-ws-row-meta' }, [
                source ? h('span', { class: 'bk-badge', text: source }) : null,
                h('span', { class: 'bk-ws-ready', dataset: { bkReady: String(p.have >= 14) }, text: readiness(p) }),
            ]),
        ])]);
    }

    function renderList(host) {
        const search = h('input', { type: 'search', class: 'text_pole bk-ws-search', placeholder: 'Search people', 'aria-label': 'Search people', value: query });
        const lists = h('div', { class: 'bk-ws-groups' });
        const fill = () => {
            const needle = query.trim().toLowerCase();
            clear(lists);
            let campaignHead = false;
            for (const group of roster.groups) {
                const shown = group.people.filter(p => !needle || String(p.name).toLowerCase().includes(needle) || group.id === 'characters');
                if (!shown.length) continue;
                if (group.scope === 'campaign' && !campaignHead) {
                    campaignHead = true;
                    lists.append(heading('This Campaign', 2, 'bk-heading bk-ws-scope-head'));
                }
                lists.append(h('section', { class: 'bk-ws-group', dataset: { bkGroup: group.id }, 'aria-label': GROUPS[group.id] || group.id }, [
                    sectionTitle(GROUPS[group.id] || group.id),
                    h('ul', { class: 'bk-ws-list' }, shown.map(row)),
                ]));
            }
            if (!lists.childElementCount) lists.append(h('p', { class: 'bk-ws-quiet', text: needle ? 'Nobody matches that search.' : 'No people to prepare yet.' }));
        };
        search.addEventListener('input', () => {
            query = search.value;
            fill();
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => void reload().then(() => search.isConnected && fill()), 300);
        });
        fill();
        host.append(h('p', { class: 'bk-ws-quiet', text: campaignId
            ? 'Pick anyone to prepare their sprite and expressions. New cast sprites also save to your Library.'
            : 'Pick anyone to prepare their sprite and expressions. Your Library sets are copied into each new campaign when you begin.' }), search, h('div', { class: 'bk-as-actions bk-ws-export' }, [
            campaignId ? button('Export all campaign art', { iconName: 'fa-file-zipper', className: 'bk-ws-export-campaign', onclick: () => exportArt(api, say, { campaign: campaignId }) }) : null,
            button('Export all Library art', { iconName: 'fa-file-zipper', className: 'bk-ws-export-library', onclick: () => exportArt(api, say, {}) }),
        ]), lists);
        if (!roster.qig?.available) host.append(h('p', { class: 'bk-ws-note', text: roster.qig?.reason || 'Quick Image Gen is not configured yet. You can still upload pictures.' }));
        else if (!roster.qig?.draft) host.append(h('p', { class: 'bk-ws-quiet', text: 'To draft prompts, turn on Use separate AI for image prompts and choose a Connection Profile in Quick Image Gen.' }));
    }

    async function draw() {
        const token = ++drawToken;
        const put = node => { if (token === drawToken) { clear(body); body.append(node); } };
        try {
            if (tab === 'packs') {
                const [{ renderArtPacks }, packs] = await Promise.all([import('./art-packs.js'), api.artPacks()]);
                return put(renderArtPacks({ initial: packs, api, highlightChapter: chapter, actions: { back: () => select('sprites'), loadStyles: actions.loadStyles } }));
            }
            if (tab === 'audio') {
                const [{ renderWorkshopAudio }] = await Promise.all([import('./workshop-audio.js'), actions.loadStyles?.()]);
                return put(renderWorkshopAudio({ campaignId, api, say, changed: actions.audioChanged }));
            }
            if (tab === 'backgrounds') {
                const { renderBackgrounds } = await import('./workshop-backgrounds.js');
                return put(await renderBackgrounds({ campaignId, initialSlot, api, say, artPacks: c => select('packs', { chapter: c }) }));
            }
        } catch (error) {
            return put(h('p', { class: 'bk-ws-note', text: errText(error, 'Could not load this section.') }));
        }
        const person = openKey && findPerson(openKey);
        if (!person) {
            openKey = '';
            const list = h('div', { class: 'bk-ws-people' });
            renderList(list);
            return put(list);
        }
        const { renderPerson } = await import('./workshop-person.js');
        put(renderPerson({
            person,
            roster,
            campaignId,
            api,
            say,
            back: () => { openKey = ''; void reload().then(draw); },
            refresh: async () => { await reload(); return findPerson(person.key); },
            artPacks: c => select('packs', { chapter: c }),
        }));
    }
    let drawToken = 0;

    renderTabs();
    void draw();

    return h('section', { class: 'bk-asset-studio bk-workshop', 'aria-label': 'Workshop' }, [
        h('header', { class: 'bk-page-head bk-ws-head' }, [
            button('Back', { iconName: 'fa-arrow-left', className: 'bk-back', onclick: () => actions.back?.() }),
            heading('Workshop', 1, 'bk-heading bk-page-title'),
        ]),
        roster.readOnly ? h('p', { class: 'bk-as-banner', text: 'This campaign is sealed. Its backgrounds and sprites are frozen for the Chronicle and cannot be changed.' }) : null,
        tabRow,
        body,
        status,
    ]);
}
