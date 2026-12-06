// The composer focus that follows a chat load waits a moment for the page to settle, then sends a
// click through the composer. A reader who has already pressed a key, touched the screen or scrolled
// in that moment has chosen where their attention is: that click reaches every document click
// handler and closes what they just opened, such as a message's More menu.
// Dependency-free so the core script and its unit tests share one implementation.

const INPUTS = ['pointerdown', 'touchstart', 'keydown', 'wheel'];
let inputCount = 0;
let watching = false;

function watch(target) {
    if (watching || !target?.addEventListener) return;
    watching = true;
    const mark = () => { inputCount++; };
    for (const type of INPUTS) target.addEventListener(type, mark, { capture: true, passive: true });
}

/** How many inputs the reader had given when the chat finished loading; pass it to hasReaderInputSince. */
export function stampChatOpenFocus(target = globalThis.document) {
    watch(target);
    return inputCount;
}

/** Whether the reader gave any input after the stamp. Clicks sent by scripts do not count. */
export function hasReaderInputSince(stamp) {
    return inputCount !== stamp;
}
