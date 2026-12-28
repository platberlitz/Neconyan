// The one rule against handover cues: lines whose only job is to pass the turn to
// the player. Every prompt that writes story text or spoken lines carries it, in
// play and in the Maker. compilePrompt adds it in the closing recap, which is never
// trimmed; a module with its own system prompt puts it there itself.

export const NO_HANDOVER = 'No handover cues, in narration or in spoken lines: the closing beat never passes the turn to the player. That rules out a question or look aimed at them, "Well?", "Your call", "So, what\'s the plan?", "What do you do?", people waiting or turning to them, expectant silence, a recap of the choices and a list of options. End on a remark, action, reaction, consequence or discovery of its own, and stop there, before any decision, word or deed that belongs to the player. A question between characters stays when it has its own story content and is not that closing beat.';

/** For the writers that also fill in the game's own labels, such as the question above the choices. */
export const GAME_LABELS_STAY = 'The game\'s own labels stay as the task asks for them: the question above the choices, the answers and actions offered, and what the player can ask people.';
