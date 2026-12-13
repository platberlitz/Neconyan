// Live streaming story preview rendered inside the working status card.
// Uses isolated Text nodes only (never innerHTML) and never touches saved
// campaign state or enables action buttons before the authoritative commit.

export function createLiveStoryPresenter(container) {
    const beats = new Map();
    let rulingEl = null;
    let beatsEl = null;

    function ensureRuling(text) {
        if (!text) {
            rulingEl?.remove();
            rulingEl = null;
            return;
        }
        if (!rulingEl) {
            rulingEl = document.createElement('p');
            rulingEl.className = 'bk-ruling bk-ruling-check';
            container.prepend(rulingEl);
        }
        rulingEl.textContent = String(text);
    }

    function ensureBeatsBox() {
        if (!beatsEl) {
            beatsEl = document.createElement('div');
            beatsEl.className = 'bk-narration';
            container.append(beatsEl);
        }
        return beatsEl;
    }

    function clearBeats() {
        beats.clear();
        beatsEl?.remove();
        beatsEl = null;
    }

    function ensureBeat(index, { kind = 'narrate', speaker = null, speakerName = null } = {}) {
        let entry = beats.get(index);
        if (entry) return entry;
        const p = document.createElement('p');
        let speakerEl = null;
        const label = String(speakerName || (kind === 'player' ? 'You' : speaker) || '').trim();
        if ((kind === 'say' || kind === 'player') && label) {
            speakerEl = document.createElement('strong');
            speakerEl.className = 'bk-ruling-check';
            speakerEl.textContent = `${label}: `;
            p.append(speakerEl);
        }
        const textNode = document.createTextNode('');
        p.append(textNode);
        ensureBeatsBox().append(p);
        entry = { index, kind, speaker, speakerName: label, element: p, speakerEl, textNode };
        beats.set(index, entry);
        return entry;
    }

    function syncVisibility() {
        const hasContent = Boolean(rulingEl) || beats.size > 0;
        container.hidden = !hasContent;
        container.dataset.bkLiveStory = hasContent ? 'active' : 'idle';
    }

    function apply(event) {
        if (!event || typeof event !== 'object') return false;
        const type = event.type;
        if (type === 'story-start') {
            clearBeats();
            ensureRuling(event.rulingSummary || '');
        } else if (type === 'story-reset') {
            clearBeats();
        } else if (type === 'beat-start') {
            const idx = Number.isInteger(event.beatIndex) ? event.beatIndex : beats.size;
            ensureBeat(idx, { kind: event.kind, speaker: event.speaker, speakerName: event.speakerName });
        } else if (type === 'story-chunk') {
            const idx = Number.isInteger(event.beatIndex) ? event.beatIndex : Math.max(0, beats.size - 1);
            const entry = ensureBeat(idx, {});
            if (typeof event.delta === 'string' && event.delta.length) {
                entry.textNode.appendData(event.delta);
            }
        } else if (type === 'beat-end') {
            const idx = Number.isInteger(event.beatIndex) ? event.beatIndex : Math.max(0, beats.size - 1);
            const entry = ensureBeat(idx, { kind: event.kind, speaker: event.speaker, speakerName: event.speakerName });
            if (typeof event.text === 'string') {
                entry.textNode.data = event.text;
            }
        } else if (type === 'story-snapshot') {
            clearBeats();
            ensureRuling(event.rulingSummary || '');
            if (Array.isArray(event.beats)) {
                for (const beat of event.beats) {
                    const idx = Number.isInteger(beat?.beatIndex) ? beat.beatIndex : beats.size;
                    const entry = ensureBeat(idx, { kind: beat?.kind, speaker: beat?.speaker, speakerName: beat?.speakerName });
                    entry.textNode.data = String(beat?.text || '');
                }
            }
        }
        syncVisibility();
        return !container.hidden;
    }

    function clear() {
        clearBeats();
        ensureRuling('');
        syncVisibility();
    }

    return {
        apply,
        clear,
        hasContent: () => !container.hidden,
    };
}
