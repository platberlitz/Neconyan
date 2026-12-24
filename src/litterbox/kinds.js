import { agentKind } from './agent-kind.js';
import { lorebookKind, presetKind } from './authoring-kinds.js';
import { characterKind } from './character-kind.js';
import { chatKind } from './chat-kind.js';
import { conversationKind } from './conversation-kind.js';
import { groupKind } from './group-kind.js';
import { backgroundKind, personaKind } from './media-kinds.js';
import { resumeRestoreLocked } from './restore.js';
import { storyKind } from './story-kind.js';

const kinds = {
    lorebook: lorebookKind, preset: presetKind, character: characterKind, chat: chatKind, 'group-chat': chatKind, group: groupKind,
    persona: personaKind, background: backgroundKind, 'conversation-dm': conversationKind, 'conversation-group': conversationKind,
    agent: agentKind, 'agent-group': agentKind, story: storyKind,
};

export { forgetReturnedAgentLocked, moveAgentRecordLocked } from './agent-kind.js';
export { beginCharacterDeleteLocked, captureCharacter, finishCharacterDeleteLocked } from './character-kind.js';
export { beginChatDeleteLocked, captureChat, finishChatDeleteLocked } from './chat-kind.js';
export { moveConversationThreads } from './conversation-kind.js';
export { beginGroupDeleteLocked, captureGroup, finishGroupDeleteLocked, groupExists } from './group-kind.js';
export { beginMediaDeleteLocked, captureBackground, capturePersona, finishMediaDeleteLocked } from './media-kinds.js';
export {
    beginStoryDeleteLocked, captureStory, noteLorebookDeletedForStoriesLocked, relinkLitterboxStoriesLocked, removeStoryFilesLocked,
} from './story-kind.js';

/** How each kind of item is restored, recovered after a crash and tidied up when it is deleted for good. */
export const LITTERBOX_KIND_HOOKS = Object.freeze(Object.fromEntries(Object.entries(kinds).map(([name, kind]) => [
    name, Object.freeze({ resumeRestoreLocked: (lease, item, context) => resumeRestoreLocked(lease, item, kind, context), ...kind }),
])));
