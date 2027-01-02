# Mewmory

For setup and usage questions, start with [Mewmory in the official handbook](https://platberlitz.github.io/neconyan-docs/helpers/mewmory/).

Mewmory is Neconyan’s native long-form Roleplay memory system. Pawspective is its character-specific interview history. Open **Mewmory** in the workspace navigation on desktop or mobile.

## Set up

1. Open a saved character or group Roleplay chat, or a blank story in Meownuscript.
2. In **Mewmory → Settings**, configure Facts and events and Pawspective if you want extracted memories and character interviews. Choose a saved connection profile or a manual OpenAI-compatible endpoint and model. Original passages can be retrieved without either role. Embeddings, the AI recall selector and its separate fallback are optional. With the selector off, ranked search results go straight to the memory budget. Embeddings can use a Mewmory connection or the saved native Vectorization connection. If a profile has no saved model, enter your service's model name in Mewmory's **Model** field.
3. Set the limits for each model. **Auto (match this model)** chooses a local tokenizer from that role's model name; an explicit tokenizer remains available. Remote model requests are allowed by default; **Only use models on this computer** restricts every role to loopback and private-network endpoints or local Transformers. Each role also has its own remote-access permission. The default output allowance for text roles is **32,000 tokens**. Every role defaults to a **300-second timeout**. Saved settings using the old 60-second timeout and untouched 16,000-token output default are upgraded when their context limit permits it; deliberate custom limits stay as set.
4. Settings save automatically, including number fields, model roles and credentials. Finish typing or pasting an API key, then leave its field to save it. A manually entered key is only used at the service address it was saved for. Wait for the saved confirmation, then enable **Use Mewmory in this chat**. To have that switch ticked for you, turn on **Use Mewmory in new chats**: it applies to chats you start from then on, and switching Mewmory off in one of them sticks. Incomplete or rejected changes stay in Settings with an explanation; correct them or retry a failed save. Processing uses the last successfully saved settings. An incomplete disabled role does not prevent saving the enabled roles.
5. For an existing story, use **Update memories for the whole chat**. New accepted messages are processed automatically when automatic updates are enabled.

Model roles follow their saved Mewmory choice, including an explicitly selected Vectorization connection. Role keys use Neconyan’s protected server credential store. Exports do not contain those keys.

## Blank stories in Meownuscript

A blank story has no character card, and Mewmory works there too. Open the story, then **Mewmory**, and switch on **Use Mewmory in this chat**. It starts off, like any chat.

- **What it reads:** your passages and the story's lorebook, including the people in the Cast, along with your global lorebooks. A person switched **Off**, Private notes, and ideas you have not chosen are never read, so they never reach a memory, an export or a model through Mewmory. Switching a person **Off** later removes what Mewmory kept from their entry. It does not remove what the story itself says about them.
- **Passages are narration.** Nobody is treated as your character, and your persona is not read.
- **When memories are recalled:** whenever the story itself is written, such as **Continue**, **Retry** and a planned beat. Side requests, such as the Librarian and Character Chat, get no recalled memories.
- **What leaves the prompt:** older passages Mewmory has read, with its memories sent in their place, while **Replace older chat with Mewmory context** is on. A passage that is unread, or kept off the record, stays in the prompt. A chapter you summarised is still sent as its summary, and its memories stay usable.
- **Nothing is hidden.** Every passage stays on the page, so the controls for hiding messages are not there. Shared memories and continuing from another chat are not available either.
- **Branches and copies:** a branch starts with the memories up to its passage and nothing later. A duplicate takes them all. Neither shares a file with the story it came from. If the memories cannot be copied, the new story is still made and Meownuscript says so.
- **Deleting a story deletes its memories.** The recovery copy in your chat backups holds the text only.

## Search, passages and native Vectorization

RAG means retrieval-augmented generation: finding relevant saved text and supplying it to the writer. Mewmory combines original passages, structured memories, source citations, optional meaning search and optional AI selection. The writer still receives only eligible source-backed material that fits the memory allowance.

To share your existing embedding setup, open **Extensions → Built-in → Vectorization**, save its provider and model, then choose **Mewmory → Settings → Embeddings → Embedding connection → Use native Vectorization** and wait for the saved confirmation. Mewmory uses the same server provider adapters, saved credentials and query/document prefixes. Vectorization's chat retrieval switch can stay off. Local Transformers and supported hosted or self-hosted server providers work here; browser-only WebLLM cannot run in Mewmory's background jobs. Mewmory's own remote-access and source permissions still apply.

Both embedding connections offer exact query and document prefixes. Presets cover E5, Nomic and English BGE conventions, plus no prefix. Choose the recommendation for your exact model; a preset is not a model detector. Trailing spaces and line breaks are preserved. Prefixes are applied to embedding requests, never inserted into the writer's source text. In native mode, edit prefixes in Vectorization. Changing prefixes invalidates the old vector configuration: Mewmory builds the new space separately, and native Vectorization rebuilds on its next indexing or reply operation. A manual native search asks you to re-index first if its saved prefixes differ.

**Search and passages** controls:

- **Search method:** keyword, meaning or hybrid. Hybrid combines independently ranked keyword and vector results. **Preference for meaning matches** ranges from 0 to 1; 0 favours keywords, 1 favours meaning. **Minimum meaning match score** discards vector matches at or below that score. Similarity is not a confidence percentage. If embeddings are unavailable, search falls back to keywords and reports it.
- **Passage size and overlap:** exact original text is split near paragraph, sentence or word boundaries, with bounded overlap. Defaults are 1,800 characters and 200 characters of overlap. Original offsets stay attached to citations. Changing these settings causes changed passages to be embedded again.
- **Recent messages in search:** defaults to eight eligible messages. A manual recall query is added to the scene for inspection only; its picks are not reused by the writer. Current reply preparation remains local; fresh embedding and AI work happens alongside the writer for later replies.
- **Candidates and results:** the existing candidate limit controls the pool sent to the optional AI selector. The selected-result limit defaults to 12. A per-source limit, three by default, prevents one long file from occupying every match. Identical passage text is deduplicated. Pinned records and triggered commitments remain mandatory within the memory budget.
- **Neighbouring passages:** optionally add up to two passages on either side of a chosen source passage. Overlapping source characters are included only once. Neighbours share the same eligibility checks and memory budget.
- **Also offer original chat passages to recall:** off by default. Recall then offers the selector saved memory entries only, each shortened to a brief excerpt, with current overviews listed once instead of under every entry, and long scene messages trimmed. When the selector asks for evidence, the original passages behind the entries it named are attached to those entries rather than offered as extra picks. Switch this on to let raw message, card and lorebook passages be picked and pasted into replies as well; it costs more tokens and Embeddings calls. Attached files follow their own switch.
- **Embedding batches:** choose 1-10 passages per request. A provider's stricter batch limit takes precedence. A changed vector dimension stops indexing instead of mixing incompatible vectors; set a new model revision and rebuild.

File retrieval uses native Vectorization's attachment discovery and protected server-file reader. It includes enabled Data Bank files attached globally, to this character or group cast, or to this chat, plus message attachments. Other characters' files and disabled attachments stay out. Message-attached text is bounded by the message that supplied it, including exclusions and earlier-scene previews. Removing a source makes it ineligible; deleting a file or its parent message purges its archived text when reconciled. Files provide original references for the writer, not automatic character knowledge or extraction inputs. Existing saved model roles need file access enabled explicitly under **Sources this model may read** before receiving file passages.

**Archive** can search by keywords, meaning or both and filter the source type. A meaning search sends only what you type as the query. **Recall** builds its query from the scene, so it falls back to keywords if the embedding model cannot read chat. It reports the search method, searchable and indexed counts, actually included results, result-limit exclusions and passages omitted by the token budget. Archive results show source links, rank scores, meaning similarity and fallback errors. AI explanations remain inspection-only.

Sharing Vectorization does not import another chat's index or add a second Mewmory prompt contribution. Mewmory keeps its own branch-aware index and source checks. Native Vectorization's separate reply retrieval still follows its own switches and budgets, so enabling both can retrieve related text through both features.

A saved profile uses its own bound key and selected proxy. A keyless custom profile stays anonymous; a deleted key binding needs repair. Azure and Workers AI also need their connection fields in that profile or its named preset. Mewmory rejects redirects, including requests made through saved profiles. A failed configuration save leaves both settings and role keys unchanged, and removing a manual role key removes its older saved replacements too.

**Now** shows your character separately from the current AI-controlled cast, protected character references, current subject views and memory prompt preview. **Pawspective** shows current interpretations before historical interviews. **Archive** contains objective records and searchable original passages. **Recall** shows selection and rejection explanations. **Settings** includes jobs, preservation coverage, token/latency usage, index rebuild, export and restore.

## What is preserved

- Accepted message revisions, with the selected swipe kept separate from rejected alternatives.
- Source-backed entities, stable appearance and speech notes, temporary state, events, directional relationship facts, knowledge acquisition and commitments.
- Your character's persona, including selected appendices, and established details from the chat. The persona follows the chat lock, character or group connection, default persona, then the last active persona.
- Imaginary interviews owned by AI-controlled characters, linked current overviews and earlier interpretations.
- Enabled lore from applicable global, character, chat and persona books, even when ordinary lore activation did not fire.
- Author corrections, exclusions, pins and earlier derived versions for undo.

When a new NPC appears, Mewmory can save the details it can match to that character’s messages and set an unclear detail aside. Nothing is broken and nothing has to be done: your memories stay as they were, and the status line says how many details were set aside. To look at them, open **Settings** in Mewmory, find **Upkeep for this chat** and open the line marked **Optional**. **See the messages** shows the passages behind a detail. **Check again** asks the model once more. **Leave it out** stops the checks and releases those messages to your usual history settings. Eligible messages stay available to the writer until the detail is settled. An earlier update that left details out can offer **Read these messages again**, which reads the current versions of its messages.

To add an NPC yourself, open **Mewmory → Now → Active NPCs → Add NPC reference**. Select the post that introduces them under **Based on these messages**, then choose **Save memory**. Every memory needs a source. Medium and high importance also need a supporting chat message. If the greeting is older than the 60 recent messages in the picker, open **Mewmory for this message** on the greeting and choose **Add NPC reference** there. **View in Archive** opens the saved reference and its citations, including when the NPC is outside the current cast.

**Story → Open promises** tracks obligations that matter beyond the immediate exchange. A meal can be remembered as an event. When a later passage shows the promised action was completed or cancelled, Mewmory can close the original promise and link the outcome to its source. **Review all open promises** opens the filtered Archive. Use **Mark as kept** for a promise you know was fulfilled, or **Set aside** for an old item that no longer belongs on the list.

An interview receives only that character’s source-backed knowledge and eligible prior views. It does not receive an omniscient transcript or the complete lorebook. A player character cannot own an interview. Generated interview gestures never enter the source archive or objective extraction inputs.

I keep your character separate from the AI-controlled cast. Their current reference accompanies replies even when no NPCs are selected. The memory instructions leave your next words, actions, decisions and thoughts to you unless you explicitly ask the AI to write them. Persona details, past actions and another character's beliefs don't grant that permission. These are instructions to the model, not a guarantee that every model will follow them.

Each entity has one complete current temporary-state record. Updating its clothing or location must retain an ongoing injury or carried item. Automatic cast changes are saved at their story position, so reviewing an earlier scene cannot apply a later departure. Superseded overviews remain labelled as historical when recalled alongside the current interpretation.

Records are short and specific. Once messages leave the recent chat, the records are all the writer has left of them, so an event, relationship or commitment gets one or two sentences that say who did what to whom and what came of it, and keep the names, objects, numbers, deadlines, habits and lines a later scene could call back to. Greetings, filler and anything an existing record already says are skipped, and a record that covers the same event or state is updated under its existing ID instead of being repeated. Detail never means invention: anything the messages don't show is left out. Interview answers get two to four sentences in the character's voice, each grounded in a named event, object, place or line, with at most one action or subtext cue when it adds meaning. Character voice and supported uncertainty still matter; answers aren't cut off to enforce that target.

“Reported” means that someone said something; it does not establish that the claim is true. Significance requires accepted story evidence. Retrieval, retrying a job and copying summaries do not raise significance.

Use **Edit** to correct the text, owner, subjects or sources. The correction menu supports suspicion, unsupported interpretations, knowledge a character never acquired, resolution, background status, scene pins and exclusions. An undo checks the source again; it cannot make a rejected or deleted scene accepted.

## Preservation and prompt limits

The default recent-chat target is **30,000 tokens of chat**, separate from player and NPC references, memory, instructions, lore and output space.

Automatic background batches include preservation review when history exclusion is enabled. I no longer make the reply wait for Mewmory's model requests: it uses a quick local search and completed AI selections while embeddings and fresh AI recall run alongside the writer. Fresh selections become available for later replies, so the current reply can miss an association that only the AI would find. Extraction, interviews and backfill also carry on separately. Older messages leave the outgoing history only when their current revisions have completed the required checkpoint. A failed job does not advance coverage.

The server checks enabled saved chats every 15 seconds and starts waiting work as running jobs finish. Automatic updates follow the chat you last wrote in; other enabled chats catch up when you reply in them, or when you start **Update memories for the whole chat**. Up to four extraction jobs run at once; automatic starts leave one slot available for manual work and use at most two slots per account. Full backfill and automatic processing carry on after closing the page or switching chats. Their saved job intent lets a restarted server resume unfinished work; a partly completed model request can be repeated. **Stop** cancels the server job. A cancelled job stays stopped until the sources or configuration change, or you start it again. A failed automatic job waits before it tries again, a minute at first and doubling up to 30 minutes, and a changed model setting retries it at once. When a model service answers that it is busy or rate limited (codes such as 429, 503 or 524), Mewmory stops sending it requests for as long as it asks, or 30 seconds doubling up to 15 minutes, instead of retrying straight away. Opening the chat shows the server's current progress. Automatic extraction reads whatever has been saved, so a long reply can arrive after its user's message has already been processed in a separate batch. A finished batch is discarded only when something it read changed meanwhile, or a memory it would replace was edited; editing a lorebook entry or file it never saw keeps the result.

Changing extraction models or providers, a character card, a lorebook entry, a correction or an exclusion no longer starts a full re-read on its own. Messages read before the change keep their memories and still count as recorded, and **Upkeep for this chat** shows how many there are with a **Re-read them** button that shows an estimate first. Automatic updates read only messages that were never read. Correcting a memory is the one exception: memories built on it, such as a character's current view of a subject, stop counting, so the next update reads again just the messages behind them. Editing a message still re-reads it and the messages after it. Changing only a timeout keeps coverage as before. Periodic scans reconcile chat, character and lorebook sources so changes outside the current page are detected; large enabled libraries still have a recurring scan cost.

The original chat remains unchanged. Source passages remain searchable through the local lexical index even when embeddings are unavailable. Memory, player and active-NPC sections are assembled outside history trimming. If the retained prompt cannot fit, generation stops with an actionable error. Increase context, reduce pinned memory or complete backfill instead of silently losing protected material. In the browser the size is checked while the prompt is built; if **Also offer original chat passages to recall** then swaps in its longer block at the last step, that swap is not checked again.

Token counts use a real local tokenizer. Each memory role’s Auto option follows its own model, including the selected connection profile, independently of the RP writer. Settings shows the local match. Model-family matches are approximate, and unknown model names fall back to the GPT-3.5 tokenizer; choose an explicit tokenizer if your provider uses another. The writer’s separate Auto option follows the application’s selected tokenizer; a backend-only estimate is insufficient for exclusion. In the browser Mewmory does not recount the finished request; only the host’s own prompt budget applies, so hidden reply signatures, tool-call signatures and inlined pictures are not priced as text. Server replies keep their own size checks.

If a chosen tokenizer cannot load and the host substitutes another, Mewmory reports that failure and keeps history instead of silently counting with the substitute. Changes to preservation rules require another review before old messages can be left out; existing sources and author corrections remain available.

## Storage and branches

Authority lives under each user’s data directory:

- mewmory/config.json: role settings and limits, without credentials.
- mewmory/stories/&lt;chat-locator-hash&gt;.json: typed sources, revisions, records, dependencies, jobs, coverage, audit entries and rebuildable vectors.
- mewmory/recovery/&lt;chat-locator-hash&gt;.json: story identity and accepted source revision checks, without message text, memory prose or credentials.
- story-studio/manuscripts/&lt;story-id&gt;/mewmory.json and mewmory.recovery.json: the same two files for a blank story, kept beside its text. Nothing of a blank story is written to the two folders above.

This version reuses Neconyan’s atomic writes and file locks. Model requests run outside the storage lock. A result commits only if its original sources, settings and author revisions still match. Appending new chat messages or saving recall progress doesn't discard an otherwise valid batch. Each reply uses a consistent completed-memory snapshot; finishing background work doesn't invalidate that reply. No SQLite, Qdrant or graph service is required. Individual archives and restores are capped at 256 MiB; a write beyond that limit keeps the previous file intact.

Lexical and vector candidates are searched independently and combined by rank. Vector representations are cached by content and model configuration. A changed embedding configuration builds separately; queries and documents never mix vector spaces. Search is currently linear within a story. Large libraries should be measured before replacing it with an approximate-nearest-neighbour service.

Stories and branches have independent identities. A native branch captures its matching accepted prefix and the memory available at that point when the branch is saved, including inherited continuation history. Opening the Mewmory panel later does not copy newer parent corrections. Knowledge gained later preserves earlier valid interpretations. Author corrections invalidate faulty versions. Native saves give each logical message a stable identity that survives swipe dates and selection changes. Existing accepted source references are migrated in place when that identity first appears.

For a new chapter in another chat, **Link this continuation** explicitly copies the selected earlier story’s memory and history into an empty Mewmory archive. Chats remain unrelated until associated. Current overviews and corrections remain branch-specific.

Switching chats refreshes Mewmory immediately, including while its panel is closed. A selected chat can show loading, disabled memory or a recoverable error; those states do not mean that no Roleplay chat is selected. Starting a separate chat with the same character does not share its other chats’ memory, and Mewmory starts switched off there unless **Use Mewmory in new chats** is on.

**Hide old messages automatically** (off by default) hides the accumulated older messages once visible chat history reaches the configured threshold, **30,000 tokens** by default. It then waits for visible history to reach that threshold again. This is a trigger to hide history, not an allowance of 30,000 tokens to keep visible. Manual hiding uses the same threshold, independently of the writing preset's maximum context.

Automatic hiding only runs in chats with Mewmory on. Hiding keeps the latest reply and any messages after it, so an unusually long latest reply can remain above the threshold. Hidden messages stay saved and readable by Mewmory; unhide any message with its eye button. The hiding threshold is separate from **Recent chat allowance, tokens**, which controls how much already-preserved chat is included in the outgoing prompt, and **Maximum messages per memory request**, which controls extraction batches.

## Deletion and recovery

Excluding a source makes it and its dependent records ineligible for processing and recall. It remains available for inspection.

Deleting a chat message purges its archived revisions, dependent memory, associated undo copies, previews and search vectors when the source is reconciled. Search vectors for unrelated records are kept. Deleting a complete chat removes its Mewmory archive, recovery checks and entries it published to Shared memories. A finishing background job cannot recreate them. Copies already brought into another chat stay there. A deleted character, lorebook or lore entry is purged when its absence is reconciled. Renaming a card or book preserves its source identity; reusing the old filename for a different card or book does not merge them. Disabling or unbinding a surviving lore entry makes it ineligible without pretending the witnessed events never happened.

An opaque source ID and revision counter remain after individual deletion so an old export cannot revive a deleted revision. If imported messages share a timestamp or have no dates, deleting an ambiguous occurrence conservatively rebuilds that group’s memory from the remaining accepted messages.

Existing Neconyan chat backups, external copies and downloaded exports have their own retention. Mewmory does not erase those. A copied branch or explicitly linked continuation owns its own history.

Export saves the complete Mewmory archive. Restore first shows which records can be used with the current accepted sources. It does not replace chat, manufacture old source revisions or revive rejected alternatives. Restored records become protected author corrections; preservation coverage is recomputed.

If the archive is missing or damaged, the selected chat offers recovery from an export. Recovery requires the separate identity and source-revision checks, plus matching accepted chat and context. It skips unsupported records and rejects exports from another branch. Existing archives gain those recovery checks on their next successful inspection or update. An archive lost before those checks existed needs its original server backup; an export alone cannot prove which deleted or rejected revisions must stay excluded.

## Integration map

| Lifecycle | Native path |
| --- | --- |
| Accepted source | public/script.js saves the active mes and swipe_id through /api/chats/save; groups use /api/chats/group/save. The source adapter reads those JSONL files. |
| Edits, swipe changes, deletion | Existing saves remain authoritative. Reconciliation runs before processing, inspection, recall and final prompt validation. The server scans enabled saved stories for pending work; browser events refresh the display. |
| Processing lifecycle | src/mewmory/worker.js persists job intent, processes batches, handles explicit cancellation and resumes unfinished jobs on startup. Browser polling displays progress without owning the work. |
| Imports | The first Mewmory read archives accepted imported messages. Backfill runs chronologically. |
| Branches/checkpoints | public/scripts/bookmarks.js saves a prefix with chat_metadata.main_chat. The native save captures matching visible memory before reporting success. |
| Chat rename/delete | src/endpoints/chats.js moves or removes the corresponding Mewmory store. |
| Blank stories | src/mewmory/standalone-source.js is the only way Mewmory reads a blank story: it passes on the passages, the linked lorebook and the branch point, and drops the Cast and everything else Meownuscript keeps in the file. src/endpoints/story-studio.js copies memories on branch and duplicate and stops running work on delete. |
| Character/lore changes | src/mewmory/sources.js loads current user-owned cards and applicable books. Changed sources acquire new revisions. |
| Outgoing Roleplay | Generate() calls the native preparation step after prompt transforms/interceptors. Text Completion appends a protected memory section outside the history/story injection. Chat Completion reserves a dedicated Mewmory collection before history allocation. |
| Final request | The browser generation path rechecks source/record/configuration identity before sending; size is left to the host’s own prompt budget. |
| Inspection | A native shell tab loads public/scripts/mewmory/ui.js; authenticated /api/mewmory/* routes resolve user ownership and chat scope. |

Conversation Mode’s independent DM store is not the Roleplay JSONL pipeline. Its existing summary feature is unchanged. Mewmory does not claim hard knowledge isolation for a multi-character RP writer that receives other secrets elsewhere in its normal prompt. In a group Roleplay chat, a speaker who missed a line recalls only memories built from lines they heard. Group memories record who heard the lines they came from: extraction batches stop where the listeners change, the extractor builds only on memories every listener of the batch may read, and knowledge a character never heard is left out. Pawspective interviews and their overviews carry the listeners of the memories they were written from, so they reach whoever may read all of those; an interview built on an older memory without listeners counts everyone who heard the lines up to that memory. A speaker recalls a memory only when they were among its listeners, and a message whose memory they cannot use stays in their prompt instead of being replaced. Older memories without listeners keep a stricter rule until re-read: everything written after the first line a speaker missed is held back from them. Each group memory also records the last line anything behind it reaches, counting the memories its model was shown. Once Catch up, Who heard this or `/heard-remember` give a member every line up to that point, the member reads it too, with no re-reading; memories saved before that record keep their listeners. That speaker gets no background AI pick, so missed lines never reach the selector. Agent memory variables such as `{{full-mewmory}}` read those memories only in an Agent writing for that same speaker; an Agent writing for anyone else reads them as empty. Changing who heard a message updates recall without re-reading it. A line marked 'Everyone hears this' gives memories every member may read, including members who were away or joined later. A chat's memory starting point (Remember from message in the Scene panel, or `/heard-from`) hides every earlier line from every member, along with the memories built from them, so only memories written wholly from later lines stay readable. A member set to remember 'Only with the group' (their Memory choice in the long-press menu) recalls a line, and the memories built from it, only while someone else who heard it is in the scene now. Things that reach every member at once follow the same rule: automatic history hiding keeps a line in the chat while a member who heard it cannot read the memory that would replace it, and lorebook entries and memories shared with other chats include only memories every member of the group may read. The Markdown export is the author's own file, so it still lists everything.

## Validation and evaluation

Run the source, record, provider, retrieval and checkpoint checks:

    npm run test:mewmory

The command uses Node’s built-in test runner directly. The host’s server-log capture interferes with the subprocess reporter used by node --test, so the direct command preserves individual test results.

The gift fixture covers stable NPC details, a mistaken interpretation, a later revelation, a secret the character has not learned, enabled/disabled lore and a rejected alternative. It also checks chronological reconstruction within the default 12-message batch, earlier branch views, edit recovery and selector ordering. A deterministic loopback provider exercises real HTTP requests without real model credentials. It tests boundaries and integration, not model quality.

For the browser check, start a disposable Neconyan server and the fixture provider:

    node tests/mewmory-provider.js
    NECONYAN_MEWMORY_TEST_DISPOSABLE=1 NECONYAN_TEST_BASE_URL=http://127.0.0.1:4490 npm --prefix tests run test:e2e -- '/mewmory\.e2e\.js$' --workers=1

Build frontend assets before testing a packaged server. The browser checks cover new chats and branches, connection profiles, rejected saves, saved settings after a reload, role-specific Auto, backfill, original sources, correction persistence, selector diagnostics, desktop and 393/320px touch layouts, and the real writing prompt.

The file search and Scratchpad sharing checks start their own disposable servers. Run them separately:

    NECONYAN_CONVERSATION_TEST_DISPOSABLE=1 npm --prefix tests run test:e2e -- '/(mewmory-rag|neconyan-scratchpad-mewmory)\.e2e\.js$' --workers=1

Real-model extraction recall, unsupported interpretations, character voice, associative relevance and fallback cost still require a labelled story set and configured model endpoints. No particular selector model is claimed to be best. A shared provider in the fixtures is a test arrangement, not automatic role sharing in the application.

To prepare comparable writing inputs, preview recall, export that story, and supply a baseline summary:

    npm run compare:mewmory -- export.json baseline-summary.txt output-directory 6000 cl100k_base

This writes baseline, objective-only and Pawspective text files with the same protected NPC references and memory allowance, plus measured token counts. It uses the saved selector decision for Pawspective and lexical retrieval for the objective-only comparison. Run those inputs with the same writer and compare continuity, unsupported claims, voice and repetition. The tool does not turn token counts into a quality score.

## Design lineage

Implemented from **Mewmory Design Plan v0.1**, dated 14 September 2026. The chosen storage and search deployment resolve proposals in that document; the source, subjective-memory, selector and compaction boundaries remain separate.

Relevant precedents: [VectFox](https://github.com/KritBlade/VectFox), [Smart Memory](https://github.com/senjinthedragon/Smart-Memory), [VectHare](https://github.com/Coneja-Chibi/VectHare), [OpenCode compaction](https://opencode.ai/docs/config/#compaction), and [retrieve and rerank](https://www.sbert.net/examples/sentence_transformer/applications/retrieve_rerank/README.html). No implementation code was copied from those projects.
