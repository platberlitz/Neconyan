import { button, clear, h, heading, icon, sectionTitle } from '../ui.js';
import { createDownloadAll } from '../components/download-all.js';

function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function groupFor(chapter) {
    if (chapter.id === 'gm' || chapter.id === 'covers') return 'core';
    if (/^(?:story-|covers-|people-workroom$)/.test(chapter.id)) return 'stories';
    return 'genres';
}

const AUDIO_PATH = '/audio/packs/';

function creditLine(track) {
    return [track.author ? `By ${track.author}` : '', track.licenceTitle].filter(Boolean).join(' · ');
}

function renderCredits(credits) {
    const tracks = Array.isArray(credits?.tracks) ? credits.tracks : [];
    const licences = (credits?.licences || []).filter(item => item.count > 0);
    const chapters = new Map();
    for (const track of tracks) {
        const key = track.chapterTitle || 'Bundled sounds';
        if (!chapters.has(key)) chapters.set(key, []);
        chapters.get(key).push(track);
    }
    return [
        h('p', { class: 'bk-quiet bk-credits-intro', text: 'Every sound and music track here is free to use. CC0 tracks need no credit; CC BY 4.0 tracks are credited to their authors below.' }),
        h('ul', { class: 'bk-credits-licences' }, licences.map(item => h('li', { class: 'bk-credits-licence', dataset: { bkLicence: item.id } }, [
            h('a', { href: item.url, target: '_blank', rel: 'noopener noreferrer', text: item.title }),
            h('span', { class: 'bk-quiet', text: ` · ${item.count} ${item.count === 1 ? 'track' : 'tracks'}` }),
        ]))),
        ...[...chapters].map(([title, list]) => h('details', { class: 'bk-credits-group', dataset: { bkCreditsGroup: list[0]?.chapter || 'core' } }, [
            h('summary', { class: 'bk-credits-toggle', text: `${title} (${list.length})` }),
            h('ul', { class: 'bk-credits-list' }, list.map(track => h('li', { class: 'bk-credit', dataset: { bkCredit: track.id, bkLicence: track.licence } }, [
                h('strong', { class: 'bk-credit-title', text: track.title }),
                h('span', { class: 'bk-quiet bk-credit-meta', text: creditLine(track) }),
                track.sourceUrl ? h('a', { class: 'bk-credit-source', href: track.sourceUrl, target: '_blank', rel: 'noopener noreferrer', text: track.source || 'Source' }) : null,
            ]))),
        ])),
    ];
}

export function renderArtPacks({ initial = null, api, highlightChapter = '', actions }) {
    let catalogue = initial;
    let audioPacks = [];
    let optionalMeta = null;
    let credits = null;
    const activeDownloads = new Set();
    let confirming = '';
    let busyDelete = '';

    const summaryText = h('p', { class: 'bk-quiet bk-art-summary' });
    const status = h('p', { class: 'bk-quiet bk-art-status', role: 'status', 'aria-live': 'polite' });
    const recommendHost = h('div', { class: 'bk-art-recommend-host' });
    const coreList = h('div', { class: 'bk-art-grid' });
    const genreList = h('div', { class: 'bk-art-grid' });
    const storyList = h('div', { class: 'bk-art-grid' });
    const musicList = h('div', { class: 'bk-art-grid bk-audio-grid', dataset: { bkAudioGroup: 'music' } });
    const sfxList = h('div', { class: 'bk-art-grid bk-audio-grid', dataset: { bkAudioGroup: 'sfx' } });
    const creditsBody = h('div', { class: 'bk-credits-body' }, [h('p', { class: 'bk-quiet', text: 'Loading credits...' })]);
    const creditsSection = h('section', { class: 'bk-credits', id: 'bk-credits', 'aria-labelledby': 'bk-credits-title', dataset: { bkCredits: 'true' } }, [
        h('h2', { class: 'bk-heading bk-credits-heading', id: 'bk-credits-title', text: 'Credits and licences' }),
        creditsBody,
    ]);
    const downloadAll = createDownloadAll({ api, onChange: () => void refresh().catch(() => {}) });

    const element = h('section', { class: 'bk-art-packs', 'aria-labelledby': 'bk-art-packs-title' }, [
        h('header', { class: 'bk-page-head bk-art-head' }, [
            button('Back', { iconName: 'fa-arrow-left', className: 'bk-back', onclick: () => actions.back() }),
            h('div', { class: 'bk-art-titles' }, [
                heading('Packs', 1, 'bk-heading'),
                summaryText,
            ]),
        ]),
        downloadAll.element,
        status,
        recommendHost,
        sectionTitle('Table and Game Masters'),
        coreList,
        sectionTitle('Genre chapters'),
        genreList,
        sectionTitle('Story pictures'),
        storyList,
        sectionTitle('Music'),
        musicList,
        sectionTitle('Sound effects'),
        sfxList,
        creditsSection,
    ]);
    element.querySelector('h1')?.setAttribute('id', 'bk-art-packs-title');
    void actions.loadStyles?.();

    function setStatus(message) {
        status.textContent = message || '';
    }

    async function loadAudio() {
        const [optional, list] = await Promise.all([
            api.call('GET', '/assets/optional'),
            api.call('GET', '/audio/credits'),
        ]);
        optionalMeta = optional || null;
        audioPacks = (optional?.packs || []).filter(pack => pack.type === 'audio');
        credits = list;
    }

    async function refresh() {
        const [art] = await Promise.all([api.artPacks(), loadAudio()]);
        catalogue = art;
        render();
    }

    function packApi(chapter) {
        if (chapter.type !== 'audio') {
            return { download: () => api.downloadArtPack(chapter.id), remove: () => api.deleteArtPack(chapter.id) };
        }
        return {
            download: () => api.call('POST', `${AUDIO_PATH}${chapter.id}/download`, {}),
            remove: () => api.call('DELETE', `${AUDIO_PATH}${chapter.id}`),
        };
    }

    async function download(chapter) {
        if (activeDownloads.has(chapter.id)) return;
        activeDownloads.add(chapter.id);
        confirming = '';
        setStatus(`Downloading ${chapter.title}...`);
        render();
        try {
            await packApi(chapter).download();
            await refresh();
            void downloadAll.refresh();
            setStatus(`${chapter.title} is installed.`);
            actions.onChange?.(catalogue);
        } catch (error) {
            setStatus(error?.message || `Could not download ${chapter.title}. Try again.`);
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
            element.querySelector(`[data-bk-pack-remove="${chapter.id}"]`)?.focus();
            return;
        }
        busyDelete = chapter.id;
        confirming = '';
        setStatus(`Removing ${chapter.title}...`);
        render();
        try {
            await packApi(chapter).remove();
            await refresh();
            void downloadAll.refresh();
            setStatus(`${chapter.title} was removed.`);
            actions.onChange?.(catalogue);
        } catch (error) {
            setStatus(error?.message || `Could not remove ${chapter.title}. Try again.`);
        } finally {
            busyDelete = '';
            render();
        }
    }

    function chapterCard(chapter, { highlighted = false } = {}) {
        const audio = chapter.type === 'audio';
        const downloading = activeDownloads.has(chapter.id);
        const removing = busyDelete === chapter.id;
        const zipBytes = Number(chapter.bytes ?? chapter.zipBytes ?? 0);
        const diskBytes = Number(chapter.installedBytes || chapter.bytes || chapter.unpackedBytes || 0);
        const sizeLabel = chapter.installed
            ? `${formatBytes(diskBytes)} on disk`
            : `${formatBytes(zipBytes)} download`;
        const unit = audio ? (chapter.id.startsWith('audio-music-') ? 'tracks' : 'sounds') : 'illustrations';
        const meta = [chapter.assetCount ? `${chapter.assetCount} ${unit}` : '', chapter.available === false ? 'Not published yet' : sizeLabel].filter(Boolean).join(' · ');
        const kind = audio ? 'audio' : 'art';

        let controls;
        if (chapter.installed) {
            controls = [
                h('span', { class: 'bk-badge bk-art-installed' }, [icon('fa-circle-check'), h('span', { text: 'Installed' })]),
                button(confirming === chapter.id ? 'Remove pack?' : 'Remove', {
                    iconName: 'fa-trash-can',
                    className: `bk-art-remove bk-${kind}-remove`,
                    disabled: removing || downloading,
                    [`data-bk-${kind}-remove`]: chapter.id,
                    'data-bk-pack-remove': chapter.id,
                    'data-bk-confirming': confirming === chapter.id ? 'true' : null,
                    onclick: () => void remove(chapter),
                }),
            ];
        } else {
            controls = [
                button(downloading ? 'Downloading...' : 'Download', {
                    variant: 'primary',
                    iconName: downloading ? 'fa-spinner' : 'fa-download',
                    className: audio ? 'bk-audio-download' : 'bk-art-download',
                    disabled: downloading || chapter.available === false,
                    [`data-bk-${kind}-download`]: chapter.id,
                    onclick: () => void download(chapter),
                }),
            ];
        }

        return h('article', {
            class: audio ? 'bk-art-card bk-audio-card' : 'bk-art-card',
            dataset: {
                [audio ? 'bkAudioChapter' : 'bkArtChapter']: chapter.id,
                bkInstalled: chapter.installed ? 'true' : 'false',
                bkHighlighted: highlighted ? 'true' : 'false',
                bkAvailable: chapter.available === false ? 'false' : 'true',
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
        clear(storyList);
        clear(musicList);
        clear(sfxList);
        const chapters = Array.isArray(catalogue?.packs)
            ? catalogue.packs
            : (Array.isArray(catalogue?.chapters) ? catalogue.chapters : []);
        const all = [...chapters, ...audioPacks];
        const installedCount = all.filter(item => item.installed).length;
        const installedBytes = all.reduce((sum, item) => sum + (item.installed ? Number(item.installedBytes || item.bytes || 0) : 0), 0);
        const artV = optionalMeta?.artVersion || catalogue?.version || catalogue?.artVersion || '';
        const audioV = optionalMeta?.audioVersion || credits?.version || '';
        const version = [artV && `Art v${artV}`, audioV && `Audio v${audioV}`].filter(Boolean).join(' · ');
        const fmt = v => (/^\d/.test(v) ? `v${v}` : v);
        const kept = [
            ['art', optionalMeta?.otherInstalledVersions?.art || catalogue?.otherInstalledVersions],
            ['audio', optionalMeta?.otherInstalledVersions?.audio],
        ].filter(([, list]) => list?.length).map(([kind, list]) => `${kind} ${list.map(e => fmt(String(e.version || ''))).join(', ')}`);
        summaryText.textContent = [
            `${installedCount} of ${all.length} installed`,
            installedBytes ? `${formatBytes(installedBytes)} on disk` : 'Core art and sounds bundled',
            version,
            kept.length ? `Kept on disk: ${kept.join(' and ')}` : '',
        ].filter(Boolean).join(' · ');

        if (highlightChapter && highlightChapter !== 'credits') {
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
            ({ core: coreList, stories: storyList }[groupFor(chapter)] ?? genreList).append(card);
        }
        for (const pack of audioPacks) {
            const card = chapterCard(pack, { highlighted: pack.id === highlightChapter });
            (pack.id.startsWith('audio-music-') ? musicList : sfxList).append(card);
        }
        if (!audioPacks.length) musicList.append(h('p', { class: 'bk-quiet', text: 'Loading music packs...' }));
        if (credits) creditsBody.replaceChildren(...renderCredits(credits));
    }

    render();
    void loadAudio().then(() => {
        render();
        if (highlightChapter === 'credits') {
            const group = creditsSection.querySelector('.bk-credits-group');
            if (group) group.open = true;
            creditsSection.scrollIntoView?.({ block: 'start' });
        }
    }).catch(error => {
        musicList.replaceChildren(h('p', { class: 'bk-quiet', text: error?.message || 'Could not load sound packs.' }));
        creditsBody.replaceChildren(h('p', { class: 'bk-quiet', text: 'Could not load credits.' }));
    });
    return element;
}
