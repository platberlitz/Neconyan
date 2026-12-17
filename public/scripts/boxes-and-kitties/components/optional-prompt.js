import { button, h, icon } from '../ui.js';
import { formatSize } from './download-all.js';

let pending = null;

export async function mountOptionalPrompt({ state, audio, loadStyles, nav = {} }) {
    const hall = state?.root?.querySelector('.bk-hall');
    if (!hall || hall.querySelector('.bk-optional-prompt') || pending === hall || typeof nav.packs !== 'function') return null;
    pending = hall;
    try {
        const catalogue = await state.api.call('GET', '/assets/optional');
        const version = catalogue?.catalogueVersion || '';
        const remaining = Number(catalogue?.totals?.remainingPacks) || 0;
        const job = catalogue?.job?.state;
        if (!hall.isConnected || !remaining || job === 'running' || job === 'paused') return null;
        if (audio.settings().optionalAssetsPromptDismissed === version) return null;
        await loadStyles?.();
        if (!hall.isConnected || hall.querySelector('.bk-optional-prompt')) return null;
        const prompt = h('aside', { class: 'bk-optional-prompt', 'aria-label': 'Optional packs', dataset: { bkOptionalPrompt: version } }, [
            icon('fa-cloud-arrow-down', 'bk-optional-icon'),
            h('p', { class: 'bk-optional-text', text: `Optional pictures, sprites and music are available (${formatSize(catalogue.totals.remainingBytes)}).` }),
            h('div', { class: 'bk-optional-actions' }, [
                button('Download all', { variant: 'primary', className: 'bk-optional-go', onclick: () => nav.packs('') }),
                button('Not now', {
                    variant: 'menu',
                    className: 'bk-optional-later',
                    onclick: () => {
                        audio.update({ optionalAssetsPromptDismissed: version });
                        prompt.remove();
                        hall.querySelector('.bk-new-game')?.focus();
                    },
                }),
            ]),
        ]);
        const head = hall.querySelector('.bk-hall-head');
        if (head) head.after(prompt);
        else hall.prepend(prompt);
        return prompt;
    } catch {
        return null;
    } finally {
        if (pending === hall) pending = null;
    }
}
