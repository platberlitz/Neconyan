/* global window */
/** Exercise the explicit background path; ordinary composer sends are browser-first. */
export async function startNativeReply(page, type = 'normal') {
    await page.evaluate(type => {
        // Observe the start separately: Chromium can report 'Promise was collected'
        // (surfacing as a false 'Execution context was destroyed') when DevTools
        // awaits this evaluation while the reply starts on the same page.
        const state = window.__startNativeReply = { done: false, error: null };
        (async () => {
            const core = await import('/script.js');
            if (type === 'swipe') {
                const { SWIPE_DIRECTION } = await import('/scripts/constants.js');
                void core.swipe(null, SWIPE_DIRECTION.RIGHT, { generationOptions: { skipNativeRoleplay: false } });
            } else {
                void core.Generate(type, { skipNativeRoleplay: false });
            }
        })().then(() => { state.done = true; }, error => {
            state.error = error?.stack || error?.message || String(error);
            state.done = true;
        });
    }, type);
    try {
        await page.waitForFunction(() => window.__startNativeReply?.done === true);
        const error = await page.evaluate(() => window.__startNativeReply.error);
        if (error) throw new Error(error);
    } finally {
        await page.evaluate(() => { delete window.__startNativeReply; }).catch(() => {});
    }
}
