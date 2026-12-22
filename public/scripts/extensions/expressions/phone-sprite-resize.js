export const PHONE_SPRITE_MIN = 16;
export const PHONE_SPRITE_MAX = 45;
export const PHONE_SPRITE_DEFAULT = 28;
export const PHONE_SPRITE_WIDTH = '--nn-phone-sprite-width';
const MIN_TEXT_WIDTH = 140;
const TEXT_GAP = 12;

/** Share of the chat width, kept readable beside at least `minTextWidth` pixels of text. */
export function clampPhoneSpriteSize(percent, chatWidth = 0, minTextWidth = MIN_TEXT_WIDTH) {
    const number = Number(percent);
    const wanted = percent === null || percent === '' || !Number.isFinite(number) ? PHONE_SPRITE_DEFAULT : number;
    const room = chatWidth > 0 ? Math.floor((chatWidth - minTextWidth - TEXT_GAP) / chatWidth * 100) : PHONE_SPRITE_MAX;
    return Math.round(Math.max(PHONE_SPRITE_MIN, Math.min(PHONE_SPRITE_MAX, room, wanted)));
}

/** Dragging towards the text grows the picture, whichever side it stands on. */
export function sizeFromDrag(startPercent, deltaX, chatWidth, side) {
    const change = chatWidth > 0 ? deltaX / chatWidth * 100 : 0;
    return clampPhoneSpriteSize(startPercent + (side === 'right' ? -change : change), chatWidth);
}

export function getPhoneSpriteSide(value) {
    return value === 'right' ? 'right' : 'left';
}

/** Messages with a picture on screen, or within one screen below it. */
function nearbyBlocks() {
    const limit = window.innerHeight * 2;
    return [...document.querySelectorAll('#chat .mes_block:has(> .neconyan-mobile-expression)')].filter(block => {
        const { top, bottom } = block.getBoundingClientRect();
        return bottom > 0 && top < limit;
    });
}

/**
 * Tapping a mood picture in the chat opens its size handle and side buttons.
 * @param {{ get: () => { size: number, side: string }, preview: (size: number) => void, save: (change: { size?: number, side?: string }) => void, label: (text: string) => string }} host
 */
export function bindPhoneSpriteResize({ get, preview, save, label }) {
    let open = null;

    function close({ focus = false } = {}) {
        if (!open) return;
        const portrait = open;
        open = null;
        portrait.classList.remove('is-resizing');
        portrait.setAttribute('aria-expanded', 'false');
        portrait.querySelector('.neconyan-sprite-handle')?.remove();
        portrait.querySelector('.neconyan-sprite-bar')?.remove();
        if (focus) portrait.focus({ preventScroll: true });
    }

    function syncSide() {
        const { side } = get();
        open?.querySelectorAll('[data-side]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.side === side)));
    }

    /** The size on screen, which a narrow chat style can hold below the saved one. */
    function shownSize(size) {
        const width = open?.getBoundingClientRect().width;
        return width ? Math.min(size, clampPhoneSpriteSize(width / window.innerWidth * 100)) : size;
    }

    function drag(handle) {
        let start = null;
        let moved = false;
        let frame = 0;
        let size = 0;
        let blocks = [];
        // One write on the chat restyles every message, which stutters in a long chat, so a drag only touches what can be seen.
        const draw = () => {
            frame = 0;
            for (const block of blocks) block.style.setProperty(PHONE_SPRITE_WIDTH, `${size}vw`);
        };
        const stop = commit => {
            if (!start) return;
            start = null;
            cancelAnimationFrame(frame);
            frame = 0;
            if (commit) draw();
            const shown = shownSize(size);
            const top = open?.getBoundingClientRect().top;
            for (const block of blocks) block.style.removeProperty(PHONE_SPRITE_WIDTH);
            blocks = [];
            if (!commit) return;
            save({ size: shown });
            // Messages above the screen change height only now, so hold the picture where the finger left it.
            const chat = document.querySelector('#chat');
            if (open && chat) chat.scrollTop += open.getBoundingClientRect().top - top;
        };
        handle.addEventListener('pointerdown', event => {
            if (event.button) return;
            event.preventDefault();
            event.stopPropagation();
            size = shownSize(get().size);
            moved = false;
            start = { x: event.clientX, size, width: document.querySelector('#chat')?.clientWidth || window.innerWidth };
            blocks = nearbyBlocks();
            handle.setPointerCapture(event.pointerId);
        });
        handle.addEventListener('pointermove', event => {
            if (!start) return;
            moved = true;
            size = sizeFromDrag(start.size, event.clientX - start.x, start.width, get().side);
            frame ||= requestAnimationFrame(draw);
        });
        handle.addEventListener('pointerup', () => stop(moved));
        handle.addEventListener('pointercancel', () => stop(false));
        handle.addEventListener('lostpointercapture', () => stop(false));
        // A drag on the handle must not also count as a swipe between replies.
        for (const type of ['touchstart', 'touchmove']) handle.addEventListener(type, event => event.stopPropagation(), { passive: true });
        handle.addEventListener('keydown', event => {
            // Sideways keys follow the drag, which grows the picture towards the text.
            const towardsText = get().side === 'right' ? -1 : 1;
            const step = { ArrowLeft: -towardsText, ArrowRight: towardsText, ArrowUp: 1, ArrowDown: -1 }[event.key];
            if (!step) return;
            event.preventDefault();
            event.stopPropagation();
            const next = clampPhoneSpriteSize(shownSize(get().size) + step * 2, document.querySelector('#chat')?.clientWidth);
            preview(next);
            save({ size: shownSize(next) });
        });
    }

    function show(portrait) {
        close();
        open = portrait;
        portrait.classList.add('is-resizing');
        portrait.setAttribute('aria-expanded', 'true');
        const handle = document.createElement('button');
        handle.type = 'button';
        handle.className = 'neconyan-sprite-handle';
        handle.setAttribute('aria-label', label('Drag to resize the mood pictures'));
        const grip = document.createElement('i');
        grip.className = 'fa-solid fa-up-right-and-down-left-from-center';
        grip.setAttribute('aria-hidden', 'true');
        handle.append(grip);
        drag(handle);
        const bar = document.createElement('div');
        bar.className = 'neconyan-sprite-bar';
        bar.setAttribute('role', 'group');
        bar.setAttribute('aria-label', label('Sprite side'));
        for (const [name, side] of [['Left', 'left'], ['Right', 'right'], ['Done', '']]) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label(name);
            if (side) button.dataset.side = side;
            button.addEventListener('click', event => {
                event.stopPropagation();
                if (!side) return close({ focus: true });
                save({ side });
                syncSide();
            });
            bar.append(button);
        }
        portrait.append(handle, bar);
        syncSide();
    }

    document.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest('.neconyan-sprite-handle, .neconyan-sprite-bar')) return;
        const portrait = target?.closest('#chat .neconyan-mobile-expression.has-expression');
        if (portrait && portrait !== open) show(portrait);
        else close();
    });
    document.addEventListener('keydown', event => {
        if (!(event.target instanceof Element) || !event.target.matches('.neconyan-mobile-expression')) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        if (event.target === open) close();
        else show(event.target);
    });
    document.addEventListener('focusin', event => {
        if (open && event.target instanceof Element && event.target.closest('#send_form')) close();
    });
    return { close };
}
