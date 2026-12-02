/** Account preferences are projected into drafts for browser and server requests.
 * Only this allowlist is shared; character text, sources and request state stay local.
 */
const WRITING_KEYS = ['prompts', 'connection', 'targets', 'nsfw', 'mode', 'custom', 'formatInstruction', 'plistDestination', 'dossierFields', 'askQuestionsFirst', 'userInstructions'];

/** Cards opened from the library keep their own author; new drafts and cards without one use the account's Creator name. */
export function creatorUsesAccountName(draft) {
    return !draft.source?.avatar || !String(draft.card?.data?.creator ?? '').trim();
}

/** A library card's author only becomes the account's Creator name when the author picks it on purpose (`shareCreator`). */
export function creatorGlobalSettings(draft, { previous = null, shareCreator = !draft.source?.avatar } = {}) {
    return {
        style: draft.style || 'plain',
        writing: structuredClone(Object.fromEntries(WRITING_KEYS.filter(key => Object.hasOwn(draft.writing ?? {}, key)).map(key => [key, draft.writing[key]]))),
        portraitGuidelines: draft.portraitGuidelines ?? '',
        portraitSupportsNegative: draft.portraitSupportsNegative === true,
        creator: shareCreator ? draft.card.data.creator ?? '' : previous?.creator ?? '',
    };
}

export function applyCreatorGlobalSettings(draft, settings) {
    if (!settings) return draft;
    draft.style = settings.style || 'plain';
    draft.writing ??= {};
    for (const key of WRITING_KEYS) {
        if (Object.hasOwn(settings.writing ?? {}, key)) draft.writing[key] = structuredClone(settings.writing[key]);
        else delete draft.writing[key];
    }
    draft.portraitGuidelines = settings.portraitGuidelines ?? '';
    draft.portraitSupportsNegative = settings.portraitSupportsNegative === true;
    if (creatorUsesAccountName(draft)) {
        draft.card.data.creator = settings.creator ?? '';
        if (Object.hasOwn(draft.card, 'creator')) draft.card.creator = draft.card.data.creator;
    }
    return draft;
}
