import { button, h, icon, sectionTitle } from '../ui.js';

const SLIDERS = Object.freeze([
    ['master', 'Master volume'],
    ['music', 'Music volume'],
    ['sfx', 'Sound effects volume'],
]);

const SWITCHES = Object.freeze([
    ['musicEnabled', 'Music'],
    ['sfxEnabled', 'Sound effects'],
    ['fewerSounds', 'Fewer sounds'],
]);

let panelCount = 0;

function creditLine(track) {
    const credit = track?.credit;
    if (!credit) return null;
    const parts = [credit.author ? `By ${credit.author}` : '', credit.licenceTitle || credit.licence || ''].filter(Boolean);
    const text = h('span', { text: parts.join(' · ') });
    const link = credit.sourceUrl ? h('a', {
        class: 'bk-sound-source',
        href: credit.sourceUrl,
        target: '_blank',
        rel: 'noopener noreferrer',
        text: 'Source',
    }) : null;
    return h('p', { class: 'bk-quiet bk-sound-credit', dataset: { bkSoundCredit: credit.licence || '' } }, [text, link ? ' · ' : null, link]);
}

export function renderAudioControls({ audio, host, openPacks, compact = false } = {}) {
    const id = `bk-sound-${++panelCount}`;
    const muteButton = button('Mute sound', {
        variant: 'menu',
        iconName: 'fa-volume-high',
        className: 'bk-sound-mute',
        dataset: { bkSoundMute: 'true' },
    });
    audio.bindMute(muteButton);

    const fill = range => range.style.setProperty?.('--bk-sound-fill', `${range.value}%`);
    const sliders = SLIDERS.map(([key, label]) => {
        const output = h('output', { class: 'bk-sound-value', for: `${id}-${key}` });
        const range = h('input', {
            id: `${id}-${key}`,
            class: 'bk-sound-range',
            type: 'range',
            min: '0',
            max: '100',
            step: '5',
            dataset: { bkSoundLevel: key },
        });
        range.addEventListener('input', () => {
            output.textContent = `${range.value}%`;
            fill(range);
            audio.update({ [key]: Number(range.value) }, { save: false });
        });
        range.addEventListener('change', () => audio.update({ [key]: Number(range.value) }));
        const field = h('div', { class: 'bk-sound-field' }, [
            h('label', { class: 'bk-sound-label', for: range.id, text: label }),
            range,
            output,
        ]);
        return { key, range, output, field };
    });

    const switches = SWITCHES.map(([key, label]) => {
        const box = h('input', { type: 'checkbox', class: 'bk-sound-check', dataset: { bkSoundToggle: key } });
        box.addEventListener('change', () => audio.update({ [key]: box.checked }));
        const field = h('label', { class: 'bk-sound-switch' }, [box, h('span', { text: label })]);
        return { key, box, field };
    });

    const nowTitle = h('p', { class: 'bk-sound-track', dataset: { bkSoundNow: 'true' } });
    const nowMood = h('p', { class: 'bk-quiet bk-sound-mood' });
    const nowCredit = h('div', { class: 'bk-sound-credit-host' });
    const hint = h('p', { class: 'bk-quiet bk-sound-hint', role: 'status', 'aria-live': 'polite' });
    const testButton = button('Play a test sound', {
        variant: 'menu',
        iconName: 'fa-bell',
        className: 'bk-sound-test',
        onclick: async () => {
            const played = await audio.test('success');
            hint.textContent = played ? '' : 'Sound is muted or not ready yet. Tap anywhere on the page, then try again.';
        },
    });
    const packsButton = openPacks ? button('Packs and credits', {
        variant: 'menu',
        iconName: 'fa-box-open',
        className: 'bk-sound-packs',
        onclick: () => openPacks(),
    }) : null;

    const voices = h('div');
    audio.voice?.().then(voice => voices.replaceChildren(voice.controls()), () => {});
    const spot = h('div');
    let stopSpot = null;
    if (document.querySelector('[data-bk-spotify]')) import('../audio/spotify.js').then(mod => { stopSpot = mod.renderSpotifyCard(audio, spot); }, () => {});
    const element = h('div', { class: compact ? 'bk-sound-controls bk-sound-compact' : 'bk-sound-controls', dataset: { bkSoundControls: 'true' } }, [
        h('div', { class: 'bk-sound-row' }, [muteButton, testButton]),
        h('div', { class: 'bk-sound-levels', role: 'group', 'aria-label': 'Volume' }, sliders.map(item => item.field)),
        h('div', { class: 'bk-sound-switches', role: 'group', 'aria-label': 'What plays' }, switches.map(item => item.field)),
        voices,
        h('section', { class: 'bk-sound-now', 'aria-label': 'Now playing' }, [
            sectionTitle('Now playing'),
            nowTitle,
            nowMood,
            nowCredit,
            spot,
        ]),
        hint,
        packsButton,
    ]);

    let seen = false;
    let unsubscribe = null;
    function sync(snap) {
        if (element.isConnected) seen = true;
        else if (seen) { unsubscribe?.(); stopSpot?.(); return; }
        const values = snap.settings;
        for (const item of sliders) {
            if (document.activeElement !== item.range) item.range.value = String(values[item.key]);
            item.output.textContent = `${item.range.value}%`;
            fill(item.range);
        }
        for (const item of switches) item.box.checked = Boolean(values[item.key]);
        element.dataset.bkSoundState = values.muted ? 'muted' : snap.unlocked ? 'on' : 'locked';
        const track = snap.track;
        nowTitle.textContent = track?.title || (snap.trackCount ? 'Nothing playing' : 'No music installed');
        nowMood.textContent = snap.moodTitle ? `Mood: ${snap.moodTitle}` : '';
        nowCredit.replaceChildren(...[creditLine(track)].filter(Boolean));
        if (!hint.textContent || snap.unlocked) {
            hint.textContent = snap.unlocked || values.muted ? '' : 'Sound starts after your first tap.';
        }
    }

    unsubscribe = audio.subscribe(sync);
    host?.append(element);
    return Object.freeze({ element, destroy: () => { unsubscribe(); stopSpot?.(); } });
}

export function openAudioPanel({ audio, trigger, host, openPacks } = {}) {
    const existing = host?.querySelector('dialog.bk-sound-sheet');
    if (existing) {
        existing.querySelector('.bk-sound-close')?.focus({ preventScroll: true });
        return null;
    }
    let controls = null;
    const dialog = h('dialog', { class: 'popup bk-sound-sheet', 'aria-labelledby': 'bk-sound-title' });
    const close = () => {
        controls?.destroy();
        if (dialog.open) dialog.close();
        dialog.remove();
        trigger?.focus?.({ preventScroll: true });
    };
    const closeButton = button('Close', {
        variant: 'menu',
        iconName: 'fa-xmark',
        className: 'bk-icon-btn bk-sound-close',
        'aria-label': 'Close sound settings',
        onclick: close,
    });
    const body = h('div', { class: 'bk-sound-body' });
    dialog.append(h('div', { class: 'bk-sound-panel' }, [
        h('header', { class: 'bk-sound-head' }, [
            icon('fa-music'),
            h('h2', { id: 'bk-sound-title', class: 'bk-heading bk-sound-heading', text: 'Sound' }),
            closeButton,
        ]),
        body,
    ]));
    controls = renderAudioControls({
        audio,
        host: body,
        compact: true,
        openPacks: openPacks ? () => { close(); openPacks(); } : null,
    });
    dialog.addEventListener('cancel', event => {
        event.preventDefault();
        close();
    });
    dialog.addEventListener('click', event => {
        if (event.target === dialog) close();
    });
    (host || document.body).append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', 'open');
    closeButton.focus({ preventScroll: true });
    return { dialog, close };
}
