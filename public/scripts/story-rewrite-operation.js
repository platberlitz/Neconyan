import { capturePagePrompts } from './neconyan-conversation/roleplay-workflows.js';
import { confirmedRoleplayChat } from './roleplay-save-chain.js';
import { getOperationClient } from './operations-client.js';
import { matchesRewriteKey, rewriteDigest } from './story-rewrite-evidence.js';
import { uuidv4 } from './utils.js';
import { flushDebouncedMetadataSave } from './extensions.js';
import { STORY_SUMMARIES_KEY } from './story-prompt-keys.js';

/** One saved-solo quiet request. The retained body stays tied to the original selection and controls. */
export async function runStoryRewrite({ storyRewrite, prompt, maxTokens, locator, prompts, signal, validate, runAcknowledged, acknowledge }) {
    const { summary, profileId, ...choice } = storyRewrite;
    const current = () => { signal?.throwIfAborted(); validate(); };
    current();
    const pendingSave = flushDebouncedMetadataSave();
    if (pendingSave) {
        const saved = await pendingSave;
        current();
        if (saved !== true) throw new Error('Save this solo chat before rewriting with story chat context.');
    }
    const source = confirmedRoleplayChat(locator);
    if (!source) throw new Error('Save this solo chat before rewriting with story chat context.');
    let reason;
    const page = await capturePagePrompts('story.rewrite', issue => { reason = issue; });
    current();
    if (!page) throw new Error(`The saved connection cannot reproduce this page prompt (${reason}). Choose Follow active or turn off story chat context.`);
    const summaryKey = STORY_SUMMARIES_KEY;
    const captured = page.filter(item => item.key !== summaryKey);
    if (summary) captured.push({ key: summaryKey, position: 0, depth: 0, role: 'system', content: summary });
    captured.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    const pageSignature = () => JSON.stringify(Object.entries(prompts).filter(([, entry]) => entry?.value?.trim())
        .map(([key, item]) => [key, item.value, item.position, item.depth, item.role, item.scan]));
    const originalPage = pageSignature();
    const check = () => {
        current();
        if (JSON.stringify(confirmedRoleplayChat(locator)) !== JSON.stringify(source) || pageSignature() !== originalPage) throw new Error('The saved story or its page prompts changed. Select the passage again.');
    };
    const input = { locator, prompt, profileId, maxTokens, storyRewrite: { ...choice, page: captured, source } };
    const original = JSON.stringify(input);
    const digest = await rewriteDigest(input);
    // An unconfirmed attempt still owns this selection if only its saved revision or page controls changed.
    const scope = 'story-rewrite:' + await rewriteDigest([locator, source.instanceId, choice.owner, choice.epoch, profileId, choice.target, prompt]);
    const client = await getOperationClient();
    check();
    const key = client.hasPending(scope) ? client.pendingKey(scope) : digest + '-' + uuidv4();
    if (!matchesRewriteKey(key, digest)) {
        throw new Error('The pending rewrite does not match this request. Review the earlier rewrite in Jobs.');
    }
    function validateSubmission(body, retainedKey) {
        check();
        const { acknowledgement, kind, key: bodyKey, ...actual } = body ?? {};
        if (key !== retainedKey || bodyKey !== key
            || kind !== 'quiet-generation' || acknowledgement?.account !== choice.owner || JSON.stringify(actual) !== original) {
            throw new Error('The retained rewrite belongs to a different selection. Review it in Jobs.');
        }
    }
    const record = await runAcknowledged(client, 'quiet-generation', input, { scope, key, signal, validateSubmission,
        prepareInput: async (body, force) => {
            check();
            const acknowledgement = await acknowledge(force);
            check();
            return { ...body, acknowledgement };
        } });
    check();
    if (record?.key !== key || record?.kind !== 'quiet-generation') throw new Error('The retained rewrite belongs to a different selection. Review it in Jobs.');
    return String(record?.result?.text ?? '');
}
