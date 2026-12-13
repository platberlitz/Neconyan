import { button, clear, h, heading, icon, sectionTitle } from '../ui.js';

function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function groupFor(chapter) {
    if (chapter.id === 'gm' || chapter.id === 'covers') return 'core';
    return 'genres';
}

export function renderArtPacks({ initial = null, api, highlightChapter = '', actions }) {
    let catalogue = initial;
    const activeDownloads = new Set();
    let confirming = '';
    let busyDelete = '';

    const summaryText = h('p', { class: 'bk-quiet bk-art-summary' });
    const status = h('p', { class: 'bk-quiet bk-art-status', role: 'status', 'aria-live': 'polite' });
    const recommendHost = h('div', { class: 'bk-art-recommend-host' });
    const coreList = h('div', { class: 'bk-art-grid' });
    const genreList = h('div', { class: 'bk-art-grid' });

    const element = h('section', { class: 'bk-art-packs', 'aria-labelledby': 'bk-art-packs-title' }, [
        h('header', { class: 'bk-page-head bk-art-head' }, [
            button('Back', { iconName: 'fa-arrow-left', className: 'bk-back', onclick: () => actions.back() }),
            h('div', { class: 'bk-art-titles' }, [
                heading('Art Packs', 1, 'bk-heading'),
                summaryText,
            ]),
        ]),
        status,
        recommendHost,
        sectionTitle('Table and Game Masters'),
        coreList,
        sectionTitle('Genre chapters'),
        genreList,
    ]);
    element.querySelector('h1')?.setAttribute('id', 'bk-art-packs-title');

    function setStatus(message) {
        status.textContent = message || '';
    }

    async function refresh() {
        catalogue = await api.artPacks();
        render();
    }

    async function download(chapter) {
        if (activeDownloads.has(chapter.id)) return;
        activeDownloads.add(chapter.id);
        confirming = '';
        setStatus(`Downloading ${chapter.title}...`);
        render();
        try {
            await api.downloadArtPack(chapter.id);
            await refresh();
            setStatus(`${chapter.title} is installed.`);
            actions.onChange?.(catalogue);
        } catch (error) {
            setStatus(error?.message || `Could not download ${chapter.title}. Try again.`);
            render();
        } finally {
            activeDownloads.delete(chapter.id);
            render();
        }
    }

    async function remove(chapter) {
        if (busyDelete) return;
        if (confirming !== chapter.id) {
            confirming = chapter.id;
            render();
            element.querySelector(`[data-bk-art-remove="${chapter.id}"]`)?.focus();
            return;
        }
        busyDelete = chapter.id;
        confirming = '';
        setStatus(`Removing ${chapter.title}...`);
        render();
        try {
            await api.deleteArtPack(chapter.id);
            await refresh();
            setStatus(`${chapter.title} was removed.`);
            actions.onChange?.(catalogue);
        } catch (error) {
            setStatus(error?.message || `Could not remove ${chapter.title}. Try again.`);
            render();
        } finally {
            busyDelete = '';
            render();
        }
    }

    function chapterCard(chapter, { highlighted = false } = {}) {
        const downloading = activeDownloads.has(chapter.id);
        const removing = busyDelete === chapter.id;
        const zipBytes = Number(chapter.bytes ?? chapter.zipBytes ?? 0);
        const diskBytes = Number(chapter.installedBytes || chapter.bytes || chapter.unpackedBytes || 0);
        const sizeLabel = chapter.installed
            ? `${formatBytes(diskBytes)} on disk`
            : `${formatBytes(zipBytes)} download`;
        const meta = [`${chapter.assetCount} illustrations`, sizeLabel].join(' · ');

        const controls = chapter.installed
            ? [
                h('span', { class: 'bk-badge bk-art-installed' }, [icon('fa-circle-check'), h('span', { text: 'Installed' })]),
                button(confirming === chapter.id ? 'Remove pack?' : 'Remove', {
                    iconName: 'fa-trash-can',
                    className: 'bk-art-remove',
                    disabled: removing || downloading,
                    'data-bk-art-remove': chapter.id,
                    'data-bk-confirming': confirming === chapter.id ? 'true' : null,
                    onclick: () => void remove(chapter),
                }),
            ]
            : [
                button(downloading ? 'Downloading...' : 'Download', {
                    variant: 'primary',
                    iconName: downloading ? 'fa-spinner' : 'fa-download',
                    className: 'bk-art-download',
                    disabled: downloading,
                    'data-bk-art-download': chapter.id,
                    onclick: () => void download(chapter),
                }),
            ];

        return h('article', {
            class: 'bk-art-card',
            dataset: {
                bkArtChapter: chapter.id,
                bkInstalled: chapter.installed ? 'true' : 'false',
                bkHighlighted: highlighted ? 'true' : 'false',
            },
        }, [
            h('div', { class: 'bk-art-card-body' }, [
                h('strong', { class: 'bk-art-card-title', text: chapter.title }),
                h('span', { class: 'bk-art-card-meta', text: meta }),
                chapter.description ? h('p', { class: 'bk-quiet bk-art-card-desc', text: chapter.description }) : null,
            ]),
            h('div', { class: 'bk-art-card-actions' }, controls),
        ]);
    }

    function render() {
        clear(recommendHost);
        clear(coreList);
        clear(genreList);
        const chapters = Array.isArray(catalogue?.packs)
            ? catalogue.packs
            : (Array.isArray(catalogue?.chapters) ? catalogue.chapters : []);
        const installedCount = Number(catalogue?.installedCount || 0);
        const installedBytes = Number(catalogue?.installedBytes || 0);
        const versionStr = catalogue?.version || catalogue?.artVersion || '';
        const version = versionStr ? `Pack set v${versionStr}` : '';
        summaryText.textContent = [
            `${installedCount} of ${chapters.length} installed`,
            installedBytes ? `${formatBytes(installedBytes)} on disk` : 'Core art bundled',
            version,
        ].filter(Boolean).join(' · ');

        if (highlightChapter) {
            const match = chapters.find(item => item.id === highlightChapter);
            if (match && !match.installed) {
                const downloading = activeDownloads.has(match.id);
                const matchBytes = Number(match.bytes ?? match.zipBytes ?? 0);
                recommendHost.append(h('div', { class: 'bk-art-recommend', role: 'region', 'aria-label': 'Matching genre pack' }, [
                    h('div', { class: 'bk-art-recommend-text' }, [
                        h('strong', { text: `Recommended for your table: ${match.title}` }),
                        h('p', { class: 'bk-quiet', text: `${match.assetCount} illustrations (${formatBytes(matchBytes)} download). Stored in your shared Neconyan cache.` }),
                    ]),
                    button(downloading ? 'Downloading...' : 'Download now', {
                        variant: 'primary',
                        iconName: downloading ? 'fa-spinner' : 'fa-download',
                        className: 'bk-art-download',
                        disabled: downloading,
                        'data-bk-art-download': match.id,
                        onclick: () => void download(match),
                    }),
                ]));
            }
        }

        for (const chapter of chapters) {
            const card = chapterCard(chapter, { highlighted: chapter.id === highlightChapter });
            if (groupFor(chapter) === 'core') coreList.append(card);
            else genreList.append(card);
        }
    }

    render();
    return element;
}
