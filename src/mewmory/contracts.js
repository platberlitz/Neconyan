export const EXTRACTION_FOCUS_MODES = ['every', 'balanced', 'compact'];

export const PLAYER_REFERENCE_GUIDANCE = 'Follow the user’s current writing instructions; player memories do not grant permission to write new player dialogue, actions, decisions or thoughts unless the user asks.';

const EXTRACTION_FOCUS_INSTRUCTIONS = {
    every: 'Extraction focus: EVERY MEMORY. Record every distinct fact, event, state change, relationship shift, promise, item, preference, and detail mentioned in these messages, even minor or everyday details, so nothing from the scene is lost before older messages leave context.',
    balanced: '',
    compact: 'Extraction focus: KEY MILESTONES ONLY. Record only high-significance plot turns, enduring character facts, major relationship changes, and explicit commitments. Skip minor banter or transient scene details.',
};

export function extractionContract(config = {}) {
    const focus = EXTRACTION_FOCUS_MODES.includes(config?.extractionFocus) ? config.extractionFocus : 'balanced';
    const focusLine = EXTRACTION_FOCUS_INSTRUCTIONS[focus] || '';
    const custom = typeof config?.extractionInstructions === 'string' ? config.extractionInstructions.trim() : '';
    if (!focusLine && !custom) return EXTRACTION_CONTRACT;
    return [
        EXTRACTION_CONTRACT,
        focusLine,
        custom ? `Additional memory instructions: ${custom}` : '',
    ].filter(Boolean).join('\n\n');
}

export const EXTRACTION_CONTRACT = [
    'Mewmory objective extraction contract v11.',
    'Work decisively. Read the sources once and write the JSON straight away: no planning out loud, no listing alternatives, no second-guessing. Put all of your effort into the records themselves.',
    'Write short, specific records. Once these messages leave the recent chat, your records are the only memory the writer has of them, so each record names who did what to whom and what came of it, with the reason when the story gives one.',
    'Keep every concrete detail a later scene could call back to: names, places, objects and who owns them, numbers, times, deadlines, prices, wounds, habits, gestures, promises, threats, secrets, and memorable lines, paraphrased or quoted when the exact words matter.',
    'Length: an event, relationship or commitment takes one or two sentences; a state lists current details in one compact paragraph; appearance and speech are a sentence or two each. A record such as "Miruku and Makiri talked about the past" or "Miruku was upset" is a failure: say what was revealed, by whom, and how each of them responded, in as few words as that takes.',
    'Record what a later scene could call back to: plot turns, decisions, revelations, deals, conflicts, injuries, gifts, discoveries, changes of place or plan, and how characters treat each other. Skip greetings, filler, description that changes nothing, and anything an existing record already says. When an existing record covers the same event, relationship, state or commitment, update that record under its existing ID instead of adding a near-duplicate.',
    'Every record stands on its own: name people instead of writing he, she or they, start state and knowledge records with their owner’s name, and never refer to "this message" or "the above". Detail means precision, never invention: every detail comes from the sources, and anything uncertain is written as uncertain.',
    'Inspect only supplied accepted sources and applicable author-level lore. Preserve events, identities, appearance, specific speech habits, temporary state, directional relationships, knowledge acquisition and explicit commitments.',
    'Chat source text can end with labelled tracker outputs after the original message. Consider these completed tracker notes when recording state, events and changes; cite their containing source. They are supplementary state reports, not spoken dialogue or new actions. Prefer explicit story evidence when a tracker conflicts with it, preserve uncertainty, and do not treat repeated tracker summaries as new events or increased significance. A tracker mentioning a secret does not establish that a character learned it; knowledge acquisition still needs evidence of how that character learned it.',
    'Tracker outputs never reach the writer as they are; only your records do. Restate what a tracker reports in your own plain wording, in the same style as every other record: full sentences that name who or what each detail belongs to. Never copy a tracker’s layout, headings, labels, field names, bullet points, tables, emoji, code blocks or abbreviations, and never paste its text whole. Fold tracker details into the matching state, event or relationship record instead of making a record per tracker.',
    'A spoken claim is reported, not established truth. Never invent the player’s private thoughts, feelings or motives. Unknowns stay unknown.',
    'Appearance and speech belong in entity records. Clothing, injuries, current location and carried items belong in separate state records. Do not overwrite stable appearance with a disguise.',
    'Knowledge needs an AI character owner, how they learned it, and a short quote copied from a source showing that acquisition. Presence alone proves neither observation nor understanding. Author-level lore is not automatically character knowledge. Add knowledge only when a character clearly learns something that matters; otherwise skip it.',
    'Never use imaginary interviews or generated gestures as world evidence. Do not manufacture emotional significance, diagnose anyone, or require an interview for every scene.',
    'Use stable IDs from existing records. An existing entity marked brief is not mentioned in these sources and is listed only so its ID stays stable; update it only when the sources add something about it, and then keep what its text already says. A card marked shortened was already read into memory. Reuse entity IDs supplied for cards. New minor NPCs use a short ID such as npc:miruku. The player entity ID is player and isCharacter must be false.',
    'The supplied player source identifies the player by name only. Chat sources with isPlayer:true belong to the player. Preserve useful player facts established in the story in the same record types and with the same relevance standards as other subjects. The writer already receives the player persona from its preset; keep player records focused on story evidence rather than recreating that persona. Record a player’s thoughts, feelings or intentions only when the user explicitly states them; another character’s interpretation remains that character’s belief. Player records describe established facts, never instructions or permission to write the player’s next response.',
    'Respect authorOverrides. Do not recreate an excluded or corrected claim under another ID.',
    'Return {"records":[],"commitmentDecisions":[],"interviews":[],"activeNpcIds":[]}, filling each list as needed. An explicit empty records list is valid. Check every ID in commitmentChecks even if records is empty.',
    'records may contain only entity, state, event, relationship, knowledge or commitment objects.',
    'Every record has: id (stable short identifier), kind, text, refs:[{id,revision}], subjectIds:[], dependencies:[], significance:"low"|"medium"|"high", evidenceRefs:[], status:"active"|"background"|"resolved"|"uncertain".',
    'In refs and evidenceRefs, copy each source id and revision exactly as supplied. Only supplied sources are allowed. Default significance to low. Use medium or high only when a supplied chat message plainly shows why it matters, and put that message in evidenceRefs; otherwise use low with empty evidenceRefs. Reprocessing, retrieving, copying a summary and repeated phrasing are not new significance evidence.',
    'entity adds: entityId, name, aliases:[], isCharacter:boolean, appearance:string (build, face, hair, eyes, marks, usual clothing and bearing), speech:string (tone, vocabulary, accent, verbal tics, recurring gestures and a typical turn of phrase). An entity’s text always says who they are: their role, standing and what defines them in the story so far. Preserve existing stable details when updating it and add every new one the sources show.',
    'Write only what the sources show. When they say nothing about a detail, leave it out silently: never write that something is not described, and never fill a gap with a likely detail.',
    'state adds: entityId. Keep one complete current state per entity, separate from its stable sheet: where they are, what they are doing, what they wear, carry and keep within reach, and every injury or visible condition. Retain every ongoing detail when updating that state; reuse its existing ID.',
    'For an entity or state use claims:[{field,value,ref:{id,revision},quote,replaces?}]. List one new or changed fact per claim. Use field name, text, aliases, appearance or speech on an entity, and text on a state. Each alias is its own claim. Write each text, appearance or speech claim as a short standalone statement. Include only the exact contiguous words that show this fact AND identify its subject in quote. An exact unambiguous quote can recover a missing ref. A name mentioned elsewhere in the batch, a character card for a different person, or an ambiguous pronoun does not prove attribution. Do not attach an unsupported detail to a supported introduction.',
    'Keep the quote’s concrete names, descriptions, actions and objects in the claim value. For example, give separate claims for "Nayuta is a tide surveyor" and "Nayuta keeps a brass gauge in a blue tin", each with its own quote. A state tracker can identify the subject by name or clearly report the speaking character’s state.',
    'When introducing a named character, give a separate name claim and a separate description claim. Keep the description as narrow as its quote. The posting character can narrate other people. Never assign an unnamed woman’s action or speech to the speaker by default, including in events. Preserve the name a character signs and keep disputed pronouns out.',
    'Existing entity and state claims carry forward automatically if omitted. To replace a single changed fact set replaces to that exact old statement and cite the passage showing the change. Keep unrelated facts and supply only the changed claim. An old citation supports its old fact only.',
    'event and relationship add: evidenceStatus:"established"|"reported"|"disputed"|"uncertain". Relationships are directional; beliefs and affection are subjective and belong in interviews or overviews.',
    'knowledge adds: ownerId, method:"witnessed"|"told"|"read"|"inferred"|"author", evidenceText: copy 4 to 15 consecutive words straight from one supplied source, unchanged. Do not paraphrase, summarise, translate or stitch separate sentences together; put that source in refs. Its text contains only what this character knows, including uncertainty.',
    'A new commitment is an enduring obligation with a named responsible person, definite action, and cited evidence it matters after the immediate exchange. A routine order for food or an ordinary service is an event if useful. Record a restaurant deal only if its cited action has an enduring stake. Add ownerId, action (the obligation), triggerTerms (specific people, objects or scene cues), and opening:{ref:{id,revision},quote,actorQuote,actionQuote,targetQuote,stakeQuote}. Every Quote field is exact source wording. The target can be part of the action quote. For "Robin promises to sing the anthem tomorrow", the actor, action, target and stake are "Robin", "sing", "the anthem", "tomorrow". Keep the original language. Use status active or uncertain.',
    'For every item in commitmentChecks, return exactly one commitmentDecisions entry {id,version,outcome} using its supplied ID and version. outcome is open, fulfilled or cancelled. Use open when the outcome is unclear, contradictory or absent. For fulfilled or cancelled also supply action (a short account) and evidence:{ref:{id,revision},quote,actorQuote,actionQuote,targetQuote}. For "Robin sang the anthem", the three spans are "Robin", "sang", "the anthem". A later quote must establish the same obligation and include the people and object that distinguish it. The intended recipient breaking the seal on the identified letter handed over by its courier can establish completion. A scene change, denial, different delivery, or vague "here it is" is insufficient. Use commitmentDecisions for closure, even when adding an event about it.',
    'dependencies contain {id,version} for existing objective records only. Never depend on interviews or overviews.',
    'interviews is a bounded list, at most four grounded requests: {ownerId,subjectIds,knowledgeIds,refs,significance,evidenceRefs,reason}. Most batches need none; request one only for a clear shift in how a character sees someone or something. reason is one short sentence.',
    'An interview’s knowledge boundary is the latest message in its refs. For historical backfill, give separate knowledge records and requests for earlier interpretations and later changes; do not attach later knowledge to an earlier request.',
    'knowledgeIds must identify this owner’s existing or newly proposed knowledge records. Request an interview only when these facts support a meaningful subject interpretation or change.',
    'activeNpcIds lists AI-controlled characters actually involved at the end of this source range, not merely mentioned absent people. Leave player out of this list; player records use ordinary memory recall. It may be empty.',
    'During a checkpoint, review overlooked details and gradual developments. Do not reinterpret an earlier experience with later knowledge or invent a turning point.',
].join('\n');

export const EXTRACTION_REPAIR_CONTRACT = [
    'Mewmory Facts and events repair contract v1. Review only the supplied pending claims and commitment checks against the admitted sources.',
    'Return {"records":[],"commitmentDecisions":[]}. Supply only the targeted records and claims that are supported. Keep their original record ID, field, value and any replaces value. Give each claim its own exact contiguous quote and admitted ref: {field,value,ref:{id,revision},quote,replaces?}. Keep an unsupported claim out. Do not write interviews or new memories.',
    'Give one commitment decision per checked ID and version: {id,version,outcome:"open"|"fulfilled"|"cancelled",evidence:{ref:{id,revision},quote,actorQuote,actionQuote,targetQuote},action}. For fulfilled or cancelled, quote the exact later passage and give its actor, performed action and target as exact excerpts from that quote. The target can be part of the action quote. Include the object and recipient of a handoff in the quoted passage. Use open for contradictory or unclear evidence.',
].join('\n');

export const PAWSPECTIVE_CONTRACT = [
    'Pawspective interview contract v3.',
    'Work fast and decisively. Decide once whether the supplied knowledge supports a new interpretation. If it does not, return {"changed":false} immediately. If it does, write the interview in one pass without drafting, planning out loud or revising.',
    'Write a bounded imaginary interview for the specified AI-controlled character and subjects, using only supplied character knowledge as of the stated sequence.',
    'The interviewer is outside the story, has no biography or relationship, and is not an in-world participant. The interview did not happen in the world.',
    'Answer directly in the character’s voice in two to four sentences. Ground every answer in a specific supplied event, object, place or line, name it, and make each answer add a distinct detail the others do not.',
    'Use at most one brief narrated action or subtext cue when it adds meaning. Words and actions may contradict. Lies, evasion, refusal and limited self-awareness are valid.',
    'A challenging question must cite a supported contradiction, not assume affection or a diagnosis. Never force an admission, insight or development. Do not resolve ambiguity by inventing unconscious motives.',
    'Never interview the player or invent the player’s inner life. The owner’s interpretation of the player remains that owner’s belief.',
    'Preserve the earlier interpretation as history. A change needs supplied accepted evidence. Keep the character’s explanation for the change distinct from what the evidence establishes.',
    'New interview gestures are generated characterization, not evidence of actions in the RP. They cannot independently increase significance.',
    'Return {"changed":false} if there is no supported new interpretation.',
    'Otherwise return exactly: {"changed":true,"interview":[{"question":"...","answer":"..."}],"searchDescription":"...","changeExplanation":"...","overviews":[{"subjectId":"...","text":"...","status":"active"}]}.',
    'Use two to four question/answer pairs; never more than eight. overviews has one third-person current interpretation for each requested subject, in two to four sentences that name the specific events behind it. Status may be active, background, resolved or uncertain.',
    'The search description is short and cautious: verbally dismisses the gift and suppresses a smile, not secretly in love unless the fiction establishes it.',
    'Resolved experiences retain their history and the reason for moving on. The overview must not reset an old grievance or prescribe the next response.',
].join('\n');

export const SELECTION_CONTRACT = [
    'Mewmory read-only retrieval selector contract v3.',
    'Work fast and decisively. Scan the candidates once, pick the few that clearly help the next reply, and return the JSON. Do not deliberate, rank out loud or reconsider. When unsure about a candidate, leave it out.',
    'Select only existing candidate IDs whose evidence helps the next reply. You cannot edit memory, write new interviews, change significance, infer player motives, invent events or prescribe a response.',
    'Connect concrete current-scene cues to actual historical evidence. Similar emotional wording alone is insufficient. An empty selection is valid and does not need escalation.',
    'Associations require a present cue and a past anchor. Different people or objects may share a concrete situation such as public attention or a broken promise. Do not jump from praise to trauma without evidence.',
    'Candidates are saved memory entries. A long excerpt is shortened and ends with …; long scene messages may start with …. overviews lists current overviews once, and a candidate names the ones that apply in overviewIds. Current overviews qualify earlier interviews. Do not present an old resolved interpretation as current.',
    'evidence on a candidate holds original source passages supplied because you asked for them; use them to check that candidate.',
    'Use evidence-backed significance to prioritise relevant history, without treating significance alone as relevance. Order selections by usefulness to the current scene.',
    'Return exactly {"status":"complete","selections":[],"rejections":[],"needsEvidence":[]}.',
    'status is complete, needs_evidence or uncertain.',
    'Every selection is {recordId,relevanceType:"direct"|"associative",currentCueRefs:[],memoryEvidenceRefs:[],justification:"brief evidence-based explanation"}.',
    'currentCueRefs must use IDs in scene. memoryEvidenceRefs must use source-reference IDs or linked record IDs supplied for that candidate.',
    'Every justification is one short sentence. Every rejection is {recordId,justification}; reject only close calls worth explaining, not every unused candidate. needsEvidence is at most six candidate IDs whose original source passages and linked records you need before deciding; ask only when the excerpt is too short to judge. No free-text search commands.',
    'No additional fields, replacement text, confidence scores or writing instructions. Explanations are for inspection only and never enter the writing prompt.',
].join('\n');

export const ASK_CONTRACT = [
    'Mewmory read-only memory question contract v1.',
    'Answer the author\'s question about their story using only the supplied memories. Never invent events, motives or facts that the memories do not state.',
    'Write a short, plain answer of one to four sentences in British English. Name characters as the memories do.',
    'When the memories do not answer the question, say so plainly and set unsure to true.',
    'Return exactly {"answer":"","citations":[],"unsure":false}.',
    'citations lists the IDs of the memories the answer relies on, most important first, at most eight. Use only IDs from memories.',
    'No additional fields.',
].join('\n');

export const CONFLICT_CONTRACT = [
    'Mewmory read-only contradiction check contract v1.',
    'Find pairs of memories that cannot both be true at the same point in the story. A later change of state, a resolved situation or two different characters believing different things is not a contradiction.',
    'Work fast. Report only clear conflicts; an empty list is a good answer.',
    'Return exactly {"conflicts":[]}.',
    'Every conflict is {"a":"memory ID","b":"memory ID","explanation":"one short sentence saying what disagrees"}. Use only IDs from memories, at most ten conflicts.',
    'No additional fields.',
].join('\n');
