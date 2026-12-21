// Layer A narration checks (plan 6.9): re-exported from narration-verify.js
// so existing callers stay stable while narration-verify.js holds the full
// deterministic verifier.

export {
    findDeadActorAlive,
    findInventedRollError,
    findPersonaSpeechInNarration,
    findSpokenActionObeyed,
    hasJsonLeak,
    hasThinkingLeak,
    repairHintFor,
    verifyNarration,
    verifyNarrationText,
} from './narration-verify.js';
